// Synthra IDE companion.
//
// The whole point: you open a project, Synthra is already running. No `syn .`.
//
// Design constraints that shaped this file:
//
//   - STOCK VS CODE API ONLY. Antigravity, Cursor and Windsurf are VS Code
//     forks that install from Open VSX; anything Microsoft-specific would make
//     the same .vsix work in one editor and silently fail in another.
//
//   - ONE SERVER PER PROJECT, and Synthra already enforces that itself (v0.26
//     ownership records). So this never tries to be clever about duplicates: it
//     spawns `syn`, and if a live server already owns the folder the CLI says
//     `alreadyRunning` and we just adopt its port. Two windows on one folder is
//     therefore safe, which matters because that is a completely normal thing
//     to do.
//
//   - SHUT DOWN CLEANLY OR NOT AT ALL. Killing `syn` outright would leave
//     .synthra-graph/mcp_port naming a dead port, and because every hook script
//     ends in `catch { exit 0 }`, the Moat and the CONTEXT.md refresh would stop
//     working *silently*. That is the worst possible failure for this feature,
//     so we close the child's stdin and let it run its own shutdown path
//     (`syn . --managed` watches for EOF). kill() is only ever a last resort
//     after a grace period.

import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { get as httpGet, request as httpRequest } from "node:http";
import { get as httpsGet } from "node:https";
import { delimiter, join } from "node:path";
import * as vscode from "vscode";

import {
  adviseUpdate,
  canRepair,
  carryChecks,
  type DoctorCheck,
  type DoctorReport,
  fixedBy,
  type Health,
  problemSignature,
  restartProblems,
  shouldAutoRepair,
  shouldNotify,
  worstOf,
} from "./logic";
import { SynthraEditorPanel } from "./editorPanel";
import { SynthraPanels } from "./panels";

/** Matches the CLI's machine-readable ready line (see cli/index.ts). */
const READY_RE = /^\[syn:ready\] (\{.*\})$/m;

/** How long to wait for a stdin-EOF shutdown before resorting to kill(). */
const SHUTDOWN_GRACE_MS = 4000;

/** A health check on window focus, at most this often. */
const FOCUS_RECHECK_MS = 60_000;

const PKG_NAME = "@jefuriiij/synthra";
const REGISTRY_LATEST = `https://registry.npmjs.org/${encodeURIComponent(PKG_NAME)}/latest`;
const INSTALL_CMD = `npm install -g ${PKG_NAME}@latest`;

/** globalState: a version the user chose to skip — shared by every window. */
const SKIPPED_KEY = "synthra.skippedVersion";
/** workspaceState: the problem set we last popped a notification for. */
const NOTIFIED_KEY = "synthra.lastNotifiedProblems";

interface ReadyInfo {
  /** CLI 0.32+. The version of the `syn` process we spawned — when
   *  alreadyRunning, the server that answers is another process, so prefer
   *  the version its /doctor reports. */
  version?: string;
  projectRoot: string;
  mcpPort: number;
  mcpUrl: string;
  dashboardUrl: string | null;
  mcpRegistered: boolean;
  alreadyRunning: boolean;
  symbols: number;
  files: number;
  edges: number;
}

type State =
  | { kind: "idle" }
  | { kind: "starting"; folder: string }
  | { kind: "running"; folder: string; info: ReadyInfo }
  | { kind: "failed"; folder: string; message: string };

let child: ChildProcess | null = null;
let state: State = { kind: "idle" };
let status: vscode.StatusBarItem;
let out: vscode.OutputChannel;
let extContext: vscode.ExtensionContext;
let panels: SynthraPanels | null = null;
/** What the panels last saw: "running:<port>", or the state kind. A change
 *  means they must read again — the server came up, went away, or moved. */
let panelsKey = "";

/** The last /doctor answer for the running server. */
let health: DoctorReport | null = null;
/** The CLI predates /doctor (< 0.32): no light, no polling, no errors. */
let healthUnsupported = false;
/** The CLI predates /heal (< 0.55): repairs need a restart, as before. */
let healUnsupported = false;
/** The problem set the last automatic repair was for, and the problems it
 *  restarted Synthra for: checked on the next health report to say what it
 *  fixed. */
let autoRepairLast: string | undefined;
let autoRepairPending: DoctorCheck[] | null = null;
let healthTimer: ReturnType<typeof setInterval> | null = null;
let lastHealthAt = 0;
/** When `health` was last filled in — shown in the health list's title, so an
 *  answer is never mistaken for a fresh one. */
let healthCheckedAt: Date | null = null;
/** Bumped by every stop/start. A /doctor answer from an older generation is
 *  dropped: during shutdown the server deletes mcp_port a moment BEFORE it stops
 *  answering, so a poll landing in that gap would report "mcp_port is missing"
 *  — and pop a red error — as the window closes. */
let healthGen = 0;
/** Automatic update checks run once per window. The command bypasses this. */
let updateCheckedThisSession = false;
/** `syn` isn't installed (or isn't on VS Code's PATH). Mirrored into the
 *  `synthra.missing` context key, which shows the sidebar's Install button. */
let synMissing = false;
/** The "install Synthra?" popup is shown at most once per window. */
let missingToastShown = false;

function setMissing(missing: boolean): void {
  synMissing = missing;
  void vscode.commands.executeCommand("setContext", "synthra.missing", missing);
  panels?.refresh();
}

function config() {
  return vscode.workspace.getConfiguration("synthra");
}

