// What a restored backup lists that this machine doesn't have yet (v0.53):
// skills installed with `npx skills`, and Claude Code plugins. A backup holds
// only where each came from, never their files, so the newest version comes
// from that source.
//
// Restore keeps the list in ~/.synthra/skills/restore-wanted.json. Each read
// checks it again against this machine, so the Capabilities tab counts only
// what is still missing, and an item drops off once it is installed. "Install
// with Claude" starts Claude Code with one fixed sentence; the `skill_updates`
// tool (action missing) gives Claude the list and the steps. Claude shows one
// plan and waits for the user's OK before it runs anything.

import { rm } from "node:fs/promises";
import { dirname, join } from "node:path";

import { readSkillLock } from "../dashboard/arsenal.js";
import { readJsonFile, writeJsonAtomic } from "../shared/json-store.js";
import type { SynthraPaths } from "../shared/paths.js";
import { SKILL_NAME_RE } from "./skill-updates.js";
import { listSkills, skillLockPath } from "./skills.js";

export interface WantedSkill {
  name: string;
  /** "owner/repo" or an https URL: where `npx skills` installed it from. */
  source: string;
}

export interface WantedPlugin {
  /** "plugin@marketplace". */
  id: string;
  /** The marketplace's source: "owner/repo" on GitHub, or an https URL. */
  source: string;
  /** Turned on in Claude Code on the old machine. */
  enabled: boolean;
}

export interface Wanted {
  /** The day the backup was made. */
  from: string;
  skills: WantedSkill[];
  plugins: WantedPlugin[];
}

