// `syn doctor` — read-only diagnosis of a project's Synthra setup + environment.
// Surfaces the common failure modes the dogfood log kept hitting: missing `jq`
// (Stop/PreToolUse bash hooks silently no-op → no token logging or gating), a
// stale or 0-symbol graph, no `.mcp.json` (the IDE can't see graph_* tools), and
// an outdated policy block / uninstalled hooks. Never mutates anything.

import { readFile, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";

import spawn from "cross-spawn";

import { SCHEMA_VERSION } from "../graph/types.js";
import type { GraphSchema } from "../graph/types.js";
import { POLICY_VERSION } from "../hooks/claude-md.js";
import { ourHookCounts, type HooksConfig } from "../hooks/hooks-config.js";
import { hooksState } from "../hooks/installer.js";
import { readHeartbeat } from "../server/heartbeat.js";
import type { McpConnection } from "../server/mcp.js";
import { probeHealth, sameRoot } from "../server/owner.js";
import { claudePolicy } from "./claude-policy.js";
import {
  CODEX_HOOKS,
  codexConfigPath,
  codexEntry,
  codexHooksInstalled,
  codexHooksPath,
} from "./codex-command.js";
import { loadConfig } from "../shared/config.js";
import { log } from "../shared/logger.js";
import { resolvePaths } from "../shared/paths.js";

export type CheckStatus = "ok" | "warn" | "fail";

export interface DoctorCheck {
  status: CheckStatus;
  label: string;
  detail: string;
  /** "restart": restarting Synthra (what `syn .` does on start) fixes this,
   *  so the IDE extension may do it by itself (v0.48). Absent: it needs the
   *  user (a new Claude session, a policy, a broken settings file). */
  fix?: "restart";
}

/** The problems a restart fixes: every port-file problem, and the setup
 *  pieces `syn .` rewrites on start (hooks, .mcp.json, the CLAUDE.md block, a
 *  missing map) when the check's own advice is to run it. Not a settings file
 *  that won't parse (Synthra never overwrites it), an empty map (a rescan
 *  finds nothing new), or anything about Claude, policies or tools. */
const RESTART_LABELS = new Set(["MCP registration", "Graph", "CLAUDE.md policy", "Hooks"]);
const RESTART_ADVICE = /Restart Synthra|run `syn \.`|re-run `syn \.`|re-run `syn scan`/i;

export function markRestartFixes(checks: DoctorCheck[]): DoctorCheck[] {
  for (const c of checks) {
    if (c.status === "ok") continue;
    if (
      c.label === "MCP server" ||
      (RESTART_LABELS.has(c.label) && RESTART_ADVICE.test(c.detail))
    ) {
      c.fix = "restart";
    }
  }
  return checks;
}

const ICON: Record<CheckStatus, string> = { ok: "✅", warn: "⚠️", fail: "❌" };

function binWorks(bin: string, args: string[]): Promise<boolean> {
  return new Promise((res) => {
    let proc: ReturnType<typeof spawn>;
    try {
      proc = spawn(bin, args, { stdio: "ignore" });
    } catch {
      res(false);
      return;
    }
    proc.on("error", () => res(false));
    proc.on("exit", (code) => res(code === 0));
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * The `MCP server` check: read the port file the hooks read, then ask whoever
 * holds that port who they serve.
 *
 * Three distinct failures hide behind "the port file exists":
 *   - nobody is listening → the file is a corpse from a hard kill, and hooks
 *     have been no-oping silently ever since;
 *   - someone is listening but serves another project → that port was recycled,
 *     so this project's hooks are reading and writing *their* state;
 *   - it's a live server for this project → all good.
 */
async function checkMcpServer(portFile: string, projectRoot: string): Promise<DoctorCheck> {
  const label = "MCP server";
  let raw: string;
  try {
    raw = (await readFile(portFile, "utf8")).trim();
  } catch {
    return {
      status: "ok",
      label,
      detail: "not running (no mcp_port) — hooks stay inert until you run `syn .` here.",
    };
  }

  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0) {
    return { status: "warn", label, detail: `mcp_port is not a port number (${raw || "empty"}).` };
  }

  const health = await probeHealth(port);
  if (!health) {
    return {
      status: "warn",
      label,
      detail: `stale port file — nothing is listening on :${port}, so every hook silently no-ops (no gating, no CONTEXT.md refresh). Run \`syn .\` here.`,
    };
  }
  if (!sameRoot(health.project_root, projectRoot)) {
    return {
      status: "fail",
      label,
      detail: `:${port} is served by a different project (${health.project_root}) — this project's hooks are talking to it. Run \`syn .\` here to take a fresh port.`,
    };
  }
  return { status: "ok", label, detail: `listening on :${port} (pid ${health.pid})` };
}

/**
 * The `MCP server` check as run BY the server, about itself (`GET /doctor`).
 *
 * Probing our own /health over HTTP from inside a request handler would work,
 * but it proves nothing — we are obviously alive, we are answering. The failure
 * that matters from in here is the port file naming somebody else: the hooks
 * read `mcp_port`, so if it no longer says our port, every hook in this project
 * is talking to another process while we sit here looking healthy.
 */
async function checkSelfPort(portFile: string, selfPort: number): Promise<DoctorCheck> {
  const label = "MCP server";
  let raw: string;
  try {
    raw = (await readFile(portFile, "utf8")).trim();
  } catch {
    return {
      status: "fail",
      label,
      detail: `mcp_port is missing — this server is up on :${selfPort}, but the hooks can't find it, so every hook silently no-ops. Restart Synthra.`,
    };
  }
  if (Number(raw) !== selfPort) {
    return {
      status: "fail",
      label,
      detail: `mcp_port says :${raw || "(empty)"} but this server is :${selfPort} — the hooks are talking to someone else. Restart Synthra.`,
    };
  }
  return { status: "ok", label, detail: `listening on :${selfPort} (pid ${process.pid})` };
}

export interface DoctorCheckOptions {
  /** Include the checks that spawn processes (Node, jq, `claude --version`).
   *  Default true. The IDE extension polls with this off: the environment
   *  doesn't change between polls, and `claude --version` alone is a Node
   *  cold start every few minutes for nothing. */
  environment?: boolean;
  /** Set when the server runs the checks about itself — swaps the HTTP
   *  self-probe for a direct port-file comparison (see checkSelfPort). */
  selfPort?: number;
  /** Server only: who connected to its MCP tools, and when it started. */
  connection?: McpConnection | null;
  /** Server only: a client that came through `syn mcp` (Codex). */
  codexConnection?: McpConnection | null;
  /** Codex's config file. Tests point it elsewhere. */
  codexConfig?: string;
  /** Codex's hooks file. Tests point it elsewhere. */
  codexHooks?: string;
  startedAt?: string;
}

/** The worst status in a set of checks — what the IDE status bar shows. */
export function worstStatus(checks: DoctorCheck[]): CheckStatus {
  if (checks.some((c) => c.status === "fail")) return "fail";
  if (checks.some((c) => c.status === "warn")) return "warn";
  return "ok";
}

/** Collect the diagnostic checks for a project. Pure of console output so it can
 *  be tested; doctorCommand() wraps it with printing. */
export async function runDoctorChecks(
  projectRoot: string,
  opts: DoctorCheckOptions = {},
): Promise<DoctorCheck[]> {
  const paths = resolvePaths(projectRoot);
  const cfg = loadConfig();
  const checks: DoctorCheck[] = [];
  if (opts.environment !== false) await environmentChecks(checks, cfg.claudeBin);

  await projectChecks(checks, projectRoot, paths, opts.selfPort, opts);
  return markRestartFixes(checks);
}

async function environmentChecks(checks: DoctorCheck[], claudeBin: string): Promise<void> {
  // Node version
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  checks.push(
    nodeMajor >= 18
      ? { status: "ok", label: "Node", detail: `v${process.versions.node}` }
      : {
          status: "fail",
          label: "Node",
          detail: `v${process.versions.node} — Synthra needs Node >= 18`,
        },
  );

  // jq — required by the bash hooks; on Windows the installer uses .ps1 instead.
  const hasJq = await binWorks("jq", ["--version"]);
  if (process.platform === "win32") {
    checks.push({
      status: "ok",
      label: "jq",
      detail: hasJq
        ? "present (not required — Windows uses .ps1 hooks)"
        : "not required on Windows (.ps1 hooks)",
    });
  } else {
    checks.push(
      hasJq
        ? { status: "ok", label: "jq", detail: "present" }
        : {
            status: "warn",
            label: "jq",
            detail:
              "missing — Stop/PreToolUse bash hooks silently no-op (no token logging or gating). Install jq (brew/apt).",
          },
    );
  }

  // claude CLI — the buttons that start Claude need it.
  const hasClaude = await binWorks(claudeBin, ["--version"]);
  checks.push(
    hasClaude
      ? { status: "ok", label: "claude CLI", detail: `'${claudeBin}' on PATH` }
      : {
          status: "warn",
          label: "claude CLI",
          detail: `'${claudeBin}' not found — the buttons that start Claude need it (set SYN_CLAUDE_BIN to override).`,
        },
  );
}

async function readPort(file: string): Promise<number | null> {
  const n = Number((await readFile(file, "utf8").catch(() => "")).trim());
  return Number.isInteger(n) && n > 0 ? n : null;
}

async function checkRegistration(
  projectRoot: string,
  portFile: string,
  selfPort: number | undefined,
): Promise<DoctorCheck> {
  const label = "MCP registration";
  const running = selfPort ?? (await readPort(portFile));
  let entry: { url?: unknown; alwaysLoad?: unknown } | undefined;
  try {
    const mcp = JSON.parse(await readFile(join(projectRoot, ".mcp.json"), "utf8")) as {
      mcpServers?: Record<string, { url?: unknown; alwaysLoad?: unknown }>;
    };
    entry = mcp.mcpServers?.synthra;
  } catch {
    entry = undefined;
  }
  if (!entry) {
    return running === null
      ? {
          status: "ok",
          label,
          detail: "not registered while Synthra is stopped here (it registers when it starts)",
        }
      : {
          status: "warn",
          label,
          detail: `Synthra runs on :${running} but .mcp.json doesn't name it, so Claude can't use its tools. Restart Synthra.`,
        };
  }
  const m = typeof entry.url === "string" ? /:(\d+)(?:\/|$)/.exec(entry.url) : null;
  const port = m?.[1] ? Number(m[1]) : null;
  if (running !== null && port !== running) {
    return {
      status: "warn",
      label,
      detail: `.mcp.json points at :${port ?? "?"} but Synthra runs on :${running}. Restart Synthra.`,
    };
  }
  return {
    status: "ok",
    label,
    detail: `.mcp.json names Synthra at :${port ?? "?"}${entry.alwaysLoad === true ? ", map tools kept loaded" : ""}`,
  };
}

/** How long before its own SessionStart hook a chat can have connected, and
 *  how long after it the doctor waits: Claude Code tries more than once. */
const CONNECT_BEFORE_MS = 60_000;
const CONNECT_AFTER_MS = 2 * 60_000;

/**
 * Did the last new Claude chat here reach Synthra's tools?
 *
 * Until v0.55 this asked whether any hook had fired since the server started
 * without a handshake. An open chat goes on after a restart without a new
 * handshake, so every restart raised the warning, Repair included. Now only a
 * chat that started and never connected counts, and both times are on disk.
 */
async function checkConnection(
  heartbeatFile: string,
  connection: McpConnection | null,
): Promise<DoctorCheck> {
  const label = "Claude connection";
  const beat = await readHeartbeat(heartbeatFile);
  const session = Date.parse(beat?.session ?? "");
  // The newer of the two: the file is up to half a minute behind.
  const connected = Math.max(
    Date.parse(beat?.connected ?? "") || 0,
    Date.parse(connection?.lastSeen ?? "") || 0,
  );
  const missed =
    Number.isFinite(session) &&
    Date.now() - session > CONNECT_AFTER_MS &&
    connected < session - CONNECT_BEFORE_MS;
  if (missed) {
    return {
      status: "warn",
      label,
      detail:
        "the last Claude chat started here has not connected to Synthra's tools. In that chat, type /mcp and reconnect synthra, or start a new chat. If this stays, check the Claude Code policy line below.",
    };
  }
  if (connection) {
    const who = `${connection.client === "claude-code" ? "Claude Code" : connection.client}${connection.clientVersion ? ` ${connection.clientVersion}` : ""}`;
    return {
      status: "ok",
      label,
      detail: `${who} uses Synthra's tools (MCP ${connection.protocol}, last call ${ago(connection.lastSeen)})`,
    };
  }
  return {
    status: "ok",
    label,
    detail: beat?.connected
      ? `Claude last used Synthra's tools ${ago(beat.connected)}; an open chat connects again by itself`
      : "no new Claude chat here yet",
  };
}

/** Codex reaches Synthra through `syn mcp` (v0.41) and `syn hook` (v0.42).
 *  No line at all without a Codex config: most people don't use Codex. */
async function checkCodex(
  connection: McpConnection | null,
  configFile: string,
  hooksFile: string,
): Promise<DoctorCheck | null> {
  const label = "Codex";
  const entry = await codexEntry(configFile);
  if (!connection && !entry) return null;
  if (!connection && entry && !entry.present) {
    return {
      status: "ok",
      label,
      detail: "Codex can use Synthra's map and hooks too: run `syn codex` once.",
    };
  }
  if (entry?.command !== undefined && entry.command !== "syn") {
    return {
      status: "warn",
      label,
      detail: `Codex starts "${entry.command}" for Synthra, not \`syn mcp\`. Run \`syn codex\` to fix it.`,
    };
  }
  const hooks = await codexHooksInstalled(hooksFile);
  const hooksNote =
    hooks?.length === Object.keys(CODEX_HOOKS).length
      ? "hooks installed (trust them once: run `codex` in a terminal, then /hooks)"
      : "no hooks yet: run `syn codex` again for memory and tracking";
  if (connection) {
    const who = connection.client === "codex-mcp-client" ? "Codex" : connection.client;
    return {
      status: "ok",
      label,
      detail: `${who}${connection.clientVersion ? ` ${connection.clientVersion}` : ""} uses Synthra's tools through \`syn mcp\` (last call ${ago(connection.lastSeen)}); ${hooksNote}`,
    };
  }
  return {
    status: "ok",
    label,
    detail: `set up (\`syn codex\`), ${hooksNote}; start a Codex session to use the map`,
  };
}

function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  return s < 90
    ? `${s}s ago`
    : s < 5400
      ? `${Math.round(s / 60)} min ago`
      : `${Math.round(s / 3600)} h ago`;
}

async function projectChecks(
  checks: DoctorCheck[],
  projectRoot: string,
  paths: ReturnType<typeof resolvePaths>,
  selfPort: number | undefined,
  opts: DoctorCheckOptions = {},
): Promise<void> {
  // Graph
  if (!(await exists(paths.infoGraph))) {
    checks.push({
      status: "warn",
      label: "Graph",
      detail: "no info_graph.json — run `syn .` (or `syn scan`) here.",
    });
  } else {
    try {
      const graph = JSON.parse(await readFile(paths.infoGraph, "utf8")) as GraphSchema;
      const parts = [`${graph.symbol_count} symbols`, `${graph.file_count} files`];
      let status: CheckStatus = "ok";
      const ageMs = Date.now() - Date.parse(graph.generated_at);
      if (Number.isFinite(ageMs))
        parts.push(`scanned ${Math.max(0, Math.round(ageMs / 60000))}m ago`);
      if (graph.schema_version !== SCHEMA_VERSION) {
        status = "warn";
        parts.push(`schema v${graph.schema_version} ≠ v${SCHEMA_VERSION} (auto-rescans on serve)`);
      }
      if (graph.symbol_count === 0) {
        status = "warn";
        parts.push("0 symbols — unsupported language or nothing indexed");
      }
      checks.push({ status, label: "Graph", detail: parts.join(" · ") });
    } catch {
      checks.push({
        status: "warn",
        label: "Graph",
        detail: "info_graph.json unreadable — re-run `syn scan`.",
      });
    }
  }

  // Is a server actually reachable on the port the hooks will use?
  //
  // Worth its own check because the failure is invisible: every hook script
  // ends in `catch { exit 0 }`, so a dead port means the Moat stops gating and
  // CONTEXT.md stops refreshing with nothing logged anywhere.
  checks.push(
    selfPort === undefined
      ? await checkMcpServer(paths.mcpPort, projectRoot)
      : await checkSelfPort(paths.mcpPort, selfPort),
  );

  // MCP registration: .mcp.json must name Synthra, at the port it runs on.
  // Synthra removes its entry when it stops, so "not registered" is only a
  // problem while it runs.
  checks.push(await checkRegistration(projectRoot, paths.mcpPort, selfPort));

  // Did Claude Code really connect? Only the server itself knows.
  if (selfPort !== undefined && opts.startedAt) {
    checks.push(await checkConnection(paths.heartbeat, opts.connection ?? null));
  }

  // Codex, through `syn mcp`. Shown only to people who have Codex.
  const codex = await checkCodex(
    opts.codexConnection ?? null,
    opts.codexConfig ?? codexConfigPath(),
    opts.codexHooks ?? codexHooksPath(),
  );
  if (codex) checks.push(codex);

  // Claude Code settings that switch hooks or MCP servers off.
  const policy = await claudePolicy(projectRoot).catch(() => []);
  checks.push(
    policy.length === 0
      ? {
          status: "ok",
          label: "Claude Code policy",
          detail: "no settings file here turns off Synthra's hooks or tools",
        }
      : {
          status: policy.some((p) => p.status === "fail") ? "fail" : "warn",
          label: "Claude Code policy",
          detail: `${policy.map((p) => p.text).join("; ")}.`,
        },
  );

  // CLAUDE.md policy block
  if (!(await exists(paths.claudeMd))) {
    checks.push({
      status: "warn",
      label: "CLAUDE.md policy",
      detail: "no CLAUDE.md — run `syn .` to scaffold + inject the policy block.",
    });
  } else {
    const md = await readFile(paths.claudeMd, "utf8");
    if (md.includes(`synthra-policy v${POLICY_VERSION} BEGIN`)) {
      checks.push({
        status: "ok",
        label: "CLAUDE.md policy",
        detail: `policy block v${POLICY_VERSION}`,
      });
    } else {
      const m = md.match(/synthra-policy v(\d+) BEGIN/);
      checks.push({
        status: "warn",
        label: "CLAUDE.md policy",
        detail: m
          ? `policy block is v${m[1]}, current is v${POLICY_VERSION} — re-run \`syn .\` to refresh.`
          : "no synthra-policy block — run `syn .`.",
      });
    }
  }

  // Hooks installed
  if (!(await exists(paths.claudeSettings))) {
    checks.push({
      status: "warn",
      label: "Hooks",
      detail: "no .claude/settings.local.json — run `syn .` to install hooks.",
    });
  } else {
    // Detect by script path, not by the `meta` marker: Claude Code co-owns this
    // file and drops that key when it rewrites it, which used to make doctor
    // report "no hooks" while every hook was installed and firing.
    const s = await readFile(paths.claudeSettings, "utf8");
    let counts: Map<string, number> | undefined;
    try {
      counts = ourHookCounts(JSON.parse(s) as HooksConfig);
    } catch {
      counts = undefined;
    }
    const worst = counts ? Math.max(0, ...counts.values()) : 0;
    if (!counts) {
      checks.push({
        status: "warn",
        label: "Hooks",
        detail: "settings.local.json is not valid JSON — hook state unknown.",
      });
    } else if (worst === 0) {
      checks.push({
        status: "warn",
        label: "Hooks",
        detail: "settings.local.json present but no Synthra hooks — run `syn .`.",
      });
    } else if (worst > 1) {
      checks.push({
        status: "warn",
        label: "Hooks",
        // Each extra copy is another run of the same hook on every event.
        detail: `registered ${worst}× in .claude/settings.local.json — every hook fires ${worst} times. Run \`syn .\` to repair.`,
      });
    } else if ((await hooksState(paths)) !== "current") {
      checks.push({
        status: "warn",
        label: "Hooks",
        detail:
          "a hook script in .claude/hooks is missing or not the one this Synthra writes — run `syn .`.",
      });
    } else {
      checks.push({
        status: "ok",
        label: "Hooks",
        detail: `registered in .claude/settings.local.json (${counts.size} events)`,
      });
    }
  }
}

/** Replace the user's home directory (either slash direction) with `~` so a
 *  shared diagnostic never leaks a username or machine path. */
export function redactHome(text: string, home = homedir()): string {
  if (!home) return text;
  const variants = [home, home.replace(/\\/g, "/"), home.replace(/\//g, "\\")];
  let out = text;
  for (const v of new Set(variants)) {
    out = out.split(v).join("~");
  }
  return out;
}

export interface ReportInfo {
  version: string;
  platform: string;
  arch: string;
  node: string;
  claudeBin: string;
}

/**
 * Copy-pasteable markdown diagnostic for GitHub issues — shared by
 * `syn doctor --report` and the dashboard's Report dialog (single source of
 * truth). Every line passes through redactHome; the project root is
 * deliberately not included.
 */
export function buildDiagnosticReport(checks: DoctorCheck[], info: ReportInfo): string {
  const lines = [
    "### Synthra diagnostic report",
    "",
    `- Synthra: v${info.version}`,
    `- OS: ${info.platform} ${info.arch}`,
    `- Node: v${info.node}`,
    `- claude bin: ${redactHome(info.claudeBin)}`,
    "",
  ];
  for (const c of checks) {
    lines.push(`- ${ICON[c.status]} **${c.label}** — ${redactHome(c.detail)}`);
  }
  return lines.join("\n");
}

export interface DoctorOptions {
  /** Emit the markdown diagnostic (raw stdout, pipe-friendly) instead of the
   *  human checklist. */
  report?: boolean;
  /** Synthra version for the report header (injected by the CLI entry). */
  version?: string;
}

export async function doctorCommand(rawPath: string, opts: DoctorOptions = {}): Promise<void> {
  const projectRoot = resolve(rawPath);
  const checks = await runDoctorChecks(projectRoot);

  if (opts.report) {
    console.log(
      buildDiagnosticReport(checks, {
        version: opts.version ?? "unknown",
        platform: process.platform,
        arch: process.arch,
        node: process.versions.node,
        claudeBin: loadConfig().claudeBin,
      }),
    );
    return;
  }

  log.info("");
  log.info(`  Synthra doctor — ${projectRoot}`);
  log.info("");
  for (const c of checks) {
    log.info(`  ${ICON[c.status]}  ${c.label.padEnd(18)}${c.detail}`);
  }
  const warn = checks.filter((c) => c.status === "warn").length;
  const fail = checks.filter((c) => c.status === "fail").length;
  log.info("");
  log.info(
    fail === 0 && warn === 0 ? "  All checks passed." : `  ${fail} failed · ${warn} warning(s).`,
  );
  log.info("");
}