/** The folder we manage: the first workspace folder. Multi-root workspaces get
 *  the first root only — Synthra is per-project, and guessing which root the
 *  user means would be worse than being predictable. */
function targetFolder(): string | null {
  const folders = vscode.workspace.workspaceFolders;
  if (!folders || folders.length === 0) return null;
  return folders[0]?.uri.fsPath ?? null;
}

/** Has Synthra ever run here? `.synthra-graph/` is machine-local state and
 *  `.synthra/` is the git-tracked memory, so either one means this is a real
 *  Synthra project rather than a folder we would be bootstrapping uninvited. */
function looksLikeSynthraProject(folder: string): boolean {
  return existsSync(join(folder, ".synthra-graph")) || existsSync(join(folder, ".synthra"));
}

function setStatus(text: string, tooltip: string, command?: string, level: Health = "ok"): void {
  status.text = text;
  status.tooltip = tooltip;
  status.command = command ?? "synthra.showOutput";
  // Only these two theme colors are honored for a status bar background — and
  // that's the point: they're the same yellow/red every other extension uses to
  // mean "look at me", so nobody has to learn what ours means.
  status.backgroundColor =
    level === "fail"
      ? new vscode.ThemeColor("statusBarItem.errorBackground")
      : level === "warn"
        ? new vscode.ThemeColor("statusBarItem.warningBackground")
        : undefined;
  status.show();
}

const HEALTH_ICON: Record<Health, string> = { ok: "$(pass)", warn: "$(warning)", fail: "$(error)" };

function render(): void {
  switch (state.kind) {
    case "idle":
      setStatus(
        "$(circle-slash) Synthra",
        "Synthra is not running — click to start",
        "synthra.start",
      );
      break;
    case "starting":
      setStatus("$(sync~spin) Synthra", `Starting in ${state.folder}…`, "synthra.showOutput");
      break;
    case "running": {
      const i = state.info;
      const version = health?.version ?? i.version;
      const level: Health = health?.status ?? "ok";
      const problems = (health?.checks ?? []).filter((c) => c.status !== "ok");
      const lines = [
        `Synthra${version ? ` ${version}` : ""} is running for ${i.projectRoot}`,
        `MCP: ${i.mcpUrl}${i.mcpRegistered ? " (registered)" : " (NOT registered — IDE can't see the tools)"}`,
        i.dashboardUrl ? `Dashboard: ${i.dashboardUrl}` : "Dashboard: not running",
        `Graph: ${i.symbols} symbols · ${i.files} files · ${i.edges} edges`,
        i.alreadyRunning ? "(adopted a server that was already running)" : "",
        ...(problems.length
          ? [
              "",
              "Problems:",
              ...problems.map((c) => `${HEALTH_ICON[c.status]} ${c.label}: ${c.detail}`),
            ]
          : []),
        "",
        problems.length ? "Click for details." : "Click to open the dashboard.",
      ].filter((l, idx, all) => l !== "" || (idx > 0 && all[idx - 1] !== ""));
      // A problem outranks the dashboard shortcut: when something is wrong, the
      // click should go where the fix is.
      const command = problems.length
        ? "synthra.showHealth"
        : i.dashboardUrl
          ? "synthra.openDashboard"
          : "synthra.showOutput";
      const icon = level === "ok" ? "$(database)" : HEALTH_ICON[level];
      setStatus(`${icon} Synthra ${i.symbols}`, lines.join("\n"), command, level);
      break;
    }
    case "failed":
      setStatus(
        "$(warning) Synthra",
        `Failed: ${state.message}\nClick to see the log.`,
        "synthra.showOutput",
      );
      break;
  }

  // render() runs on every health poll too; only a real change reaches the panels.
  const key = state.kind === "running" ? `running:${state.info.mcpPort}` : state.kind;
  if (key !== panelsKey) {
    panelsKey = key;
    panels?.refresh();
  }
}

/**
 * Find the real `syn` executable on PATH, rather than relying on `shell: true`.
 *
 * Two reasons this is worth doing by hand. First, `shell: true` triggers Node's
 * DEP0190 (args concatenated into a command line, unescaped) — the same
 * deprecation Synthra's own CLI avoids via cross-spawn. Second, and far worse:
 * under a shell on Windows, `syn` runs as a grandchild of an intermediate
 * cmd.exe, so closing our stdin never reaches Node and the graceful
 * shutdown path silently doesn't happen — leaving exactly the stale mcp_port
 * this extension is supposed to prevent. Found by testing shutdown, not by
 * reading the code.
 *
 * npm on Windows installs both `syn` (a shell script) and `syn.cmd`; we want a
 * .cmd/.exe so it can be spawned directly. A `.cmd` still needs a shell to
 * interpret it, so we prefer a real `.exe`, then fall back to the node script
 * the npm shim wraps, and only then to shell mode.
 */
