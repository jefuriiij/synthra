// Synthra's entry in a project's .mcp.json, the file Claude Code reads its
// project MCP servers from.
//
// Written directly since v0.55, not through `claude mcp add`: two runs of the
// `claude` command took seconds, at the moment a Claude chat in the same window
// was starting too. A chat that started first found no Synthra in the file and
// never tried to connect, for as long as it stayed open.
//
// For the same reason the entry stays when the editor stops Synthra. Claude
// Code tries a server it can't reach again by itself (three times at start,
// then in the background), but only a server the file names. An entry that
// outlives its server can name a port another project's Synthra has by now, so
// the URL also says which project it is for, and a server that isn't that one
// refuses (`isForProject`).

import { createHash } from "node:crypto";
import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, join, relative } from "node:path";

import { updateTextFile, writeTarget } from "./json-store.js";
import { log } from "./logger.js";
import { normalizeRoot } from "./paths.js";

const MCP_NAME = "synthra";

interface McpJson {
  mcpServers?: Record<string, unknown>;
  [k: string]: unknown;
}

const mcpFile = (root: string) => join(root, ".mcp.json");

/** The file to write: .mcp.json, or what it links to inside this project. null
 *  when it links outside. A cloned repo can ship such a link, and following it
 *  would write our entry into another file of the user's. */
export async function mcpWriteTarget(root: string): Promise<string | null> {
  const file = mcpFile(root);
  const target = await writeTarget(file);
  if (target === file) return file;
  const inside = relative(await realpath(root), target);
  return inside.startsWith("..") || isAbsolute(inside) ? null : target;
}

/** A short, stable id for a project folder. Not a secret. */
export function projectKey(root: string): string {
  return createHash("sha256").update(normalizeRoot(root)).digest("hex").slice(0, 12);
}

export function mcpUrl(port: number, root: string): string {
  return `http://127.0.0.1:${port}/mcp?project=${projectKey(root)}`;
}

/** Whether a request to /mcp is meant for this project. One with no project
 *  in it (`syn mcp`, an entry from before v0.55) is let through. */
export function isForProject(asked: string | undefined, root: string): boolean {
  return asked === undefined || asked === projectKey(root);
}

/** The parsed file, {} when there is none, or null when it can't be read as
 *  an object: then it is the user's to fix, and nothing here writes to it. */
function parse(text: string | null): McpJson | null {
  if (text === null || !text.trim()) return {};
  try {
    const v = JSON.parse(text.replace(/^\uFEFF/, "")) as unknown;
    if (!v || typeof v !== "object" || Array.isArray(v)) return null;
    const servers = (v as McpJson).mcpServers;
    const bad = servers !== undefined && (!servers || typeof servers !== "object");
    return bad || Array.isArray(servers) ? null : (v as McpJson);
  } catch {
    return null;
  }
}

const render = (v: McpJson) => `${JSON.stringify(v, null, 2)}\n`;

/** Name Synthra in .mcp.json at this port. Writes nothing when it already
 *  does, and leaves every other server alone. False: the file can't be used. */
export async function registerMcp(
  root: string,
  port: number,
  alwaysLoad: boolean,
): Promise<boolean> {
  const entry = { type: "http", url: mcpUrl(port, root), ...(alwaysLoad ? { alwaysLoad } : {}) };
  let readable = true;
  try {
    const target = await mcpWriteTarget(root);
    if (target === null) {
      log.warn(
        ".mcp.json links to a file outside this project, so Synthra left it alone. Claude can't see Synthra's tools until it is a file of its own.",
      );
      return false;
    }
    await updateTextFile(target, (text) => {
      const mcp = parse(text);
      readable = mcp !== null;
      if (!mcp) return null;
      // A byte order mark (PowerShell writes one) breaks plain JSON readers, so
      // a file that has one is written again without it.
      const same = JSON.stringify(mcp.mcpServers?.[MCP_NAME]) === JSON.stringify(entry);
      if (same && !text?.startsWith("\uFEFF")) return null;
      return render({ ...mcp, mcpServers: { ...mcp.mcpServers, [MCP_NAME]: entry } });
    });
  } catch (err) {
    log.warn(`.mcp.json could not be written: ${(err as Error).message}`);
    return false;
  }
  if (!readable) {
    log.warn(
      ".mcp.json is not valid JSON, so Synthra left it alone. Claude can't see Synthra's tools until it is fixed.",
    );
  }
  return readable;
}

/**
 * Take the entry out, but only when it still names our port (any port when
 * `ownPort` is left out). Before v0.26 a stopping server did this without
 * looking, and took away the entry of another one that was still running.
 */
export async function unregisterMcp(root: string, ownPort?: number): Promise<void> {
  if (ownPort !== undefined && (await readRegisteredPort(root)) !== ownPort) return;
  const target = await mcpWriteTarget(root);
  if (target === null) return;
  await updateTextFile(target, (text) => {
    const mcp = text === null ? null : parse(text);
    if (!mcp?.mcpServers || !(MCP_NAME in mcp.mcpServers)) return null;
    const { [MCP_NAME]: _ours, ...others } = mcp.mcpServers;
    return render({ ...mcp, mcpServers: others });
  });
}

/** The port in .mcp.json's synthra entry. */
export async function readRegisteredPort(root: string): Promise<number | null> {
  const mcp = parse(await readFile(mcpFile(root), "utf8").catch(() => null));
  const url = (mcp?.mcpServers?.[MCP_NAME] as { url?: unknown } | undefined)?.url;
  const m = typeof url === "string" ? /:(\d+)(?:\/|$)/.exec(url) : null;
  return m?.[1] ? Number(m[1]) : null;
}
