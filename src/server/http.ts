// HTTP server (Hono). Hosts the routes hooks need (/prime, /pack, /log,
// /gate, /activity) and serves the loaded graph from memory. The MCP-protocol
// envelope (/mcp endpoint, JSON-RPC) is wired in M3.

import { readFile } from "node:fs/promises";

import { serve } from "@hono/node-server";
import { Hono } from "hono";

import { ActivityStore } from "../activity/activity-log.js";
import { createFileWatcher, type FileWatcher } from "../activity/file-watcher.js";
import { createGitWatcher, type GitWatcher } from "../activity/git-watcher.js";
import { runDoctorChecks, worstStatus } from "../cli/doctor-command.js";
import { scanProject } from "../cli/scan-command.js";
import { checkLocalJsonPost, whoAnswered } from "../dashboard/origin-guard.js";
import { readGraph, readSymbolIndex } from "../graph/store.js";
import { SCHEMA_VERSION } from "../graph/types.js";
import { runCurator } from "../learn/curator.js";
import { offerVerifySkill } from "../learn/verify-skill.js";
import { LearnRuntime } from "../learn/runtime.js";
import { loadConfig } from "../shared/config.js";
import { forbiddenHostMessage, isAllowedHost } from "../shared/host-guard.js";
import { log } from "../shared/logger.js";
import { isForProject } from "../shared/mcp-registration.js";
import { type SynthraPaths, resolvePaths, sameRoot } from "../shared/paths.js";
import { listProjects } from "../shared/project-registry.js";
import {
  type Backup,
  checkBackup,
  createBackup,
  restoreBackup,
  restoreSummary,
} from "../learn/backup.js";
import type { ServerContext } from "./context.js";
import { healProject, healSettled } from "./heal.js";
import { type HookName, noteConnection, noteHook, noteSession } from "./heartbeat.js";
import { handleMcpRequest, mcpConnection, VIA_HEADER } from "./mcp.js";
import { checkOwner, claimOwnership, releaseOwnership } from "./owner.js";
import { answers, reserveFreePort, type PortReservation } from "./port.js";
import { type Reindexer, createReindexer, rescanAndSwap } from "./reindex.js";
import { handleActivity } from "./routes/activity.js";
import { handleContextUpdate } from "./routes/context-update.js";
import { handleGate } from "./routes/gate.js";
import {
  handleAnswer,
  handleBlob,
  handleCuratorRun,
  handleAnswerAll,
  handleAnswerGroup,
  handleDelete,
  handlePin,
  handleRestore,
} from "./routes/learning.js";
import { handleLog } from "./routes/log.js";
import { handleNudge } from "./routes/nudge.js";
import { handlePack } from "./routes/pack.js";
import { handlePanels } from "./routes/panels.js";
import { handlePrime } from "./routes/prime.js";
import { handleRoute } from "./routes/route.js";
import { handleSettingsPost, settingsView } from "./routes/settings.js";
import {
  handleCheckUpdates,
  handleFixCommand,
  handleHold,
  handleMissingCommand,
  handleMissingDismiss,
  handleUpdateCommand,
  handleUpdateDiff,
} from "./routes/skill-updates.js";

export const JSON_UTF8 = "application/json; charset=UTF-8";

export interface ServerHandle {
  port: number;
  url: string;
  /** True when a live server already owned this project and we deferred to it
   *  (v0.26). The caller must NOT re-register MCP or treat this as its own. */
  alreadyRunning?: boolean;
  stop(): Promise<void>;
}

export interface StartOptions {
  /** Override the port range search. */
  port?: number;
  /** Recorded in the owner file for diagnostics. */
  version?: string;
}