function resolveExecutable(
  bin: string,
  base: string[] = [".", "--managed"],
): { command: string; args: string[]; shell: boolean } {
  // An explicit path — take it at face value.
  if (bin.includes("/") || bin.includes("\\")) {
    return { command: bin, args: base, shell: false };
  }

  if (process.platform !== "win32") {
    return { command: bin, args: base, shell: false };
  }

  // Walk PATH looking for the npm-installed shim and, better, the JS entry it
  // points at — running that with our own node avoids cmd.exe entirely.
  const dirs = (process.env.PATH ?? "").split(delimiter).filter(Boolean);
  for (const dir of dirs) {
    // npm layout: <prefix>/syn.cmd + <prefix>/node_modules/@jefuriiij/synthra/bin/syn
    const cmd = join(dir, `${bin}.cmd`);
    if (!existsSync(cmd)) continue;

    for (const scope of ["@jefuriiij/synthra", bin]) {
      const entry = join(dir, "node_modules", ...scope.split("/"), "bin", "syn");
      if (existsSync(entry)) {
        // Spawn the bin script with the same node that runs the extension host:
        // one process, real stdin, no shell.
        return { command: process.execPath, args: [entry, ...base], shell: false };
      }
    }
    return { command: cmd, args: base, shell: true };
  }

  return { command: bin, args: base, shell: true };
}

// ─── small I/O helpers ───────────────────────────────────────────────────────
//
// node:http / node:https rather than fetch(): the engine floor is VS Code 1.75,
// whose extension host is Node 16 — no global fetch there.

/** GET a JSON body. Resolves the HTTP status alongside it so a 404 (a CLI that
 *  predates the route) can be told apart from a network failure. */
function getJson<T>(url: string, timeoutMs: number): Promise<{ status: number; body: T | null }> {
  return new Promise((resolve) => {
    const get = url.startsWith("https:") ? httpsGet : httpGet;
    const req = get(url, { timeout: timeoutMs }, (res) => {
      let raw = "";
      res.setEncoding("utf8");
      res.on("data", (c: string) => (raw += c));
      res.on("end", () => {
        let body: T | null = null;
        try {
          body = JSON.parse(raw) as T;
        } catch {
          body = null;
        }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve({ status: 0, body: null }));
  });
}

/** POST a JSON body to the local server and read the JSON answer. Same shape
 *  as getJson; only ever used for 127.0.0.1. */
function postJson<T>(
  url: string,
  body: unknown,
  timeoutMs: number,
): Promise<{ status: number; body: T | null }> {
  return new Promise((resolve) => {
    const data = JSON.stringify(body);
    const req = httpRequest(
      url,
      {
        method: "POST",
        timeout: timeoutMs,
        headers: { "content-type": "application/json", "content-length": Buffer.byteLength(data) },
      },
      (res) => {
        let raw = "";
        res.setEncoding("utf8");
        res.on("data", (c: string) => (raw += c));
        res.on("end", () => {
          let parsed: T | null = null;
          try {
            parsed = JSON.parse(raw) as T;
          } catch {
            parsed = null;
          }
          resolve({ status: res.statusCode ?? 0, body: parsed });
        });
      },
    );
    req.on("timeout", () => req.destroy());
    req.on("error", () => resolve({ status: 0, body: null }));
    req.end(data);
  });
}

/** Run `syn <args>` to completion and return its stdout. Uses the same
 *  executable resolution as start(), so it asks the binary we'd actually run. */
function runSyn(args: string[], timeoutMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    const bin = config().get<string>("path", "syn") || "syn";
    const exe = resolveExecutable(bin, args);
    let stdout = "";
    let proc: ChildProcess;
    try {
      proc = spawn(exe.command, exe.args, {
        shell: exe.shell,
        stdio: ["ignore", "pipe", "ignore"],
      });
    } catch {
      resolve(null);
      return;
    }
    const timer = setTimeout(() => proc.kill(), timeoutMs);
    proc.stdout?.on("data", (d: Buffer) => (stdout += d.toString()));
    proc.on("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    proc.on("exit", (code) => {
      clearTimeout(timer);
      resolve(code === 0 ? stdout : null);
    });
  });
}

// ─── health light (A) ────────────────────────────────────────────────────────

/**
 * Ask the running server for its doctor checks and repaint.
 *
 * `full` adds the checks that spawn processes (Node, jq, `claude --version`).
 * Those are asked for once after start, not on every poll: they don't change
 * minute to minute, and `claude --version` is a Node cold start each time.
 */
async function checkHealth(
  full: boolean,
  opts: { quiet?: boolean; heal?: boolean } = {},
): Promise<"healing" | undefined> {
  if (state.kind !== "running" || healthUnsupported) return undefined;
  const port = state.info.mcpPort;
  const gen = healthGen;
  lastHealthAt = Date.now();
  const r = await getJson<DoctorReport>(
    `http://127.0.0.1:${port}/doctor${full ? "?env=1" : ""}`,
    full ? 15_000 : 5_000,
  );
  // Stopped, restarting, or restarted while we waited — this answer is stale.
  if (gen !== healthGen || state.kind !== "running" || state.info.mcpPort !== port)
    return undefined;

  if (r.status === 404) {
    // A CLI older than 0.32. Say it once in the log and step aside: no light,
    // no polling, everything else works exactly as it did.
    healthUnsupported = true;
    stopHealthPolling();
    out.appendLine("[ext] this syn has no /doctor (needs 0.32+) — health light off.");
    return undefined;
  }
  if (r.status !== 200 || !r.body || !Array.isArray(r.body.checks)) {
    // Couldn't reach it this time. Keep the last known state rather than
    // flashing the light for one missed poll; the next poll will tell.
    out.appendLine(`[ext] health check failed (status ${r.status || "no response"}).`);
    return undefined;
  }

  let report = r.body;
  if (!full && health) report.checks = carryChecks(report.checks, health.checks, ENV_LABELS);

  // Problems Synthra can fix by itself: it fixes them where it runs, before
  // the light changes, with no restart and no popup (extension 0.43).
  let healing = false;
  const wants = opts.heal || config().get<boolean>("autoRepair", true);
  if (wants && !healUnsupported && restartProblems(report.checks).length > 0) {
    const h = await postJson<DoctorReport & { healed?: string[] }>(
      `http://127.0.0.1:${port}/heal`,
      {},
      30_000,
    );
    if (gen !== healthGen || state.kind !== "running" || state.info.mcpPort !== port)
      return undefined;
    if (h.status === 404) healUnsupported = true;
    else if (h.status === 200 && h.body && Array.isArray(h.body.checks)) {
      const { healed = [], ...after } = h.body;
      if (healed.length > 0) out.appendLine(`[ext] fixed without a restart: ${healed.join(", ")}`);
      report = { ...after, checks: carryChecks(after.checks, report.checks, ENV_LABELS) };
    } else {
      // No answer in time: it is still at work. The next check tells.
      out.appendLine("[ext] Synthra is still fixing something; checking again later.");
      healing = true;
    }
  }
  report.status = worstOf(report.checks);
  health = report;
  healthCheckedAt = new Date();
  render();
  if (healing) return "healing";
  if (reportAutoRepair(report)) return undefined;
  if (maybeAutoRepair(report)) return undefined;
  await maybeNotifyHealth(report, opts.quiet === true);
  return undefined;
}