// These values come from a backup file, which can come from anywhere, and they
// end up in text Claude follows and in commands it runs. Only plain names
// pass. A GitHub source starts with a letter or digit, so it is never "../x",
// which the installers would read as a folder on this machine.
export const REPO_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,99}\/[A-Za-z0-9][A-Za-z0-9_.-]{0,99}$/;
const HTTPS_RE = /^https:\/\/[A-Za-z0-9][A-Za-z0-9.-]*(?:\/[A-Za-z0-9._-]+)*\/?$/;
export const PLUGIN_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}@[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

/** A source Synthra repeats to Claude: "owner/repo", or a plain https URL. */
export function plainSource(s: unknown): s is string {
  return typeof s === "string" && s.length <= 300 && (REPO_RE.test(s) || HTTPS_RE.test(s));
}

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

const wantedPath = (state: string) => join(state, "restore-wanted.json");

/** Only entries in the shape Synthra writes. */
function clean(raw: unknown): Wanted | null {
  const x = raw as Partial<Wanted> | null;
  if (!x || typeof x !== "object") return null;
  const skills = (Array.isArray(x.skills) ? x.skills : []).filter(
    (s): s is WantedSkill =>
      !!s && typeof s.name === "string" && SKILL_NAME_RE.test(s.name) && plainSource(s.source),
  );
  const plugins = (Array.isArray(x.plugins) ? x.plugins : []).filter(
    (p): p is WantedPlugin =>
      !!p && typeof p.id === "string" && PLUGIN_ID_RE.test(p.id) && plainSource(p.source),
  );
  return {
    from: typeof x.from === "string" && DAY_RE.test(x.from) ? x.from : "",
    skills: skills.map((s) => ({ name: s.name, source: s.source })),
    plugins: oneSourcePerMarket(
      plugins.map((p) => ({ id: p.id, source: p.source, enabled: p.enabled !== false })),
    ),
  };
}

/** A marketplace has one source. A crafted file could give one name two, and
 *  the plan would show only one of them: the first one wins, the rest go. */
export function oneSourcePerMarket(plugins: WantedPlugin[]): WantedPlugin[] {
  const markets = new Map<string, string>();
  return plugins.filter((p) => {
    const market = p.id.slice(p.id.indexOf("@") + 1);
    const known = markets.get(market);
    if (known === undefined) markets.set(market, p.source);
    return known === undefined || known === p.source;
  });
}

export async function readWanted(state: string): Promise<Wanted | null> {
  const r = await readJsonFile<unknown>(wantedPath(state));
  return r.status === "ok" ? clean(r.data) : null;
}

/** Add a restore's missing items to the list; one already on it is kept once. */
export async function addWanted(state: string, add: Wanted): Promise<void> {
  if (!add.skills.length && !add.plugins.length) return;
  const have = (await readWanted(state)) ?? { from: "", skills: [], plugins: [] };
  const skills = new Map(have.skills.map((s) => [s.name, s]));
  for (const s of add.skills) skills.set(s.name, s);
  const plugins = new Map(have.plugins.map((p) => [p.id, p]));
  for (const p of add.plugins) plugins.set(p.id, p);
  await writeJsonAtomic(wantedPath(state), {
    from: add.from || have.from,
    skills: [...skills.values()],
    plugins: oneSourcePerMarket([...plugins.values()]),
  });
}

/** "Dismiss": the user doesn't want the rest. The backup file still has it. */
export async function forgetWanted(state: string): Promise<void> {
  await rm(wantedPath(state), { force: true });
}

// ─── what this machine has ──────────────────────────────────────────────────

type Json = Record<string, unknown>;

async function readObject(path: string): Promise<Json | null> {
  const r = await readJsonFile<unknown>(path);
  return r.status === "ok" && r.data && typeof r.data === "object" ? (r.data as Json) : null;
}

/** ~/.claude, from where Synthra keeps the user's skills (tests move it). */
const claudeHome = (paths: SynthraPaths) => dirname(paths.globalSkillsDir);

/** The plugins installed for the user (not only for one project), by id. */
export async function userPlugins(paths: SynthraPaths): Promise<Set<string>> {
  const raw = await readObject(join(claudeHome(paths), "plugins", "installed_plugins.json"));
  const map = (raw?.plugins ?? raw ?? {}) as Record<string, unknown>;
  const out = new Set<string>();
  for (const [id, entries] of Object.entries(map)) {
    if (!Array.isArray(entries)) continue;
    const forUser = entries.some(
      (e) => !!e && typeof e === "object" && ((e as Json).scope ?? "user") === "user",
    );
    if (forUser) out.add(id);
  }
  return out;
}

/** A marketplace's source as "owner/repo" or an https URL; null for a
 *  folder on this machine, which a new machine doesn't have. */
function marketplaceSource(s: unknown): string | null {
  const src = (s as Json | null)?.source as Json | undefined;
  if (!src || typeof src !== "object") return null;
  const v =
    src.source === "github"
      ? src.repo
      : src.source === "git" || src.source === "url"
        ? src.url
        : null;
  return plainSource(v) ? v : null;
}

/** For a backup: the user's plugins and where their marketplace is. */
export async function pluginsForBackup(paths: SynthraPaths): Promise<WantedPlugin[]> {
  const home = claudeHome(paths);
  const [ids, known, settings] = await Promise.all([
    userPlugins(paths),
    readObject(join(home, "plugins", "known_marketplaces.json")),
    readObject(join(home, "settings.json")),
  ]);
  const extra = (settings?.extraKnownMarketplaces ?? {}) as Json;
  const enabled = (settings?.enabledPlugins ?? {}) as Json;
  const out: WantedPlugin[] = [];
  for (const id of [...ids].sort()) {
    if (!PLUGIN_ID_RE.test(id)) continue;
    const market = id.slice(id.indexOf("@") + 1);
    const source = marketplaceSource(known?.[market]) ?? marketplaceSource(extra[market]);
    if (source) out.push({ id, source, enabled: enabled[id] !== false });
  }
  return out;
}

/** The list, less what is on this machine now; null when nothing is missing. */
export async function missingNow(paths: SynthraPaths): Promise<Wanted | null> {
  const wanted = await readWanted(paths.skillState);
  if (!wanted) return null;
  const [lock, skills, plugins] = await Promise.all([
    readSkillLock(skillLockPath(paths, "global")),
    listSkills(paths),
    userPlugins(paths),
  ]);
  const here = new Set([
    ...lock.keys(),
    ...skills.filter((s) => s.scope === "global").map((s) => s.name),
  ]);
  const out: Wanted = {
    from: wanted.from,
    skills: wanted.skills.filter((s) => !here.has(s.name)),
    plugins: wanted.plugins.filter((p) => !plugins.has(p.id)),
  };
  return out.skills.length || out.plugins.length ? out : null;
}

// ─── the request to Claude ──────────────────────────────────────────────────

const code = (s: string) => `\`${s}\``;

const STEPS = [
  "# Steps",
  "",
  "1. Look first, change nothing. Run `claude plugin marketplace list` and `claude plugin list` to see what is here already.",
  "2. Show me ONE short plan: the marketplaces to add, the plugins to install, and the skills to install, grouped by repo. Plan a plugin that was off on my old machine as skip, and say so; I may change that. Then STOP and wait for my OK. I may change lines.",
  "3. After my OK, in this order:",
  "   - Each marketplace that is not here yet: `claude plugin marketplace add <source>`.",
  "   - Each plugin: `claude plugin install <plugin@marketplace> -s user`.",
  "   - The skills, one command per repo: `npx -y skills add <owner/repo> -g -s <name> <name> -y`. If that fails, install them one at a time. If a skill is not in its repo any more, run `npx -y skills add <owner/repo> -l`, tell me what looks like its replacement, and wait.",
  "4. Rules:",
  "   - Only the items listed above. Never remove or update anything else. Never `--all`, never `-s '*'`.",
  "   - If a command fails, stop and tell me what it printed.",
  "5. At the end: one line per item with what happened. Tell me to restart Claude Code so new plugins load. Synthra's Capabilities tab updates its list by itself.",
];

/** What `skill_updates` answers for action missing: the facts, then the steps. */
export function missingRequestText(m: Wanted | null): string {
  if (!m) return "Nothing from your Synthra backup is missing on this machine.";
  const out = [
    `# Missing on this machine${m.from ? ` (from my Synthra backup of ${m.from})` : ""}`,
    "",
    "These were installed on my old machine. The backup kept only where each came from, so install the newest version from there.",
    "",
  ];
  if (m.plugins.length) {
    const markets = new Map<string, string>();
    for (const p of m.plugins) markets.set(p.id.slice(p.id.indexOf("@") + 1), p.source);
    out.push(`## Marketplaces (${markets.size})`);
    for (const [name, source] of markets) out.push(`- ${code(name)} from ${code(source)}`);
    out.push("", `## Plugins (${m.plugins.length})`);
    for (const p of m.plugins) {
      out.push(`- ${code(p.id)}${p.enabled ? "" : " (it was off on my old machine)"}`);
    }
    out.push("");
  }
  if (m.skills.length) {
    const byRepo = new Map<string, string[]>();
    for (const s of m.skills) byRepo.set(s.source, [...(byRepo.get(s.source) ?? []), s.name]);
    out.push(`## Skills installed with npx skills (${m.skills.length})`);
    for (const [repo, names] of byRepo) {
      out.push(`- ${code(repo)}: ${names.map(code).join(", ")}`);
    }
    out.push("");
  }
  out.push(...STEPS);
  return out.join("\n");
}

/** The one sentence that starts it: fixed, plain characters only, so it is
 *  safe as a command-line argument in any shell. The list stays in the tool. */
export const INSTALL_SENTENCE =
  "Install what my Synthra backup lists and this machine is missing. Call the tool mcp__synthra__skill_updates with action missing. Then follow the steps it returns.";

/** The command the IDE types into a terminal in the project folder. */
export const INSTALL_COMMAND = `claude "${INSTALL_SENTENCE}"`;