async function loadContext(paths: SynthraPaths): Promise<ServerContext> {
  try {
    let [graph, symbolIndex] = await Promise.all([
      readGraph(paths.infoGraph),
      readSymbolIndex(paths.symbolIndex),
    ]);

    // Rescan when the graph can't be used as-is. Three causes, one remedy:
    // it isn't there, it's damaged (already quarantined by the reader), or it
    // was written by an older Synthra with an incompatible shape. The graph is
    // derived from the filesystem, so rebuilding costs time and loses nothing —
    // far better than the fatal "Run `syn scan` first" this used to throw, which
    // refused to start over a file we could regenerate ourselves.
    const why =
      graph === null || symbolIndex === null
        ? "graph missing or unreadable"
        : graph.schema_version !== SCHEMA_VERSION
          ? `graph schema v${graph.schema_version} ≠ current v${SCHEMA_VERSION}`
          : null;

    if (why) {
      log.info(`${why} — rescanning…`);
      await scanProject(paths.projectRoot, { silent: true });
      [graph, symbolIndex] = await Promise.all([
        readGraph(paths.infoGraph),
        readSymbolIndex(paths.symbolIndex),
      ]);
    }

    if (graph === null || symbolIndex === null) {
      // A fresh scan still didn't produce a readable graph — that's a real
      // failure worth stopping for, not something a retry fixes.
      throw new Error(`graph at ${paths.infoGraph} is unreadable after a rescan`);
    }

    const activity = new ActivityStore(paths.activityLog);
    // Usage-learning runtime: loads the decayed aggregate (replaying the raw
    // access log if the aggregate is cold). Best-effort — never blocks startup.
    const learn = await LearnRuntime.load(paths.accessLog, paths.learnStore);
    return { paths, graph, symbolIndex, activity, learn };
  } catch (err) {
    throw new Error(
      `failed to load graph from ${paths.infoGraph}: ${(err as Error).message}. ` +
        `Run \`syn scan\` first.`,
    );
  }
}