/**
 * Restart Synthra by itself for problems a restart fixes (extension 0.39,
 * Synthra 0.48+ marks them): the port file, .mcp.json, the hooks, the
 * CLAUDE.md block, a missing map. Since extension 0.43 only for what is left
 * after /heal, or on an older Synthra. Once per set of problems, so one a restart
 * doesn't fix falls through to the usual popup and stays there. The set is
 * forgotten when those problems are gone, so a later return is tried again.
 */
function maybeAutoRepair(report: DoctorReport): boolean {
  if (restartProblems(report.checks).length === 0) autoRepairLast = undefined;
  const d = shouldAutoRepair({
    checks: report.checks,
    enabled: config().get<boolean>("autoRepair", true),
    last: autoRepairLast,
    adopted: state.kind === "running" && state.info.alreadyRunning,
  });
  if (!d.repair) return false;
  autoRepairLast = d.signature;
  autoRepairPending = d.problems;
  out.appendLine(
    `[ext] auto-repair: restarting for ${d.problems.map((c) => `${c.label} (${c.detail})`).join("; ")}`,
  );
  void restart();
  return true;
}

/** The first report after an automatic restart: say what it fixed. Problems
 *  still there go on to the usual popup. */
function reportAutoRepair(report: DoctorReport): boolean {
  const before = autoRepairPending;
  if (!before) return false;
  autoRepairPending = null;
  const fixed = fixedBy(before, report.checks);
  if (fixed.length > 0) {
    out.appendLine(`[ext] auto-repair fixed: ${fixed.map((c) => c.label).join(", ")}`);
    void vscode.window.showInformationMessage(
      `Synthra repaired itself: ${fixed.map((c) => c.label).join(", ")}. (Synthra: Show log has the details.)`,
    );
  }
  // Something left: let the usual notice tell the user.
  return report.checks.every((c) => c.status === "ok");
}

/** Checks that only `?env=1` returns — carried between light polls. */
const ENV_LABELS = new Set(["Node", "jq", "claude CLI"]);

/**
 * Pop a notification for a problem set the user hasn't been shown yet.
 *
 * `quiet`: the user is looking at the health list right now, so a popup would
 * only cover it — record the problems as seen instead, so the next poll
 * doesn't announce what they just read.
 */
async function maybeNotifyHealth(report: DoctorReport, quiet: boolean): Promise<void> {
  const signature = problemSignature(report.checks);
  const last = extContext.workspaceState.get<string>(NOTIFIED_KEY);
  if (signature === "") {
    // Healthy again: forget what we told them, so a recurrence is news.
    if (last) await extContext.workspaceState.update(NOTIFIED_KEY, "");
    return;
  }
  if (!shouldNotify(signature, last)) return;
  await extContext.workspaceState.update(NOTIFIED_KEY, signature);
  if (quiet) return;

  const problems = report.checks.filter((c) => c.status !== "ok");
  const first = problems[0];
  if (!first) return;
  const more = problems.length > 1 ? ` (+${problems.length - 1} more)` : "";
  const text = `Synthra: ${first.label} — ${first.detail}${more}`;
  const show =
    report.status === "fail" ? vscode.window.showErrorMessage : vscode.window.showWarningMessage;
  // NOT awaited. The promise only settles when the user clicks or dismisses,
  // and a toast that auto-hides into the notification centre may never settle.
  // Awaiting it held checkHealth open — and at startup the poll timer and the
  // update check are chained after the first checkHealth, so one ignored
  // warning meant neither ever ran.
  void show(text, ...(canRepair(report) ? ["Repair"] : []), "Details").then((pick) => {
    if (pick === "Repair") void repair();
    else if (pick === "Details") void showHealth();
  });
}

function startHealthPolling(): void {
  stopHealthPolling();
  const minutes = config().get<number>("healthCheckMinutes", 5);
  if (!minutes || minutes <= 0) return;
  healthTimer = setInterval(() => void checkHealth(false), minutes * 60_000);
}

function stopHealthPolling(): void {
  if (healthTimer) clearInterval(healthTimer);
  healthTimer = null;
}

