// What a restart of Synthra repairs, done in place (v0.55): the port file, the
// `.mcp.json` entry, the CLAUDE.md and AGENTS.md blocks, the hooks, a missing
// map. A restart did the same and took the server away from every open Claude
// chat while it ran. Each step writes only what is wrong, so running it on a
// healthy project changes nothing.

import { stat } from "node:fs/promises";

import { bootstrap } from "../cli/bootstrap.js";
import { installHooks } from "../hooks/installer.js";
import { log } from "../shared/logger.js";
import { readJsonFile } from "../shared/json-store.js";
import { registerMcp } from "../shared/mcp-registration.js";
import { sameRoot } from "../shared/paths.js";
import { settingValues } from "../shared/settings.js";
import type { ServerContext } from "./context.js";
import { claimOwnership, probeHealth, readPortFile } from "./owner.js";
import { rescanAndSwap } from "./reindex.js";

/** One at a time: two editor windows can ask at the same moment. */
const running = new WeakMap<ServerContext, Promise<void>>();

export function healProject(ctx: ServerContext, port: number, version: string): Promise<void> {
  const now = running.get(ctx);
  if (now) return now;
  const job = heal(ctx, port, version).finally(() => running.delete(ctx));
  running.set(ctx, job);
  return job;
}

/** Wait for a repair under way, but not long: writing the hooks can take
 *  minutes on some PCs, and it stops by itself at the next step. */
export async function healSettled(ctx: ServerContext): Promise<void> {
  const job = running.get(ctx);
  if (!job) return;
  await Promise.race([job, new Promise((r) => setTimeout(r, 2000).unref())]);
}

async function heal(ctx: ServerContext, port: number, version: string): Promise<void> {
  const { paths } = ctx;
  const step = async (name: string, run: () => Promise<unknown>) => {
    if (ctx.stopping) return;
    try {
      await run();
    } catch (err) {
      // The next steps still count, and the doctor reports what is left.
      log.warn(`could not fix ${name}: ${(err as Error).message}`);
    }
  };

  // Another live server for this same project owns the files now. Two servers
  // that each write their own port would take them from each other on every
  // check. This one stands back; a restart joins the other server.
  const named = await readPortFile(paths);
  const other = named === null || named === port ? null : await probeHealth(named);
  if (other && sameRoot(other.project_root, paths.projectRoot)) return;

  await step("the port file", async () => {
    if (named !== port) await claimOwnership(paths, port, version);
  });
  await step(".mcp.json", () =>
    registerMcp(paths.projectRoot, port, settingValues().mapToolsLoaded),
  );
  await step("the project files", () => bootstrap(paths));
  await step("the hooks", async () => {
    // A settings file that doesn't parse is probably being edited right now.
    // installHooks would move it aside; the doctor reports it instead.
    if ((await readJsonFile(paths.claudeSettings)).status === "corrupt") return;
    await installHooks(paths);
  });
  await step("the map", async () => {
    const there = await stat(paths.infoGraph).then(
      () => true,
      () => false,
    );
    if (!there) await rescanAndSwap(ctx, paths, "map was missing");
  });
}