function buildApp(ctx: ServerContext, port: number, version: string): Hono {
  const app = new Hono();
  /** Doctor compares hook activity after this with Claude's MCP connection. */
  const startedAt = new Date().toISOString();

  // First, and on every route rather than per-handler — a guard you have to
  // remember to add is a guard that gets missed on the next route. This one
  // matters most here: /mcp exposes graph_read, which reads any file in the
  // project, to anyone who can get a request through.
  app.use("*", async (c, next) => {
    const host = c.req.header("host");
    if (!isAllowedHost(host, port, loadConfig().allowedHosts)) {
      log.warn(`refused request with Host: ${host ?? "(none)"}`);
      return c.json({ error: forbiddenHostMessage(host) }, 403);
    }
    await next();
  });

  // Every POST changes something (a skill, a setting, the memory files, the
  // Moat's log), so none may come from a web page. The Host check above stops
  // DNS rebinding, but a page on any site can still fire a "simple" no-cors
  // POST at 127.0.0.1 — text/plain body, its own Origin — and the server would
  // act on it: turn approval off, then plant a global skill through /mcp. A
  // browser can only send application/json cross-site after a CORS preflight
  // this server never answers, and it always names its Origin. The hooks
  // (curl / Invoke-RestMethod), the IDE extension and Claude Code's MCP client
  // all send application/json with no browser Origin, so they pass.
  app.use("*", async (c, next) => {
    if (c.req.method === "POST") {
      const guard = checkLocalJsonPost(c.req.header("content-type"), c.req.header("origin"), port);
      if (!guard.ok) {
        // The log gets the short reason and where the request came from: an
        // origin like http://localhost:5173 points at the app whose traffic
        // landed here. Plain characters only; the header is the sender's.
        const from = (c.req.header("origin") ?? "").replace(/[^\x21-\x7e]/g, "").slice(0, 100);
        const why = guard.error.split(". ")[0];
        log.warn(`refused POST ${c.req.path.slice(0, 120)}${from ? ` from ${from}` : ""}: ${why}`);
        return c.json({ error: guard.error }, guard.status);
      }
    }
    await next();
  });

  // Hono sends JSON with no charset. PowerShell 5.1 then reads it as Latin-1,
  // and every accent or arrow in the primer reached Claude as junk (v0.49).
  app.use("*", async (c, next) => {
    await next();
    if (c.res.headers.get("content-type") === "application/json") {
      c.res.headers.set("content-type", JSON_UTF8);
    }
  });

  app.get("/", (c) =>
    c.json({
      service: "synthra",
      version,
      port,
      file_count: ctx.graph.file_count,
      symbol_count: ctx.graph.symbol_count,
      generated_at: ctx.graph.generated_at,
    }),
  );

  // Liveness AND identity. Ports are machine-global and mcp_port outlives the
  // process that wrote it, so "something answered" is not the same as "our
  // server answered" — a stale port file can name a port another project's
  // Synthra now owns. Callers compare project_root before trusting it.
  app.get("/health", (c) =>
    c.json({ ok: true, project_root: ctx.paths.projectRoot, pid: process.pid, port }),
  );

  // `syn doctor`, served live — the IDE extension polls this to drive its
  // status-bar health light. Every serious Synthra failure so far has been
  // silent (hooks registered seven times, a dead port file no-oping every hook,
  // CRLF hook scripts), and doctor could see most of them; nobody runs doctor
  // without a reason. `?env=1` adds the checks that spawn processes (Node, jq,
  // `claude --version`) — the extension asks for those once, not per poll.
  // `version` is the version of THIS server process, which is not necessarily
  // what's installed: another window may have upgraded the package since.
  const doctor = (environment: boolean) =>
    runDoctorChecks(ctx.paths.projectRoot, {
      environment,
      selfPort: port,
      connection: mcpConnection(ctx),
      codexConnection: mcpConnection(ctx, "stdio"),
      startedAt,
    });
  app.get("/doctor", async (c) => {
    const checks = await doctor(c.req.query("env") === "1");
    return c.json({ version, status: worstStatus(checks), checks });
  });

  // Fix what the doctor marks as fixable, in place (v0.55). A restart fixes the
  // same things, but it cuts every open Claude chat off from the tools.
  // `healed` names the checks that were wrong and are fine now.
  app.post("/heal", async (c) => {
    const before = (await doctor(false)).filter((x) => x.status !== "ok" && x.fix === "restart");
    if (before.length > 0) await healProject(ctx, port, version);
    const checks = await doctor(false);
    const wrong = new Set(checks.filter((x) => x.status !== "ok").map((x) => x.label));
    const healed = before.map((x) => x.label).filter((l) => !wrong.has(l));
    if (healed.length > 0) log.info(`fixed by itself: ${healed.join(", ")}`);
    return c.json({ version, status: worstStatus(checks), checks, healed });
  });

  // The heartbeat tells the doctor that Claude Code's hooks work. Codex's
  // hooks (`syn hook`, v0.42) call the same routes with the via header and
  // must not count: they would hide a broken Claude setup.
  const beat = (hook: HookName, c: { req: { header(name: string): string | undefined } }) => {
    if (!c.req.header(VIA_HEADER)) noteHook(ctx.paths.heartbeat, hook, version);
  };

  app.get("/prime", async (c) => {
    beat("start", c);
    // A new Claude chat, not a resumed or compacted one: it connects to the
    // MCP server now or not at all, and the doctor waits to see it.
    if (c.req.query("source") === "startup") noteSession(ctx.paths.heartbeat, version);
    return c.json(await handlePrime(ctx, port));
  });

  app.post("/pack", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handlePack(body, ctx));
  });

  app.post("/log", async (c) => {
    beat("reply", c);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleLog(body, ctx));
  });

  // The Stop hook, after /log: should Claude take one more step to save what
  // it learned? Answers {} or {reason}.
  app.post("/nudge", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleNudge(body, ctx));
  });

  app.post("/gate", async (c) => {
    beat("tools", c);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleGate(body, ctx));
  });

  // The Dispatcher: the UserPromptSubmit hook posts each prompt; a non-empty
  // hint is injected into the conversation as added context.
  app.post("/route", async (c) => {
    beat("prompt", c);
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleRoute(body, ctx));
  });

  app.get("/activity", async (c) => {
    const sinceParam = c.req.query("since");
    const sinceMs = sinceParam ? Number(sinceParam) : undefined;
    return c.json(await handleActivity(Number.isFinite(sinceMs) ? sinceMs : undefined, ctx));
  });

  // The IDE extension's sidebar (Memory, Capabilities, Agents). `?fresh=1`
  // rescans skills and agents now — the extension asks for that when one of
  // their files changed.
  app.get("/panels", async (c) =>
    c.json(await handlePanels(ctx, { fresh: c.req.query("fresh") === "1" })),
  );

  app.post("/context-update", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleContextUpdate(body, ctx));
  });

  // The Learning tab: approve or reject a skill proposal, and the stored
  // before/after texts its diffs show.
  app.post("/skills/approve", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleAnswer("approve", body, ctx));
  });
  app.post("/skills/reject", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleAnswer("reject", body, ctx));
  });
  app.get("/skills/blob", async (c) => c.json(await handleBlob(c.req.query("sha"), ctx)));
  // The Curator card: pin, restore, run now.
  app.post("/skills/pin", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handlePin(body, ctx));
  });
  app.post("/skills/restore", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleRestore(body, ctx));
  });
  // Backup and restore (the Settings tab): the user's skills for every
  // project, notes, favorites and history, as one JSON file for a new device.
  app.get("/backup", async (c) => c.json(await createBackup(ctx.paths, { version })));
  app.post("/restore", async (c) => {
    const body = (await c.req.json().catch(() => ({}))) as { backup?: unknown };
    const bad = checkBackup(body?.backup);
    if (bad) return c.json({ ok: false, error: bad });
    const report = await restoreBackup(ctx.paths, body.backup as Backup);
    return c.json({ ok: true, report, lines: restoreSummary(report, { commands: false }) });
  });

  // A merge's changes, answered together and in order.
  app.post("/skills/answer-group", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleAnswerGroup(body, ctx));
  });
  // "Approve all": the waiting changes the user saw, by id.
  app.post("/skills/answer-all", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleAnswerAll(body, ctx));
  });
  // The Capabilities tab: delete a skill (it moves to the archive).
  app.post("/skills/delete", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleDelete(body, ctx));
  });
  app.post("/curator/run", async (c) => c.json(await handleCuratorRun(ctx)));
  // Updates for the skills installed with npx skills (the Capabilities tab).
  app.post("/skills/updates/check", async (c) => c.json(await handleCheckUpdates(ctx)));
  app.get("/skills/update-diff", async (c) =>
    c.json(await handleUpdateDiff(c.req.query("name"), ctx)),
  );
  app.post("/skills/hold", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleHold(body, ctx));
  });
  app.post("/skills/update-command", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleUpdateCommand(body, ctx));
  });
  app.post("/skills/fix-command", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleFixCommand(body, ctx));
  });
  // What a restored backup lists and this machine lacks (the Capabilities tab).
  app.post("/skills/missing/command", async (c) => c.json(await handleMissingCommand(ctx)));
  app.post("/skills/missing/dismiss", async (c) => c.json(await handleMissingDismiss(ctx)));

  // The IDE's Settings tab: ~/.synthra/settings.json, with where each value
  // comes from. POST {key, value} sets one (value null = back to default).
  app.get("/settings", (c) => c.json(settingsView()));
  app.post("/settings", async (c) => {
    const body = await c.req.json().catch(() => ({}));
    return c.json(await handleSettingsPost(body, ctx));
  });

  // No server-sent stream here. The MCP spec asks for 405 then; the plain 404
  // before v0.55 made Claude Code log a connection error on every connect.
  app.get("/mcp", (c) => c.json({ error: "Synthra answers MCP over POST only." }, 405));

  app.post("/mcp", async (c) => {
    if (!isForProject(c.req.query("project"), ctx.paths.projectRoot)) {
      return c.json(
        {
          error: `This is Synthra for another project (${ctx.paths.projectRoot}). Start Synthra in yours, then connect again.`,
        },
        404,
      );
    }
    const body = await c.req.json().catch(() => null);
    // `syn mcp` (the stdio bridge for Codex) says so, so its sessions get
    // their own connection record.
    const via = c.req.header(VIA_HEADER) === "stdio" ? "stdio" : "http";
    const answer = await handleMcpRequest(body, ctx, via);
    if (via === "http") noteConnection(ctx.paths.heartbeat, version);
    // A notification is accepted with no body (MCP Streamable HTTP).
    return answer ? c.json(answer) : c.body(null, 202);
  });

  app.onError((err, c) => {
    log.error("route error:", err.message);
    return c.json({ error: err.message }, 400);
  });

  // A request for a path Synthra doesn't have is often meant for another app
  // on this port number (v0.51: a backend's /api calls landed here). Say who
  // answered, so the cause is found in one look.
  app.notFound((c) =>
    c.json({ error: `${whoAnswered(port)} It has no ${c.req.path.slice(0, 120)}.` }, 404),
  );

  return app;
}