/**
 * The health list. It always checks first — opening it IS asking "how is it
 * now?", and the last poll may be minutes old. (Found in the first real run:
 * a deliberately broken mcp_port still showed "all good", because the list
 * replayed the result from before the break.) A light check is one local HTTP
 * call; `full` also re-runs the process-spawning environment checks.
 */
async function showHealth(full = false): Promise<void> {
  if (state.kind !== "running") {
    vscode.window.showInformationMessage("Synthra isn't running.");
    return;
  }
  // Quiet: the list itself is the report, so no popup on top of it.
  await checkHealth(full || !health, { quiet: true });
  if (!health) {
    vscode.window.showInformationMessage(
      healthUnsupported
        ? "This version of syn can't report health — update Synthra to 0.32 or later."
        : "Synthra didn't answer the health check. See the log.",
    );
    return;
  }

  type Item = vscode.QuickPickItem & { action?: "repair" | "recheck" | "doctor" };
  const items: Item[] = [
    ...(canRepair(health)
      ? [
          {
            label: "$(tools) Repair",
            description: "fix the hooks, .mcp.json, CLAUDE.md block and port file",
            action: "repair" as const,
          },
        ]
      : []),
    { label: "$(refresh) Check again", action: "recheck" },
    { label: "$(terminal) Run full doctor in a terminal", action: "doctor" },
    { label: "", kind: vscode.QuickPickItemKind.Separator },
    ...health.checks.map((c) => ({
      label: `${HEALTH_ICON[c.status]} ${c.label}`,
      detail: c.detail,
    })),
  ];
  const verdict = health.status === "ok" ? "all good" : "needs attention";
  const at = healthCheckedAt ? ` · checked ${healthCheckedAt.toLocaleTimeString()}` : "";
  const pick = await vscode.window.showQuickPick(items, {
    title: `Synthra ${health.version} — ${verdict}${at}`,
    matchOnDetail: true,
  });
  if (pick?.action === "repair") await repair();
  else if (pick?.action === "recheck") await showHealth(true);
  else if (pick?.action === "doctor") await vscode.commands.executeCommand("synthra.runDoctor");
}

/** The Repair button. Synthra 0.55+ fixes its files while it runs, so open
 *  Claude chats keep the tools; a restart is only for what is left. */
async function repair(): Promise<void> {
  if (state.kind === "running" && !healUnsupported) {
    out.appendLine("[ext] repair: checking and fixing in place");
    const gen = healthGen;
    if ((await checkHealth(false, { quiet: true, heal: true })) === "healing") {
      // A restart now would cut that work off.
      void vscode.window.showInformationMessage(
        "Synthra is still fixing its setup. The status bar turns normal when it is done.",
      );
      return;
    }
    // It restarted by itself, or the window is closing.
    if (gen !== healthGen) return;
    if (!healUnsupported && health && restartProblems(health.checks).length === 0) {
      if (health.status === "ok") {
        void vscode.window.showInformationMessage("Synthra is healthy. Nothing else to repair.");
      } else {
        await showHealth();
      }
      return;
    }
  }
  await restart();
}

/** A restart IS `syn .`: the managed start re-installs hooks, rewrites the
 *  policy block and re-registers MCP. */
async function restart(): Promise<void> {
  out.appendLine("[ext] restarting Synthra (re-runs syn .)");
  await stop();
  await start(true);
}

// ─── update button (B) ───────────────────────────────────────────────────────

/**
 * The extension starts `syn` with SYN_NO_UPDATE_CHECK=1 and no terminal, so the
 * CLI's own `Update now? [y/N]` can never appear under it. Before this, a user
 * who only ever opened projects from the editor was never told about an update
 * at all. So the extension does the check itself — in the background, after
 * the server is up, never on the startup path.
 */
async function checkForUpdates(manual: boolean): Promise<void> {
  if (!manual) {
    if (updateCheckedThisSession || !config().get<boolean>("checkForUpdates", true)) return;
    updateCheckedThisSession = true;
  }

  const [latestRes, installedRaw] = await Promise.all([
    getJson<{ version?: string }>(REGISTRY_LATEST, 5_000),
    runSyn(["--version"], 10_000),
  ]);
  const latest = latestRes.body?.version ?? null;
  const installed = installedRaw ? (/(\d+\.\d+\.\d+)/.exec(installedRaw)?.[1] ?? null) : null;
  const running = state.kind === "running" ? (health?.version ?? state.info.version ?? null) : null;

  const advice = adviseUpdate({
    latest,
    installed,
    running,
    // A manual check ignores "skip this version" — the user asked.
    skipped: manual ? null : extContext.globalState.get<string>(SKIPPED_KEY),
  });
  out.appendLine(
    `[ext] update check: latest=${latest ?? "?"} installed=${installed ?? "?"} running=${running ?? "?"} → ${advice.kind}`,
  );

  if (advice.kind === "update") {
    const pick = await vscode.window.showInformationMessage(
      `Synthra ${advice.latest} is available (you have ${advice.current}).`,
      "Update",
      "Later",
      "Skip this version",
    );
    if (pick === "Update") await runUpdate();
    else if (pick === "Skip this version")
      await extContext.globalState.update(SKIPPED_KEY, advice.latest);
    return;
  }
  if (advice.kind === "restart") {
    const pick = await vscode.window.showInformationMessage(
      `Synthra ${advice.installed} is installed, but this window is still running ${advice.running}.`,
      "Restart",
    );
    if (pick === "Restart") await restart();
    return;
  }
  if (manual) {
    vscode.window.showInformationMessage(
      latest
        ? `Synthra is up to date (${installed ?? running ?? latest}).`
        : "Couldn't reach npm to check for updates.",
    );
  }
}

