// Tests move the home folder with HOME / USERPROFILE. In a worker thread
// (`--pool=vmThreads`, needed on some Node versions) process.env is a copy, and
// os.homedir() goes on with the real one: tests then read the developer's real
// ~/.synthra/projects.json, and wrote their temp projects into it.

import { vi } from "vitest";

vi.mock("node:os", async (original) => {
  const os = await original<typeof import("node:os")>();
  const homedir = () =>
    (process.platform === "win32" ? process.env.USERPROFILE : process.env.HOME) || os.homedir();
  return { ...os, homedir, default: { ...os, homedir } };
});