/** The Curator's first look after start, then how often it checks again. */
const CURATOR_FIRST_MS = 60_000;
/** When the one-time `verify` skill offer runs after start. */
const VERIFY_OFFER_MS = 45_000;
const CURATOR_EVERY_MS = 6 * 60 * 60 * 1000;

/** How many ports to try when another server wins the race for the one we
 *  picked. Each loss means someone else just bound it, so the next free port is
 *  a fresh draw; a handful covers several editor windows restoring at once. */
const BIND_ATTEMPTS = 5;

type NodeServer = ReturnType<typeof serve>;

/** Resolves once the server is really listening; false if the bind failed
 *  because the port was taken, and rethrows anything else. */
function awaitListening(server: NodeServer): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onListening = () => {
      server.off("error", onError);
      resolve(true);
    };
    const onError = (err: NodeJS.ErrnoException) => {
      server.off("listening", onListening);
      if (err.code === "EADDRINUSE") resolve(false);
      else reject(err);
    };
    server.once("listening", onListening);
    server.once("error", onError);
  });
}

/**
 * Bind the HTTP server, and don't return until the port is genuinely ours.
 *
 * reserveFreePort() holds the probe socket, but it has to release it for the
 * real listen, and in that gap another server can take the port. Two `syn`
 * starting at the same moment is ordinary — an editor restoring three windows
 * starts three. Previously nothing waited for the listen: the EADDRINUSE landed
 * later as an uncaught error, and mcp_port had ALREADY been written naming a
 * port that another project's server now owned — so every hook in this project
 * quietly talked to the wrong server. Now a lost race just means the next port.
 */