/**
 * Stop, install, start.
 *
 * Stop first: on Windows a running process can hold files npm needs to
 * replace. Install in the background with output in the log, rather than in a
 * terminal, because a terminal gives us no portable way to know when it has
 * finished — and we need to know, to start the server again on the new code.
 */
/**
 * Run a constant command through the shell and say whether it exited 0. The
 * shell is needed because `npm` is npm.cmd on Windows; there's no user input
 * in the command to escape. Output goes to the log when `log` is set.
 */
function runShell(command: string, log: boolean, timeoutMs?: number): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let proc: ChildProcess;
    try {
      proc = spawn(command, { shell: true, stdio: ["ignore", "pipe", "pipe"] });
    } catch {
      resolve(false);
      return;
    }
    const timer = timeoutMs ? setTimeout(() => proc.kill(), timeoutMs) : undefined;
    if (log) {
      proc.stdout?.on("data", (d: Buffer) => out.append(d.toString()));
      proc.stderr?.on("data", (d: Buffer) => out.append(d.toString()));
    }
    proc.on("error", () => {
      if (timer) clearTimeout(timer);
      resolve(false);
    });
    proc.on("exit", (code) => {
      if (timer) clearTimeout(timer);
      resolve(code === 0);
    });
  });
}

/** `npm install -g @jefuriiij/synthra@latest`, with a progress notification.
 *  In the background rather than a terminal: a terminal gives no portable way
 *  to know when it finished, and we start Synthra right after. */
function npmInstallSynthra(title: string): Thenable<boolean> {
  out.appendLine(`[ext] ${INSTALL_CMD}`);
  return vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title }, () =>
    runShell(INSTALL_CMD, true),
  );
}

/** A failed install is most likely a permissions problem (a system-owned global
 *  npm prefix on macOS/Linux). The terminal lets the user see the real error
 *  and use sudo. */
async function offerInstallInTerminal(what: string): Promise<void> {
  const pick = await vscode.window.showErrorMessage(
    `${what} failed. See the log for npm's output — often it needs admin rights, which the terminal can ask for.`,
    "Run in terminal",
    "Show log",
  );
  if (pick === "Run in terminal") {
    const term = vscode.window.createTerminal({ name: "Synthra install" });
    term.sendText(INSTALL_CMD);
    term.show();
  } else if (pick === "Show log") {
    out.show();
  }
}

/**
 * The "Install Synthra" button. The extension is only the remote control —
 * the engine is the `syn` command from npm — so a new user would otherwise hit
 * "syn not found" and have to install it by hand.
 */
async function installSynthra(): Promise<void> {
  if (!(await runShell("npm --version", false, 15_000))) {
    const pick = await vscode.window.showErrorMessage(
      "Installing Synthra needs Node.js 18 or later (it comes with npm). Install Node.js, restart the editor, then click Install Synthra again.",
      "Get Node.js",
    );
    if (pick) void vscode.env.openExternal(vscode.Uri.parse("https://nodejs.org/en/download"));
    return;
  }
  if (!(await npmInstallSynthra("Installing Synthra…"))) {
    out.appendLine("[ext] install failed.");
    await offerInstallInTerminal("Installing Synthra");
    return;
  }
  const v = await runSyn(["--version"], 15_000);
  if (!v) {
    // Installed, but not where this editor's PATH looks — an editor started
    // before Node was installed keeps the old PATH.
    out.appendLine("[ext] installed, but `syn` still isn't on this editor's PATH.");
    void vscode.window.showWarningMessage(
      "Synthra is installed, but this editor can't find the `syn` command yet. Restart the editor — or set synthra.path to its full path.",
    );
    return;
  }
  setMissing(false);
  const version = v.trim().replace(/^syn,?\s*/, "");
  out.appendLine(`[ext] installed Synthra ${version}.`);
  const folder = targetFolder();
  if (folder && looksLikeSynthraProject(folder)) {
    void vscode.window.showInformationMessage(`Synthra ${version} is installed. Starting it…`);
    await start(false);
    return;
  }
  // Setting up a folder writes CLAUDE.md, AGENTS.md and hooks into it — the
  // user's choice, not a side effect of installing.
  const pick = await vscode.window.showInformationMessage(
    `Synthra ${version} is installed.${folder ? " Set it up for this folder?" : ""}`,
    ...(folder ? ["Set up this folder"] : []),
  );
  if (pick === "Set up this folder") await start(true);
}

/** At startup, and when starting fails: no `syn` → the Install button, and one
 *  popup per window. */
function noteMissing(): void {
  setMissing(true);
  if (missingToastShown) return;
  missingToastShown = true;
  void vscode.window
    .showInformationMessage(
      "The Synthra extension needs the Synthra engine (the `syn` command), which isn't installed yet.",
      "Install Synthra",
      "Not now",
    )
    .then((pick) => {
      if (pick === "Install Synthra") void installSynthra();
    });
}

