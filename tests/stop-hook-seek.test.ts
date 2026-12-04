// v0.52 (Radar R-062). The Windows Stop hook read the whole transcript after
// every reply to skip to the new lines: 3.1 s and 1.6 GB of memory on a
// 674 MB transcript. It now keeps a mark, "<lines> <bytes> <reply id>" in
// <transcript>.stopbyte, and reads only what comes after it. .stopoffset keeps
// its plain line count, which `syn recount` writes and older Synthra reads.

import { describe, expect, it } from "vitest";
import { createServer, type Server } from "node:http";
import { appendFile, mkdir, mkdtemp, readFile, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import spawn from "cross-spawn";

const PS1 = [
  "-NoProfile",
  "-ExecutionPolicy",
  "Bypass",
  "-File",
  join(process.cwd(), "src", "hooks", "scripts", "stop.ps1"),
];

/** One reply as Claude Code writes it: a line per content block, each with
 *  the same id and the same usage. */
function reply(id: string, input: number, blocks = 2): string {
  const lines: string[] = [];
  for (let b = 0; b < blocks; b++) {
    lines.push(
      JSON.stringify({
        type: "assistant",
        timestamp: "2026-12-05T10:00:00.000Z",
        message: {
          id,
          model: "claude-fable-5-2",
          usage: { input_tokens: input, output_tokens: 1 },
          content: [{ type: "text", text: `block ${b}` }],
        },
      }),
    );
  }
  return lines.map((l) => `${l}\n`).join("");
}
const prompt = () => `${JSON.stringify({ type: "user", message: { content: "go" } })}\n`;

/** A project with a capture server, and a transcript to run the hook on. */
async function setup() {
  const proj = await mkdtemp(join(tmpdir(), "syn-stop-seek-"));
  await mkdir(join(proj, ".synthra-graph"), { recursive: true });
  const logs: { input_tokens: number }[] = [];
  const server: Server = createServer((req, res) => {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      if (req.url === "/log") logs.push(JSON.parse(raw));
      res.writeHead(200, { "content-type": "application/json; charset=UTF-8" });
      res.end("{}");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as { port: number }).port;
  await writeFile(join(proj, ".synthra-graph", "mcp_port"), String(port), "utf8");
  const transcript = join(proj, "sess.jsonl");
  const { CLAUDE_PROJECT_DIR: _x, ...env } = process.env;
  /** Run the hook once; the input tokens it logged (0 = nothing logged). */
  const run = async (): Promise<number> => {
    const before = logs.length;
    await new Promise<void>((resolve, reject) => {
      const p = spawn("powershell.exe", PS1, {
        cwd: proj,
        env,
        stdio: ["pipe", "ignore", "ignore"],
      });
      p.on("error", reject);
      p.on("exit", () => resolve());
      p.stdin?.end(JSON.stringify({ transcript_path: transcript }));
    });
    return logs.slice(before).reduce((n, l) => n + l.input_tokens, 0);
  };
  const read = (ext: string) => readFile(`${transcript}.${ext}`, "utf8").then((t) => t.trim());
  const close = () => new Promise<void>((r) => server.close(() => r()));
  return { transcript, run, read, close };
}

describe.runIf(process.platform === "win32")("stop.ps1 reads only what is new", () => {
  it("marks where it stopped, then reads only the lines after it", async () => {
    const t = await setup();
    try {
      await writeFile(t.transcript, prompt() + reply("msg_a", 10));
      expect(await t.run()).toBe(10);
      const size = (await stat(t.transcript)).size;
      expect(await t.read("stopoffset")).toBe("3");
      expect(await t.read("stopbyte")).toBe(`3 ${size} msg_a`);

      await appendFile(t.transcript, prompt() + reply("msg_b", 20, 3));
      expect(await t.run()).toBe(20);
      expect(await t.read("stopoffset")).toBe("7");
      expect(await t.read("stopbyte")).toBe(`7 ${(await stat(t.transcript)).size} msg_b`);
    } finally {
      await t.close();
    }
  }, 30_000);

  it("counts a reply that goes on past the mark once", async () => {
    const t = await setup();
    try {
      await writeFile(t.transcript, prompt() + reply("msg_a", 10, 1));
      expect(await t.run()).toBe(10);
      // More blocks of the same reply, then a new one.
      await appendFile(t.transcript, reply("msg_a", 10, 2) + reply("msg_b", 5));
      expect(await t.run()).toBe(5);
    } finally {
      await t.close();
    }
  }, 30_000);

  it("works from a plain line count, as `syn recount` or an older Synthra leaves", async () => {
    const t = await setup();
    try {
      await writeFile(t.transcript, prompt() + reply("msg_a", 10) + prompt() + reply("msg_b", 20));
      await writeFile(`${t.transcript}.stopoffset`, "3");
      expect(await t.run()).toBe(20);
      expect(await t.read("stopbyte")).toMatch(/^6 \d+ msg_b$/);
    } finally {
      await t.close();
    }
  }, 30_000);

  it("finds a reply split across a plain line count", async () => {
    const t = await setup();
    try {
      await writeFile(t.transcript, prompt() + reply("msg_a", 10, 3) + reply("msg_b", 5));
      // The old count ends inside msg_a.
      await writeFile(`${t.transcript}.stopoffset`, "2");
      expect(await t.run()).toBe(5);
    } finally {
      await t.close();
    }
  }, 30_000);

  it("ignores a mark that no longer fits the file", async () => {
    const t = await setup();
    try {
      await writeFile(t.transcript, prompt() + reply("msg_a", 10) + prompt() + reply("msg_b", 20));
      await writeFile(`${t.transcript}.stopoffset`, "3");
      // Past the end of the file.
      await writeFile(`${t.transcript}.stopbyte`, "3 999999 msg_a");
      expect(await t.run()).toBe(20);
      // Not at the end of a line (a trimmed file moved the lines).
      await appendFile(t.transcript, prompt() + reply("msg_c", 7));
      await writeFile(`${t.transcript}.stopbyte`, "6 5 msg_b");
      expect(await t.run()).toBe(7);
      // For another line count.
      await appendFile(t.transcript, prompt() + reply("msg_d", 3));
      await writeFile(`${t.transcript}.stopbyte`, "2 0");
      expect(await t.run()).toBe(3);
    } finally {
      await t.close();
    }
  }, 45_000);

  it("leaves a line still being written for the next Stop", async () => {
    const t = await setup();
    try {
      const whole = reply("msg_b", 20, 1);
      await writeFile(t.transcript, prompt() + reply("msg_a", 10) + whole.slice(0, 40));
      expect(await t.run()).toBe(10);
      expect(await t.read("stopoffset")).toBe("3");
      await appendFile(t.transcript, whole.slice(40));
      expect(await t.run()).toBe(20);
      expect(await t.read("stopoffset")).toBe("4");
    } finally {
      await t.close();
    }
  }, 30_000);

  it("keeps accents whole across the mark", async () => {
    const t = await setup();
    try {
      const line = (text: string) =>
        `${JSON.stringify({ type: "assistant", message: { id: "msg_x", usage: { input_tokens: 4, output_tokens: 1 }, content: [{ type: "tool_use", name: "Task", input: { description: text } }] } })}\n`;
      await writeFile(t.transcript, prompt() + line("Café → one"));
      expect(await t.run()).toBe(4);
      await appendFile(t.transcript, line("Café → two").replace("msg_x", "msg_y"));
      expect(await t.run()).toBe(4);
    } finally {
      await t.close();
    }
  }, 30_000);
});