async function bindServer(
  ctx: ServerContext,
  version: string,
  explicitPort: number | undefined,
  preferredPort?: number,
  claimed?: ReadonlySet<number>,
): Promise<{ port: number; nodeServer: NodeServer }> {
  const attempts = explicitPort ? 1 : BIND_ATTEMPTS;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    let port: number;
    if (explicitPort) {
      port = explicitPort;
      // A pinned port gets the same check as a searched one: on Windows the
      // bind below would work beside another app on 0.0.0.0 (v0.51).
      if (await answers(port)) {
        throw new Error(
          `Synthra: port ${port} (SYN_MCP_PORT) is already in use by another program`,
        );
      }
    } else {
      // The first try asks for the last port; a lost race asks for any.
      const reservation: PortReservation = await reserveFreePort(
        undefined,
        undefined,
        attempt === 1 ? preferredPort : undefined,
        claimed,
      );
      port = reservation.port;
      await reservation.release();
    }
    // The app is per-port: the Host guard only accepts requests for the port it
    // was built for.
    const app = buildApp(ctx, port, version);
    const nodeServer = serve({ fetch: app.fetch, port, hostname: "127.0.0.1" });
    if (await awaitListening(nodeServer)) return { port, nodeServer };
    log.debug(`port ${port} was taken between probe and bind — trying another`);
    nodeServer.close();
  }
  throw new Error(
    explicitPort
      ? `Synthra: port ${explicitPort} is already in use`
      : `Synthra: lost the race for a free port ${BIND_ATTEMPTS} times in a row`,
  );
}

/** The ports the machine's other projects had last time. */
async function portsOfOthers(root: string): Promise<Set<number>> {
  const projects = await listProjects().catch(() => []);
  const ports = await Promise.all(
    projects
      .filter((p) => !sameRoot(p.path, root))
      .map(async (p) =>
        Number(await readFile(resolvePaths(p.path).lastPort, "utf8").catch(() => "")),
      ),
  );
  return new Set(ports.filter((p) => Number.isInteger(p) && p > 0));
}

