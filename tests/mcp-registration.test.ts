// Synthra's entry in .mcp.json (v0.55). It is written directly, it survives a
// stop of the editor, and it says which project it is for.

import { describe, expect, it } from "vitest";
import { lstat, mkdir, mkdtemp, readFile, stat, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  isForProject,
  mcpUrl,
  projectKey,
  readRegisteredPort,
  registerMcp,
  unregisterMcp,
} from "../src/shared/mcp-registration.js";

const project = () => mkdtemp(join(tmpdir(), "syn-reg-"));
const file = (dir: string) => join(dir, ".mcp.json");
const read = async (dir: string) => JSON.parse(await readFile(file(dir), "utf8"));

describe("registerMcp", () => {
  it("creates the file, and writes nothing when the entry is right", async () => {
    const dir = await project();
    expect(await registerMcp(dir, 47085, true)).toBe(true);
    expect(await read(dir)).toEqual({
      mcpServers: { synthra: { type: "http", url: mcpUrl(47085, dir), alwaysLoad: true } },
    });
    expect(await readRegisteredPort(dir)).toBe(47085);

    const before = (await stat(file(dir))).mtimeMs;
    await registerMcp(dir, 47085, true);
    expect((await stat(file(dir))).mtimeMs).toBe(before);

    await registerMcp(dir, 47086, false);
    expect((await read(dir)).mcpServers.synthra).toEqual({
      type: "http",
      url: mcpUrl(47086, dir),
    });
  });

  it("keeps the other servers and keys, and takes out only its own entry", async () => {
    const dir = await project();
    const mine = { note: "x", mcpServers: { db: { command: "db", env: { A: "1" } } } };
    await writeFile(file(dir), `\uFEFF${JSON.stringify(mine)}`);
    await registerMcp(dir, 47085, false);
    const both = await read(dir);
    expect(both.note).toBe("x");
    expect(both.mcpServers.db).toEqual(mine.mcpServers.db);

    // Right entry, but a byte order mark that plain JSON readers trip on.
    await writeFile(file(dir), `\uFEFF${JSON.stringify(both)}`);
    await registerMcp(dir, 47085, false);
    expect(await read(dir)).toEqual(both);

    await unregisterMcp(dir, 47099); // not our port
    expect(await readRegisteredPort(dir)).toBe(47085);
    await unregisterMcp(dir, 47085);
    expect(await read(dir)).toEqual(mine);
  });

  it("never touches a file it can't read", async () => {
    for (const text of [
      '{ "mcpServers": { "db": ',
      "[]",
      '{"mcpServers":[]}',
      '{"mcpServers":"x"}',
    ]) {
      const dir = await project();
      await writeFile(file(dir), text);
      expect(await registerMcp(dir, 47085, false)).toBe(false);
      await unregisterMcp(dir);
      expect(await readFile(file(dir), "utf8")).toBe(text);
    }
  });

  it("writes through a link, so a shared file stays shared", async (ctx) => {
    const dir = await project();
    const shared = join(dir, "shared.json");
    await writeFile(shared, "{}");
    try {
      await symlink(shared, file(dir), "file");
    } catch {
      ctx.skip(); // Windows without the right to make links
    }
    await registerMcp(dir, 47085, false);
    expect((await lstat(file(dir))).isSymbolicLink()).toBe(true);
    expect(JSON.parse(await readFile(shared, "utf8")).mcpServers.synthra).toBeDefined();
  });

  it("does not follow a link out of the project", async (ctx) => {
    const dir = await project();
    const outside = join(await project(), "private.json");
    await writeFile(outside, '{"mine":1}');
    try {
      await symlink(outside, file(dir), "file");
    } catch {
      ctx.skip();
    }
    expect(await registerMcp(dir, 47085, false)).toBe(false);
    await unregisterMcp(dir);
    expect(await readFile(outside, "utf8")).toBe('{"mine":1}');
    expect((await lstat(file(dir))).isSymbolicLink()).toBe(true);
  });

  it.skipIf(process.platform === "win32")("keeps a private file private", async () => {
    const dir = await project();
    await writeFile(file(dir), "{}", { mode: 0o600 });
    await registerMcp(dir, 47085, false);
    expect((await stat(file(dir))).mode & 0o777).toBe(0o600);
  });

  it("reports a file it can't read instead of replacing it", async () => {
    const dir = await project();
    await mkdir(file(dir)); // there, but not readable as a file
    expect(await registerMcp(dir, 47085, false)).toBe(false);
    expect((await stat(file(dir))).isDirectory()).toBe(true);
  });

  it("does not create a file just to take an entry out", async () => {
    const dir = await project();
    await unregisterMcp(dir);
    await expect(stat(file(dir))).rejects.toThrow();
  });
});

describe("the project in the URL", () => {
  it("is the same for each spelling of one folder", () => {
    expect(projectKey("C:\\work\\app")).toBe(projectKey("C:/work/app/"));
    expect(projectKey("C:/work/app")).not.toBe(projectKey("C:/work/other"));
  });

  it("lets its own project and an old entry in, and no other", () => {
    expect(isForProject(projectKey("C:/a"), "C:/a")).toBe(true);
    expect(isForProject(undefined, "C:/a")).toBe(true);
    expect(isForProject(projectKey("C:/b"), "C:/a")).toBe(false);
    expect(isForProject("", "C:/a")).toBe(false);
  });
});
