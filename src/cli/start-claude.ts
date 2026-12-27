// Subroutines for plugging Synthra into Claude Code:
// (.mcp.json, where Claude Code finds the tools: shared/mcp-registration.ts)
//   - spawnClaude     → spawn the terminal CLI (used only by `--launch-cli`)
//   - startClaude     → legacy composite (install hooks + register + spawn + unregister)
//     kept for any external callers; cli/index.ts now composes the pieces
//     itself so the default flow can skip the CLI spawn.

import spawn from "cross-spawn";

import { installHooks } from "../hooks/installer.js";
import { loadConfig } from "../shared/config.js";
import { log } from "../shared/logger.js";
import { registerMcp, unregisterMcp } from "../shared/mcp-registration.js";
import type { SynthraPaths } from "../shared/paths.js";
import { settingValues } from "../shared/settings.js";

// We use `cross-spawn` instead of `node:child_process` so Windows .cmd
// shims (e.g. claude.cmd) resolve correctly without setting shell:true.
// shell:true triggers Node's DEP0190 deprecation because args get
// concatenated into a single command line with no escaping. cross-spawn
// handles shim resolution + proper arg escaping internally, so we avoid
// the deprecation and the underlying security concern in one move.
function runClaude(
  bin: string,
  args: string[],
  cwd: string,
  stdio: "inherit" | "pipe" = "pipe",
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const proc = spawn(bin, args, {
      cwd,
      stdio: stdio === "inherit" ? "inherit" : ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    proc.stdout?.on("data", (c) => (stdout += String(c)));
    proc.stderr?.on("data", (c) => (stderr += String(c)));
    proc.on("error", () => resolve({ code: -1, stdout, stderr: stderr || "claude not on PATH" }));
    proc.on("exit", (code) => resolve({ code: code ?? 0, stdout, stderr }));
  });
}

export interface SpawnClaudeOptions {
  cwd: string;
  resumeSessionId?: string;
  initialPrompt?: string;
}

export async function spawnClaude(bin: string, opts: SpawnClaudeOptions): Promise<number> {
  const args: string[] = [];
  if (opts.resumeSessionId) args.push("--resume", opts.resumeSessionId);
  if (opts.initialPrompt) args.push(opts.initialPrompt);
  log.info(`launching ${bin} ${args.join(" ")}`);
  const result = await runClaude(bin, args, opts.cwd, "inherit");
  return result.code;
}

// Legacy composite — install hooks + register MCP + spawn claude + cleanup.
// cli/index.ts no longer relies on this; it composes the pieces above so the
// new default `syn .` flow can skip the CLI spawn. Kept for compatibility.
export interface StartClaudeOptions {
  paths: SynthraPaths;
  mcpPort: number;
  resumeSessionId?: string;
  initialPrompt?: string;
}

export async function startClaude(opts: StartClaudeOptions): Promise<number> {
  const bin = loadConfig().claudeBin;
  await installHooks(opts.paths);
  await registerMcp(opts.paths.projectRoot, opts.mcpPort, settingValues().mapToolsLoaded);
  const code = await spawnClaude(bin, {
    cwd: opts.paths.projectRoot,
    resumeSessionId: opts.resumeSessionId,
    initialPrompt: opts.initialPrompt,
  });
  await unregisterMcp(opts.paths.projectRoot, opts.mcpPort);
  return code;
}