export async function startServer(
  paths: SynthraPaths,
  options: StartOptions = {},
): Promise<ServerHandle> {
  // One owner per project (v0.26). If a server for THIS root is already
  // answering /health, defer to it instead of binding a rival that would
  // orphan it — the caller decides whether to reuse or refuse.
  if (!options.port) {
    const owner = await checkOwner(paths);
    if (owner.state === "live") {
      return {
        port: owner.record.port,
        url: `http://127.0.0.1:${owner.record.port}`,
        alreadyRunning: true,
        async stop() {},
      };
    }
    if (owner.state === "stale") {
      log.debug(`clearing a stale owner record (port ${owner.record.port} is dead)`);
    } else if (owner.state === "foreign") {
      log.warn(
        `port ${owner.record.port} is now served by a different project ` +
          `(${owner.servedRoot}) — taking a fresh port for this one.`,
      );
    }
  }

  const ctx = await loadContext(paths);
  const version = options.version ?? "unknown";
  const lastPort = Number(await readFile(paths.lastPort, "utf8").catch(() => ""));
  const { port, nodeServer } = await bindServer(
    ctx,
    version,
    options.port,
    Number.isInteger(lastPort) && lastPort > 0 ? lastPort : undefined,
    options.port ? undefined : await portsOfOthers(paths.projectRoot),
  );

  // Only now — with the port genuinely ours — tell the hooks where we are.
  await claimOwnership(paths, port, version);

  // Auto-reindex: a source edit re-runs the incremental scan + swaps the
  // in-memory graph so reads never go stale mid-session (debounced; opt out with
  // SYN_NO_AUTOREINDEX). The watcher already ignores .synthra-graph/, so a scan's
  // own writes can't loop back.
  const cfg = loadConfig();
  const reindexer: Reindexer | null = cfg.autoReindex
    ? createReindexer(ctx, paths, { debounceMs: cfg.reindexDebounceMs })
    : null;

  // Spin up the human-activity watchers. Both are best-effort — if chokidar
  // can't watch (e.g. unsupported FS) or .git is missing, they no-op silently.
  const fileWatcher: FileWatcher = createFileWatcher(paths.projectRoot, (e) => {
    void ctx.activity.add(e);
    reindexer?.schedule();
  });
  const gitWatcher: GitWatcher = createGitWatcher(paths.projectRoot, async (e) => {
    await ctx.activity.add(e);
    // Per-branch graph: rebuild on branch switch so the in-memory graph
    // matches whichever branch is currently checked out.
    if (e.kind === "branch-switch") {
      const to = (e.details as { to?: string } | undefined)?.to ?? "unknown";
      // Through the reindexer so a branch switch can't run a second scanner
      // alongside an in-flight edit-scan — both write the same graph files, and
      // whichever finishes last wins regardless of which saw the newer tree.
      // With auto-reindex off there's no competing scanner to coordinate with.
      if (reindexer) await reindexer.runNow(`branch ${to}`);
      else await rescanAndSwap(ctx, paths, `branch ${to}`);
    }
  });
  try {
    await fileWatcher.start();
  } catch (err) {
    log.warn(`file watcher failed to start: ${(err as Error).message}`);
  }
  try {
    await gitWatcher.start();
  } catch (err) {
    log.warn(`git watcher failed to start: ${(err as Error).message}`);
  }

  // The Curator: a weekly tidy of the skills Synthra wrote. Checked a little
  // after start (never on the startup path) and every few hours while the
  // server runs; runCurator itself skips until a week has passed. Timers are
  // unref'd so they never keep the process alive.
  const curate = () =>
    void runCurator(paths).catch((err) =>
      log.warn(`curator: ${err instanceof Error ? err.message : String(err)}`),
    );
  const curatorFirst = setTimeout(curate, CURATOR_FIRST_MS);
  // The `verify` skill: offered once per project, off the startup path.
  const verifyOffer = setTimeout(() => {
    void offerVerifySkill(paths).then((r) => {
      if (r === "offered") log.info("verify skill proposed: it waits in the Learning tab");
    });
  }, VERIFY_OFFER_MS);
  verifyOffer.unref();
  const curatorEvery = setInterval(curate, CURATOR_EVERY_MS);
  curatorFirst.unref();
  curatorEvery.unref();

  const url = `http://127.0.0.1:${port}`;

  return {
    port,
    url,
    async stop() {
      ctx.stopping = true;
      clearTimeout(curatorFirst);
      clearTimeout(verifyOffer);
      clearInterval(curatorEvery);
      reindexer?.stop();
      await fileWatcher.stop().catch(() => undefined);
      await gitWatcher.stop().catch(() => undefined);
      // Persist any pending usage signal before we go down.
      await ctx.learn?.flush().catch(() => undefined);
      await healSettled(ctx).catch(() => undefined);
      // Drop the port file + owner record so hooks can't keep POSTing at a
      // dead port (which they'd do silently). Only removes OUR record.
      await releaseOwnership(paths);
      await new Promise<void>((resolve, reject) => {
        nodeServer.close((err) => (err ? reject(err) : resolve()));
      });
    },
  };
}