async function runUpdate(): Promise<void> {
  const wasRunning = state.kind === "running" || state.kind === "starting";
  await stop();
  const ok = await npmInstallSynthra("Updating Synthra…");

  if (ok) {
    out.appendLine("[ext] update installed.");
    // Other windows still run the old code; they'll offer a restart on their
    // next check. This one restarts now.
    if (wasRunning) await start(true);
    const v = await runSyn(["--version"], 10_000);
    vscode.window.showInformationMessage(
      `Synthra updated${v ? ` to ${v.trim().replace(/^syn,?\s*/, "")}` : ""}.`,
    );
    return;
  }

  out.appendLine("[ext] update failed.");
  await offerInstallInTerminal("The Synthra update");
  if (wasRunning) await start(true);
}

async function start(explicit: boolean): Promise<void> {
  const folder = targetFolder();
  if (!folder) {
    if (explicit) vscode.window.showWarningMessage("Synthra: open a folder first.");
    return;
  }
  if (child) {
    if (explicit)
      vscode.window.showInformationMessage("Synthra is already running for this window.");
    return;
  }

  // Auto-start is deliberately conservative: bootstrapping a folder the user
  // never opted into would write .gitignore entries, a CLAUDE.md policy block
  // and .claude/ hooks into someone's unrelated repo. An explicit command
  // bypasses the check — that IS the opt-in.
  if (!explicit && config().get<boolean>("requireExistingProject", true)) {
    if (!looksLikeSynthraProject(folder)) {
      out.appendLine(
        `[ext] ${folder} has no .synthra-graph/ or .synthra/ — skipping auto-start. ` +
          `Run "Synthra: Start for this project" to set it up here.`,
      );
      state = { kind: "idle" };
      render();
      return;
    }
  }

  const bin = config().get<string>("path", "syn") || "syn";
  const exe = resolveExecutable(bin);
  state = { kind: "starting", folder };
  render();
  out.appendLine(`[ext] starting: ${exe.command} ${exe.args.join(" ")}   (cwd: ${folder})`);
  if (exe.shell) {
    // Worth saying out loud: in shell mode the graceful stdin shutdown can't
    // reach the real process, so stopping falls back to kill() and may leave a
    // stale mcp_port behind.
    out.appendLine(
      "[ext] note: falling back to shell spawn — clean shutdown may not be possible. " +
        'Set "synthra.path" to the full path of syn to avoid this.',
    );
  }

  let proc: ChildProcess;
  try {
    proc = spawn(exe.command, exe.args, {
      cwd: folder,
      shell: exe.shell,
      stdio: ["pipe", "pipe", "pipe"],
      env: { ...process.env, SYN_NO_UPDATE_CHECK: "1" },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    out.appendLine(`[ext] spawn failed: ${message}`);
    state = { kind: "failed", folder, message };
    render();
    return;
  }

  child = proc;
  let buffered = "";
  let sawReady = false;

  proc.stdout?.on("data", (d: Buffer) => {
    const text = d.toString();
    out.append(text);
    if (sawReady) return;
    buffered += text;
    const m = READY_RE.exec(buffered);
    if (!m?.[1]) return;
    // A server stop() gave up on can still print late: it is not ours now.
    if (child !== proc) return;
    try {
      const info = JSON.parse(m[1]) as ReadyInfo;
      sawReady = true;
      state = { kind: "running", folder, info };
      render();
      out.appendLine(`[ext] ready — MCP on :${info.mcpPort}`);
      if (!info.mcpRegistered) {
        vscode.window.showWarningMessage(
          "Synthra started, but registering its MCP server with Claude failed — the IDE won't see graph_* tools. Run `syn doctor` for details.",
        );
      }
      if (info.dashboardUrl && config().get<boolean>("showDashboardNotification", false)) {
        vscode.window.showInformationMessage(`Synthra ready — dashboard at ${info.dashboardUrl}`);
      }
      // Health first (the update check reads the version it reports), then
      // polling. Both are off the startup path: the server is already usable.
      healthGen++;
      health = null;
      healthUnsupported = false;
      healUnsupported = false;
      void checkHealth(true).then(() => {
        startHealthPolling();
        return checkForUpdates(false);
      });
    } catch {
      // Malformed ready line: keep the process, stay in "starting". The log has
      // the raw text, and the user can still see what happened.
    }
  });

  proc.stderr?.on("data", (d: Buffer) => out.append(d.toString()));

  proc.on("error", (err) => {
    const notFound = (err as NodeJS.ErrnoException).code === "ENOENT";
    const message = notFound ? "Synthra isn't installed yet (no `syn` command)." : err.message;
    out.appendLine(`[ext] error: ${notFound ? `\`${bin}\` not found on PATH` : message}`);
    if (child !== proc) return;
    child = null;
    state = { kind: "failed", folder, message };
    render();
    if (notFound) noteMissing();
    else vscode.window.showErrorMessage(`Synthra: ${message}`);
  });

  proc.on("exit", (code, signal) => {
    out.appendLine(`[ext] syn exited (code=${code ?? "null"} signal=${signal ?? "none"})`);
    // stop() forces a server that ignores it after a few seconds and moves on.
    // Its exit can come after Repair or Restart started a new server, and
    // before extension 0.40 it wiped the new server's state.
    if (child !== proc) return;
    child = null;
    healthGen++;
    stopHealthPolling();
    health = null;
    // A non-zero exit before ready is a real failure worth surfacing; a clean
    // exit is either our own stop() or the user quitting the server themselves.
    if (!sawReady && code !== 0) {
      state = { kind: "failed", folder, message: `syn exited with code ${code}` };
    } else {
      state = { kind: "idle" };
    }
    render();
  });
}

/**
 * Stop by closing stdin, which is the shutdown path `--managed` waits on.
 *
 * Why not just kill(): on Windows there are no real POSIX signals, so kill()
 * becomes TerminateProcess and the CLI's `finally` — which unregisters the MCP
 * entry and deletes mcp_port / mcp_owner.json — never runs. The leftover port
 * file then points at nothing, and every hook silently no-ops. So: ask nicely,
 * wait, and only force it if the process ignores us.
 */
async function stop(): Promise<void> {
  const proc = child;
  if (!proc) return;
  out.appendLine("[ext] stopping (closing stdin so syn can clean up)…");
  // First, before shutdown begins: no poll may land in the window where the
  // server has already released mcp_port but is still answering.
  healthGen++;
  stopHealthPolling();

  const exited = new Promise<void>((resolve) => {
    proc.once("exit", () => resolve());
  });

  try {
    proc.stdin?.end();
  } catch {
    // already gone
  }

  const timedOut = await Promise.race([
    exited.then(() => false),
    new Promise<boolean>((r) => setTimeout(() => r(true), SHUTDOWN_GRACE_MS)),
  ]);

  if (timedOut) {
    out.appendLine("[ext] syn did not exit in time — forcing it.");
    try {
      proc.kill();
    } catch {
      // nothing more we can do
    }
  }

  child = null;
  stopHealthPolling();
  health = null;
  state = { kind: "idle" };
  render();
}

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  extContext = context;
  out = vscode.window.createOutputChannel("Synthra");
  status = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Right, 100);
  context.subscriptions.push(out, status);

  panels = new SynthraPanels(targetFolder(), {
    port: () => (state.kind === "running" ? state.info.mcpPort : null),
    notRunning: () =>
      synMissing
        ? "Synthra's engine isn't installed yet. Click Install Synthra below."
        : state.kind === "starting"
          ? "Synthra is starting…"
          : state.kind === "failed"
            ? "Synthra could not start. See the log (Synthra: Show log)."
            : 'Synthra is not running for this folder. Run "Synthra: Start for this project".',
    getJson,
    postJson,
    log: (line) => out.appendLine(line),
  });
  const editorPanel = new SynthraEditorPanel(context.extensionUri, targetFolder(), panels, (line) =>
    out.appendLine(line),
  );
  context.subscriptions.push(
    panels,
    editorPanel,
    vscode.commands.registerCommand("synthra.openPanel", () => editorPanel.show()),
    vscode.commands.registerCommand("synthra.install", () => installSynthra()),
    vscode.commands.registerCommand("synthra.openSettings", () => editorPanel.show("settings")),
  );

  context.subscriptions.push(
    vscode.commands.registerCommand("synthra.start", () => start(true)),
    vscode.commands.registerCommand("synthra.stop", () => stop()),
    vscode.commands.registerCommand("synthra.restart", () => restart()),
    vscode.commands.registerCommand("synthra.showOutput", () => out.show()),
    vscode.commands.registerCommand("synthra.openDashboard", () => {
      const url = state.kind === "running" ? state.info.dashboardUrl : null;
      if (!url) {
        vscode.window.showInformationMessage("Synthra's dashboard isn't running.");
        return;
      }
      vscode.env.openExternal(vscode.Uri.parse(url));
    }),
    vscode.commands.registerCommand("synthra.runDoctor", () => {
      const folder = targetFolder();
      if (!folder) {
        vscode.window.showWarningMessage("Synthra: open a folder first.");
        return;
      }
      // A terminal, not a spawn: doctor is for the human to read, and this way
      // its output lands somewhere they can scroll and copy from.
      const bin = config().get<string>("path", "syn") || "syn";
      const term = vscode.window.createTerminal({ name: "Synthra doctor", cwd: folder });
      term.sendText(`${bin} doctor .`);
      term.show();
    }),
    vscode.commands.registerCommand("synthra.showHealth", () => showHealth()),
    vscode.commands.registerCommand("synthra.repair", () => repair()),
    vscode.commands.registerCommand("synthra.checkForUpdates", () => checkForUpdates(true)),

    // Coming back to the window is when you're about to use Synthra — a cheap
    // re-check then catches a fault that appeared while you were away, without
    // waiting out the poll interval.
    vscode.window.onDidChangeWindowState((w) => {
      if (w.focused && Date.now() - lastHealthAt > FOCUS_RECHECK_MS) void checkHealth(false);
    }),
    vscode.workspace.onDidChangeConfiguration((e) => {
      if (e.affectsConfiguration("synthra.healthCheckMinutes") && state.kind === "running") {
        startHealthPolling();
      }
    }),
  );

  // Make sure a window close / extension reload never orphans the server.
  context.subscriptions.push({ dispose: () => void stop() });
  context.subscriptions.push({ dispose: () => stopHealthPolling() });

  render();

  if (config().get<boolean>("autoStart", true)) {
    await start(false);
  }

  // A brand-new user: no `syn`, and usually no Synthra project yet, so the
  // auto-start above never tried (and never failed). Ask once — off the
  // startup path, after the start above has had its say.
  if (state.kind === "idle" && !synMissing) {
    void runSyn(["--version"], 15_000).then((v) => {
      if (v === null && state.kind === "idle") noteMissing();
    });
  }
}

export async function deactivate(): Promise<void> {
  await stop();
}
