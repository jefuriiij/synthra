import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [
    {
      // Hook scripts are imported as text (tsup does this via its loader
      // config); mirror that here so any test can import modules that pull in
      // installer.ts / start-claude.ts without a parse failure.
      name: "raw-hook-scripts",
      enforce: "pre",
      transform(code, id) {
        if (id.endsWith(".ps1") || id.endsWith(".sh")) {
          return { code: `export default ${JSON.stringify(code)};`, map: null };
        }
      },
    },
  ],
  test: {
    // Cold Windows CI runners are slow at fs-heavy temp-project setup and at
    // spawn() probes for binaries that don't exist (doctor's jq/claude checks
    // trigger a full PATH+PATHEXT scan). Locally the suite finishes in ~2s;
    // the default 5s per-test limit only ever trips on shared runners.
    testTimeout: 20_000,
    // Never the real ~/.synthra/USER.md: a test that forgets to pass its own
    // path reads nothing and writes into a throwaway folder.
    // The same for ~/.synthra/settings.json, ~/.claude/skills and
    // ~/.synthra/skills.
    env: {
      SYN_USER_MEMORY: join(tmpdir(), `synthra-test-user-${process.pid}`, "USER.md"),
      SYN_SETTINGS: join(tmpdir(), `synthra-test-user-${process.pid}`, "settings.json"),
      SYN_GLOBAL_SKILLS: join(tmpdir(), `synthra-test-user-${process.pid}`, "claude-skills"),
      SYN_SKILL_STATE: join(tmpdir(), `synthra-test-user-${process.pid}`, "skill-state"),
    },
    setupFiles: ["./tests/setup-home.ts"],
    hookTimeout: 20_000,
    coverage: {
      provider: "v8",
      reporter: ["text", "html"],
      // Report every source file (not just those a test touches) so untested
      // areas — e.g. the walker/parser-dispatch gap — show up as 0%.
      include: ["src/**/*.ts"],
      exclude: ["src/**/*.d.ts", "src/dashboard/public/**"],
    },
  },
});
