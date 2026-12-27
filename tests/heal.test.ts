// POST /heal (v0.55): Synthra fixes its own setup in place. Before, the only
// fix was a restart, and that cut every open Claude chat off from the tools.

import { describe, expect, it } from "vitest";
import { mkdir, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { DoctorCheck } from "../src/cli/doctor-command.js";
import { hooksState } from "../src/hooks/installer.js";
import { flushHeartbeat, readHeartbeat } from "../src/server/heartbeat.js";
import { startServer } from "../src/server/http.js";
import { reserveFreePort } from "../src/server/port.js";
import { mcpUrl, readRegisteredPort, registerMcp } from "../src/shared/mcp-registration.js";
import { resolvePaths } from "../src/shared/paths.js";

interface Healed {
  status: string;
  checks: DoctorCheck[];
  healed: string[];
}

async function started() {
  const dir = await mkdtemp(join(tmpdir(), "syn-heal-"));
  await writeFile(join(dir, "a.ts"), "export function hello() { return 1; }\n");
  const paths = resolvePaths(dir);
  const handle = await startServer(paths, { version: "test" });
  const heal = async () => {
    const r = await fetch(`http://127.0.0.1:${handle.port}/heal`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    return (await r.json()) as Healed;
  };
  return { dir, paths, handle, heal };
}

const wrong = (r: Healed) =>
  r.checks.filter((c) => c.status !== "ok" && c.fix === "restart").map((c) => c.label);

const ping = (url: string) =>
  fetch(url, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });

describe("POST /heal", () => {
  it("sets a bare project up, then finds nothing left to do", async () => {
    const { dir, paths, handle, heal } = await started();
    try {
      const first = await heal();
      expect(wrong(first)).toEqual([]);
      expect(first.healed).toContain("Hooks");
      expect(await hooksState(paths)).toBe("current");
      expect(await readRegisteredPort(dir)).toBe(handle.port);

      const mcp = (await stat(join(dir, ".mcp.json"))).mtimeMs;
      expect((await heal()).healed).toEqual([]);
      expect((await stat(join(dir, ".mcp.json"))).mtimeMs).toBe(mcp);
    } finally {
      await handle.stop();
    }
  });

  it("fixes each broken part while the server stays up", async () => {
    const { dir, paths, handle, heal } = await started();
    try {
      await heal();
      const pid = (await (await fetch(`http://127.0.0.1:${handle.port}/health`)).json()) as {
        pid: number;
      };

      await rm(paths.claudeHooksDir, { recursive: true });
      await rm(paths.mcpPort);
      await rm(join(dir, ".mcp.json"));
      await rm(paths.infoGraph, { force: true });

      const r = await heal();
      expect(wrong(r)).toEqual([]);
      expect(r.healed.length).toBeGreaterThan(0);
      expect(await hooksState(paths)).toBe("current");
      expect((await readFile(paths.mcpPort, "utf8")).trim()).toBe(String(handle.port));
      expect(await readRegisteredPort(dir)).toBe(handle.port);
      await stat(paths.infoGraph);
      const after = (await (await fetch(`http://127.0.0.1:${handle.port}/health`)).json()) as {
        pid: number;
      };
      expect(after.pid).toBe(pid.pid);
    } finally {
      await handle.stop();
    }
  });

  it("leaves the files to another live server of the same project", async () => {
    const { dir, paths, handle, heal } = await started();
    const rival = createServer((_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true, project_root: dir, pid: 1, port: 0 }));
    });
    await new Promise<void>((r) => rival.listen(0, "127.0.0.1", r));
    const port = (rival.address() as { port: number }).port;
    try {
      await writeFile(paths.mcpPort, String(port));
      await registerMcp(dir, port, false);
      await heal();
      expect((await readFile(paths.mcpPort, "utf8")).trim()).toBe(String(port));
      expect(await readRegisteredPort(dir)).toBe(port);
    } finally {
      await handle.stop();
      rival.close();
    }
  });

  it("leaves a settings file that doesn't parse where it is", async () => {
    const { paths, handle, heal } = await started();
    try {
      await mkdir(paths.claudeDir, { recursive: true });
      await writeFile(paths.claudeSettings, '{ "permissions": ');
      await heal();
      expect(await readFile(paths.claudeSettings, "utf8")).toBe('{ "permissions": ');
    } finally {
      await handle.stop();
    }
  });

  it("leaves no port file behind when the server stops during a repair", async () => {
    const { paths, handle, heal } = await started();
    await rm(paths.mcpPort);
    const asked = heal().catch(() => undefined);
    await new Promise((r) => setTimeout(r, 5));
    await handle.stop();
    await asked;
    await expect(stat(paths.mcpPort)).rejects.toThrow();
  });

  it("runs once for two windows that ask together", async () => {
    const { handle, heal } = await started();
    try {
      const both = await Promise.all([heal(), heal()]);
      for (const r of both) expect(wrong(r)).toEqual([]);
    } finally {
      await handle.stop();
    }
  });
});

describe("/mcp and /prime", () => {
  it("answers its own project only, and says 405 to a GET", async () => {
    const { dir, paths, handle } = await started();
    try {
      expect((await ping(mcpUrl(handle.port, dir))).status).toBe(200);
      expect((await ping(`http://127.0.0.1:${handle.port}/mcp`)).status).toBe(200);
      const other = await ping(mcpUrl(handle.port, join(dir, "other")));
      expect(other.status).toBe(404);
      expect((await fetch(mcpUrl(handle.port, dir))).status).toBe(405);
      await flushHeartbeat(paths.heartbeat);
      expect((await readHeartbeat(paths.heartbeat))?.connected).toBeDefined();
    } finally {
      await handle.stop();
    }
  });

  it("does not count another project's chat as a connection", async () => {
    const { dir, paths, handle } = await started();
    try {
      await ping(mcpUrl(handle.port, join(dir, "other")));
      await flushHeartbeat(paths.heartbeat);
      expect((await readHeartbeat(paths.heartbeat))?.connected).toBeUndefined();
    } finally {
      await handle.stop();
    }
  });

  it("notes a new chat, not a resumed one", async () => {
    const { paths, handle } = await started();
    const prime = (q: string) => fetch(`http://127.0.0.1:${handle.port}/prime${q}`);
    try {
      await prime("?source=resume");
      await prime("");
      await flushHeartbeat(paths.heartbeat);
      expect((await readHeartbeat(paths.heartbeat))?.session).toBeUndefined();
      await prime("?source=startup");
      await flushHeartbeat(paths.heartbeat);
      expect((await readHeartbeat(paths.heartbeat))?.session).toBeDefined();
    } finally {
      await handle.stop();
    }
  });
});

describe("reserveFreePort", () => {
  it("takes another project's port only when no other is left", async () => {
    // A range of its own: the default one is busy with the other test files.
    const [a, b] = [47180, 47181];
    const first = await reserveFreePort(a, b, undefined, new Set([a]));
    const second = await reserveFreePort(a, b, undefined, new Set([a]));
    try {
      expect(first.port).toBe(b);
      expect(second.port).toBe(a);
    } finally {
      await first.release();
      await second.release();
    }
  });
});
