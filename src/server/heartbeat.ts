// When each hook last reached this project's server, in
// .synthra-graph/heartbeat.json. The dashboard's health table reads it.
//
// Every serious Synthra failure so far was silent: a hook that stops talking
// to the server (hooks registered twice, a dead port file, a shell folder
// that moved) leaves no error anywhere. A timestamp per hook turns "nothing
// happened" into something a page can see: the session started an hour ago,
// but no reply has been logged for 18 days.
//
// Written at most every WRITE_EVERY_MS per server, plus the first time each
// hook is seen: the gate fires on every Grep, Glob, Bash and Skill call, and a
// timestamp a few seconds old is as good as an exact one.

import { mkdir } from "node:fs/promises";
import { dirname } from "node:path";

import { readJsonFile, writeJsonAtomic } from "../shared/json-store.js";

/** start = SessionStart and PreCompact, tools = PreToolUse, reply = Stop,
 *  prompt = UserPromptSubmit. */
export type HookName = "start" | "tools" | "reply" | "prompt";

export interface Heartbeat {
  /** The Synthra version of the server that last wrote the file. */
  version: string;
  /** ISO time each hook last reached the server. */
  hooks: Partial<Record<HookName, string>>;
  /** When the last new Claude chat started here (v0.55). */
  session?: string;
  /** When Claude Code last used the MCP server (v0.55). Kept across restarts:
   *  an open chat goes on without a new handshake, so a server that has just
   *  started can't tell from its own memory. */
  connected?: string;
}

export const WRITE_EVERY_MS = 30_000;

interface Live {
  beat: Heartbeat;
  writtenAt: number;
  writing?: Promise<void>;
  /** Something that must be on disk came in while a write was under way. */
  again?: boolean;
}

/** By heartbeat path: one entry per server (one project). */
const live = new Map<string, Live>();

/**
 * Note that a hook reached the server. Never throws and never slows the hook
 * down: the write runs in the background, and a failed one is just retried by
 * the next beat.
 */
export function noteHook(file: string, hook: HookName, version: string, now = Date.now()): void {
  note(file, version, now, (beat, at) => {
    const first = beat.hooks[hook] === undefined;
    beat.hooks[hook] = at;
    return first;
  });
}

/** Note that a new Claude chat started. */
export function noteSession(file: string, version: string, now = Date.now()): void {
  note(file, version, now, (beat, at) => {
    beat.session = at;
    return true;
  });
}

/** Note that Claude Code reached the MCP server. */
export function noteConnection(file: string, version: string, now = Date.now()): void {
  note(file, version, now, (beat, at) => {
    const first = beat.connected === undefined || beat.connected < (beat.session ?? "");
    beat.connected = at;
    return first;
  });
}

/** `change` edits the beat and says whether it must be on disk now, not
 *  just with the next write. */
function note(
  file: string,
  version: string,
  now: number,
  change: (beat: Heartbeat, at: string) => boolean,
): void {
  let s = live.get(file);
  if (!s) {
    s = { beat: { version, hooks: {} }, writtenAt: 0 };
    live.set(file, s);
  }
  s.beat.version = version;
  const must = change(s.beat, new Date(now).toISOString());
  if (s.writing) {
    s.again ||= must;
    return;
  }
  if (!must && now - s.writtenAt < WRITE_EVERY_MS) return;
  s.writtenAt = now;
  s.writing = write(file, s);
}

async function write(file: string, state: Live): Promise<void> {
  try {
    do {
      state.again = false;
      // Merge over what is on disk: hooks this process hasn't seen yet (a
      // restart, a second editor window) keep their last time.
      const prev = await readHeartbeat(file);
      await mkdir(dirname(file), { recursive: true });
      await writeJsonAtomic(file, {
        ...prev,
        ...state.beat,
        hooks: { ...prev?.hooks, ...state.beat.hooks },
      });
    } while (state.again);
  } catch {
    // best effort: the next beat writes again
  } finally {
    state.writing = undefined;
  }
}

/** Wait for a background write. Tests, and a server shutting down. */
export async function flushHeartbeat(file: string): Promise<void> {
  await live.get(file)?.writing;
}

export async function readHeartbeat(file: string): Promise<Heartbeat | null> {
  const r = await readJsonFile<Heartbeat>(file);
  if (r.status !== "ok" || !r.data || typeof r.data !== "object") return null;
  const hooks = r.data.hooks && typeof r.data.hooks === "object" ? r.data.hooks : {};
  const { session, connected } = r.data;
  return {
    version: typeof r.data.version === "string" ? r.data.version : "",
    hooks,
    ...(typeof session === "string" ? { session } : {}),
    ...(typeof connected === "string" ? { connected } : {}),
  };
}
