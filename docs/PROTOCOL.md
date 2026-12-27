# Synthra — Protocol Reference

> HTTP routes + MCP tool schemas. Living document — fill in alongside implementation.

## Host requirement (applies to every route on both servers)

Since v0.27, both servers reject any request whose `Host` header does not name
localhost on the port that server is actually bound to — `127.0.0.1:<port>`,
`localhost:<port>` or `[::1]:<port>` — or a hostname listed in `SYN_ALLOWED_HOSTS`
(comma-separated; a bare `dev.box` matches any port, `dev.box:8901` pins one).
A refused request gets `403` with a body naming the variable. A missing `Host`
fails closed.

This exists because binding to `127.0.0.1` does not stop a page in the user's
browser from being used to reach these servers (DNS rebinding). `Host` is the
header to key on: browsers forbid page script from setting it, so a rebound
request always names the attacker's domain. `Origin` cannot substitute — a
rebound request is same-origin, so no `Origin` is sent at all.

## HTTP routes — MCP server (port 47080–47099)

Served by the local MCP server at `http://127.0.0.1:<port>` where `<port>` is in `47080–47099` (`8080–8099` before 0.51), written to `.synthra-graph/mcp_port`. Synthra takes a port only when nothing answers on it over `127.0.0.1` or `::1`: on Windows a bind to `127.0.0.1` works beside another app on `0.0.0.0`, `::` or `::1`, and localhost then reaches Synthra instead of that app. The range keeps away from common dev-server ports because an app that starts after Synthra can still bind beside it. Every refusal (403 cross-origin, 415 content type, 404 unknown path) says it comes from Synthra's local server and names the port. This is a *separate* process/port from the dashboard (see below) — one MCP server owns one project (`mcp_owner.json`; see ARCHITECTURE.md).

| Method | Path | Caller | Purpose |
|---|---|---|---|
| `GET` | `/` | diagnostics | Service info: name, version, port, file/symbol counts, graph generation time. |
| `GET` | `/health` | `checkOwner` in `src/server/owner.ts` (v0.26) | Liveness **and identity**: `{ ok, project_root, pid, port }`. A port answering is not proof it's *this* project's server — callers compare `project_root` before trusting it, because ports are machine-global and a stale `mcp_port` file can now name a port a *different* project's Synthra serves. |
| `GET` | `/doctor` | IDE extension health light (v0.32) | `syn doctor`'s checks, live: `{ version, status, checks[] }`, `status` = worst of `ok`/`warn`/`fail`. `version` is this server process's — not necessarily what's installed. `?env=1` adds the checks that spawn processes (Node, jq, `claude --version`). The `MCP server` check here compares `mcp_port` to this server's own port instead of probing itself: missing or different = `fail`, since the hooks are then talking to someone else. |
| `POST` | `/heal` | IDE extension (0.55) | Fixes in place what `/doctor` marks `fix: "restart"`: the port file, the `.mcp.json` entry, the CLAUDE.md and AGENTS.md blocks, the hooks, a missing map. Writes only what is wrong. Returns `/doctor`'s answer after the fix plus `healed[]`, the labels that were wrong and are fine now. |
| `GET` | `/prime` | SessionStart hook, PreCompact hook | `?source=startup` (0.55) marks a new chat, so the doctor can tell when one never reaches the tools. Returns priming text + recent stored context, including the "Since you were last here" resume digest and (v0.33) the two knowledge files, `.synthra/MEMORY.md` and `~/.synthra/USER.md`. Since 0.47 the whole primer stays under 9,000 UTF-8 bytes (`PRIMER_MAX_BYTES`), below Claude Code's 10,000-character cut for PreCompact output (2.1.314) and the bash hooks' 9,500-byte cut: the digest is trimmed by whole lines first, the knowledge files last, and a note says what was left out. |
| `POST` | `/pack` | MCP tools, internal | Returns a context pack for a query. |
| `POST` | `/log` | Stop hook | Append a token usage entry to `token_log.jsonl`. The hook sums `message.usage` over the transcript lines since the last Stop, once per `message.id` (0.50+): Claude Code writes one reply on several lines, one per content block, each with the same id and the same usage. The server does the same for the session's subagent files. `syn recount` rebuilds a project's log from the transcripts with the same rule. It replaces only the entries a transcript on disk adds up to; what was logged from deleted transcripts stays. |
| `POST` | `/nudge` | Stop hook (v0.33) | `{ stop_hook_active?, tool_calls? }` → `{ reason? }`. Every `SYN_MEMORY_NUDGE_EVERY` replies (default 10) without a change to either knowledge file, `reason` asks Claude to save what it learned; every `SYN_SKILL_NUDGE_EVERY` tool calls (default 25) without a skill saved, it asks whether the work was worth a skill; both at once become one question. The hook passes it on as `{"decision":"block","reason":…}`. A reply made because of a Stop hook neither counts nor is nudged. |
| `POST` | `/gate` | PreToolUse hook | Decide block/allow for a `Grep`/`Glob` call (THE MOAT). `Bash` calls are also POSTed here but only observed (logged, never blocked). |
| `POST` | `/route` | UserPromptSubmit hook (the Dispatcher, v0.16.0+) | Scores the prompt against the installed Arsenal; returns `{ hint }`. `hint` is `""` unless `SYN_ROUTE_HINTS=1` — injection has been off by default since v0.21's "shadow mode" (a field window measured a 1.2% follow-rate on injected hints). |
| `GET` | `/activity` | MCP tool `recent_activity` | Returns recent human-activity events. |
| `POST` | `/skills/approve` | IDE extension Learning tab (v0.33) | `{ id }` applies a skill proposal — refused when the file changed since it was proposed. `{ ok, error? }`. |
| `POST` | `/skills/reject` | IDE extension Learning tab (v0.33) | `{ id }` drops a proposal and records the rejection. `{ ok, error? }`. |
| `GET` | `/skills/blob` | IDE extension diffs (v0.33) | `?sha=<40 hex>` → `{ found, text? }`: a skill's before/after text, kept by content hash in `~/.synthra/skills/blobs/`. |
| `POST` | `/skills/pin` | IDE extension favorites (v0.33; any skill since v0.36) | `{ path, on }` adds a skill to the favorites (or takes it out). Any skill Claude Code can use here, plugin ones too; for a skill Synthra wrote it also means the Curator never archives it. |
| `POST` | `/skills/delete` | IDE extension Capabilities (v0.36) | `{ path }` moves a skill from this project's or the user's skills folder to the archive at once (the IDE asks first), unpinned, actor `user`. Refused for a skill an installer put there (`npx skills`). A linked skill moves as a link. `{ ok, archivePath }` or `{ ok: false, error }`. |
| `GET` | `/backup` | IDE extension Settings (v0.37) | The backup (`format: "synthra-backup"`, `version: 1`): skills for every project that the user or Synthra wrote with their files, `USER.md`, settings, favorites, use counts, the ledger and its blobs, `~/.synthra/skills/archive`, and installed skills as `{ name, source }`. 0.53+: `plugins`, the Claude Code plugins installed for the user, as `{ id: "plugin@marketplace", source, enabled }` (`source` is the marketplace's GitHub `owner/repo` or https URL; a marketplace in a local folder is left out). |
| `POST` | `/skills/updates/check` | IDE extension Capabilities (v0.38) | Asks GitHub for the tree of each source repo in `~/.agents/.skill-lock.json` (one request per repo; `GITHUB_TOKEN` or `GH_TOKEN` when set; past the hourly limit, or for a private repo, `gh api` when the GitHub CLI is logged in). A repo that fails keeps its last results; `errors` has one line per reason and compares each installed skill's folder hash. Keeps the answer in `~/.synthra/skills/updates.json`. `{ ok, checked, available, moved, removed, errors }` (`removed`, 0.46+: installed skills their repo no longer has; they get no update). |
| `GET` | `/skills/update-diff?name=` | IDE extension Capabilities (v0.38) | What updating one installed skill changes: `{ ok, diff: { name, source, before, after, added, changed, removed, editedHere } }`. `before` is the local `SKILL.md`, `after` GitHub's; `editedHere` lists files changed locally since the install (null when GitHub has no copy of the installed version). |
| `POST` | `/skills/hold` | IDE extension Capabilities (v0.38) | `{ name, on }` sets "Don't update" for an installed skill (`~/.synthra/skills/holds.json`). `{ ok }` or `{ ok: false, error }`. |
| `POST` | `/skills/update-command` | IDE extension Capabilities (v0.38) | `{ names }` returns `{ ok, command }` (`npx -y skills update <names> -g -y`) when every name is in the lock and none is held, else `{ ok: false, error }`. The IDE runs it in a terminal. |
| `POST` | `/skills/fix-command` | IDE extension Capabilities (v0.50) | `{ names }` returns `{ ok, command, request }` when every name is in the lock: `command` is `claude "<request>"`, which the IDE types into a terminal in the project's folder, and `request` is one sentence that points Claude at the `skill_updates` tool (the facts and the steps stay in the tool). Else `{ ok: false, error }`. For updates `npx skills update` can't finish: a skill its repo removed, one that moved, one the user changed. |
| `POST` | `/restore` | IDE extension Settings (v0.37) | `{ backup }` merges a backup: missing skills are added (0.49.1+: only when it is plain notes, that is every file is text and is `SKILL.md` or under `references/` or `templates/`, and every top-level frontmatter key is `name`, `description`, `license`, `version` or `metadata`; any other skill waits for the user's OK, and so does one whose SKILL.md runs a shell command as it loads (`!`command`` or a ```! block, 0.52+). A skill that lists a file twice, or has invisible control characters, is skipped), differing ones become proposals that always wait, notes, favorites, use counts, history and the archive are joined, settings already set stay (0.49+: only known settings with valid values come from the backup, `skillApproval` only as on, and a `settings.json` that won't parse is never replaced), and paths under the old home move to this one. `{ ok, report, lines }` (`report.reinstall` holds `npx -y skills add <source> -g -s <name> -y` per missing installed skill; 0.53+: `report.plugins` holds the missing plugins) or `{ ok: false, error }`. 0.53+: only plain names and sources are taken (a GitHub source starts with a letter or digit, never `../`); the missing installed skills and plugins go on `~/.synthra/skills/restore-wanted.json`; a file of a new skill that already waits for the user's OK is not proposed again. |
| `POST` | `/skills/answer-all` | IDE extension Learning (v0.53) | `{ ids }`: "Approve all". Approves only these waiting changes, never one of another project's project skills. A merge goes whole, as with `/skills/answer-group`, and only when every member is in `ids`; the rest go in order: each new skill's SKILL.md, then its files, then archives. One that can't be applied is skipped and named. `{ ok, applied, failed: [{ name, error }] }`. |
| `POST` | `/skills/missing/command` | IDE extension Capabilities and Settings (v0.53) | `{ ok, command, request }` while the restored backup's list still has something this machine lacks: `command` is `claude "<request>"` and `request` is one fixed sentence that points Claude at `skill_updates` with action `missing`. Else `{ ok: false, error }`. |
| `POST` | `/skills/missing/dismiss` | IDE extension Capabilities (v0.53) | Forgets the list. `{ ok: true }`. |
| `POST` | `/skills/answer-group` | IDE extension Learning (v0.36) | `{ group, verdict }`: every change of one merge. The server works out the group from the archives' `absorbedInto`. Approve checks every member is fresh first, then applies the umbrella's SKILL.md, its support files, then the archives, and stops at the first failure. `{ ok, applied, error? }`. |
| `POST` | `/skills/restore` | IDE extension Curator (v0.33) | `{ archivePath }` moves an archived skill back where it was — refused when something took its place. |
| `POST` | `/curator/run` | IDE extension "Run now" (v0.33) | Runs the Curator now, ignoring the weekly clock and the on/off setting. `{ ok, run }`. |
| `GET` | `/settings` | IDE extension Settings tab (v0.33) | `{ path, settings[] }`: every user-facing setting in `~/.synthra/settings.json` with its `value`, `default`, range and `source` (`default` / `file` / `env` — an environment variable wins and locks the control). |
| `POST` | `/settings` | IDE extension Settings tab (v0.33) | `{ key, value }` sets one setting (`value: null` = back to the default); answers `{ ok, error?, path, settings[] }`. Changing a memory limit rewrites the AGENTS.md block at once. |
| `GET` | `/panels` | IDE extension sidebar and large panel (v0.33) | `{ version, project_root, memory, capabilities, agents }` in one read: the knowledge files and this branch's context entries (with stale files), the arsenal with each item's absolute file, and the last 7 days of delegations, plus the same `settings` as `GET /settings`, and `learning` (proposals with their before/after text and a `stale` flag, the last 30 days of skill changes, the skills Synthra wrote). 0.53+: a proposal has `power: true` when it is more than plain notes, and `capabilities.from_backup` is `{ from, skills, plugins }` while the restored backup's list has something this machine lacks. Each section fails on its own. `?fresh=1` drops the arsenal's 15s memo. |
| `POST` | `/context-update` | Stop hook | Update `CONTEXT.md` from session transcript. |
| `POST` | `/mcp` | Claude Code (MCP client) | JSON-RPC 2.0 envelope: `initialize` / `notifications/initialized` / `tools/list` / `tools/call` / `ping`. See MCP tools below. A notification gets `202 Accepted` with no body (0.40+). `?project=<id>` (0.55, in the URL Synthra writes to `.mcp.json`) names the project: another project's server answers 404. Without it the request is let through. `GET /mcp` answers 405: there is no server-sent stream. |

30 routes total (verified against `src/server/http.ts`, 2026-11-19). Every JSON reply says `charset=UTF-8` (0.49+): without it, PowerShell 5.1 read the primer as Latin-1.

## HTTP routes — dashboard server (port 8901, fallback 8901–8910)

A second, independent Hono process (`src/dashboard/server.ts`) — outside the MCP port range above, and with no ownership concept (it isn't a single-owner resource).

| Method | Path | Purpose |
|---|---|---|
| `GET` | `/` | The dashboard SPA — Svelte, built by Vite, inlined into one self-contained HTML. |
| `GET` | `/favicon.svg` | Dashboard favicon. |
| `GET` | `/health` | `{ ok: true }` — simple liveness only. |
| `GET` | `/report` | Runs `syn doctor`'s checks server-side; returns them plus a copy-pasteable redacted markdown diagnostic. |
| `GET` | `/overview?days=7\|30&project=<path>` | The page's data, polled every 15s: per-project health (heartbeat, hook scripts current or not, a problem in plain words), how Claude found code, skills, memory and cost. `project` (0.39+) picks the project shown: this dashboard's own when absent, else one from `~/.synthra/projects.json` (any other path is a 404). Also `home` (this window's project), `this_project` (the shown project's own finding and cost) and `projects` (spend, replies and lookups per project). Memoized for 10s per project. |
| `POST` | `/repair` | "Fix hooks": `{ path }` of the dashboard's own project or a registered one; rewrites its hooks with `installHooks`. Same-origin JSON only (`origin-guard.ts`). |
| `GET` | `/data` | The raw token/gate/tool aggregate per project and overall, plus the recent replies. The page no longer reads it. |

7 routes total (verified against `src/dashboard/server.ts`, 2026-11-03).

## MCP tools

Exposed over MCP-HTTP (`POST /mcp`, JSON-RPC 2.0). 16 tools total (verified against the `TOOLS` array in `src/server/mcp.ts`, 2026-11-19):

| Tool | Args | Returns |
|---|---|---|
| `graph_continue` | `{ query: string }` | `Confidence` / `Files` / `Reason` header, then signatures + top function bodies + linked tests for the top matches. Session-aware: seeded with recently-edited + `graph_register_edit`-registered paths. |
| `graph_read` | `{ target: "file" \| "file::symbol" }` | Source for a file, or a symbol's body plus a dependency footer (Depends on / Used by), a test-coverage footer, and a targeted `Read(offset,limit)` edit hint. Every read (0.43+) adds a rules footer: the `CLAUDE.md` / `CLAUDE.local.md` files in the folders between the root and the file, then `.claude/rules/**/*.md` and `~/.claude/rules/**/*.md` whose `paths` match (gitignore matching through the `ignore` package, braces expanded, as Claude Code matched in a live test; rules without `paths` are skipped because they load at session start), capped at `SYN_READ_RULES_CHARS` (2000, `0` = off) with a `Read("...")` pointer for anything cut. Symlinked rule files are skipped; a symlinked CLAUDE.md is followed. Built in `src/server/instructions.ts`. |
| `graph_register_edit` | `{ files: string[] }` | Ack — records the AI's edits so subsequent retrieval ranks them higher. |
| `context_remember` | `{ text: string, kind: "decision"\|"task"\|"next"\|"fact"\|"blocker", tags?: string[], files?: string[] }` | Persists an entry to the branch-aware context store; re-renders `CONTEXT.md`. Linked `files` become staleness anchors. |
| `context_recall` | `{ kind?, branch?, limit? }` | Reads stored context entries, flagging any whose anchored files have since changed. |
| `memory` | `{ target: "project"\|"user", action?: "read"\|"add"\|"replace"\|"remove", content?, old_text?, operations?: [{ action, content?, old_text? }] }` | Reads or changes `.synthra/MEMORY.md` (`project`) or `~/.synthra/USER.md` (`user`). `old_text` finds the entry by a unique piece; `operations` apply together, checked against the final size. Refuses growth past the limit (`SYN_MEMORY_CHARS` 3500 / `SYN_USER_CHARS` 2000) and entries that look like secrets, and answers with the file's current entries either way. |
| `skill_manage` | `{ action: "list"\|"view"\|"patch"\|"write_file"\|"remove_file"\|"edit"\|"create"\|"archive", scope?: "project"\|"global", name?, file_path?, content?, description?, body?, old_string?, new_string?, absorbed_into?, reason? }` | Skills in `.claude/skills/` (project) or `~/.claude/skills/` (global), each a folder: SKILL.md plus support files under `references/`, `templates/`, `scripts/` (text, 40k characters, 30 files). Who owns it decides what may change: marked `metadata: synthra: learned` = any change; the user's own = patch and support files only, always a proposal, written byte for byte; listed in a `.skill-lock.json` = read-only. Always after a `view` in this server. `create` needs a `reason`; `archive` needs `absorbed_into` (a merge). With `SYN_SKILL_APPROVAL` on (default) every change parks a proposal in `~/.synthra/skills/pending/` (one per file: a second change folds in); otherwise it applies at once, except changes to the user's skills and to scripts. Every applied change is a line in `~/.synthra/skills/ledger.jsonl`. |
| `skill_updates` | `{ action: "list"\|"keep"\|"missing", names?: string[], name?: string }` | v0.50. `list`: the installed skills (`npx skills`) whose update is stuck, each with its facts (repo, where it was, where it is here, what the repo has now and which of those are installed), then the steps: look first, show one plan (replace / keep / remove / update / update and keep my edits), wait for the user's OK, then run the installer one skill at a time. With `names`, only those; a named skill with a normal update waiting is checked for edits made here. `keep`: sets "Don't update" on a skill its repo removed, so Synthra stops marking it. `missing` (v0.53): what the restored backup lists and this machine lacks (marketplaces, plugins, installed skills by repo, each in a code span), then the steps: look first, show one plan, wait for the user's OK, then `claude plugin marketplace add`, `claude plugin install <id> -s user`, `npx -y skills add <repo> -g -s <names> -y`. |
| `recent_activity` | `{ since_ms?: number, limit?: number }` | Recent human-activity events (saves, branch switches, diffs). |
| `count_tokens` | `{ text: string }` | `{ tokens: number }` — char/4 estimate. |
| `blast_radius` | `{ target: string, depth?: number }` | A bare-file `target` returns all files that transitively depend on it; a `file::symbol` target returns the exact caller *symbols* (name → file:line) — the rename-safety view. |
| `dead_code` | `{ limit?: number }` | File-level unreferenced-file candidates (entry points excluded heuristically). |
| `find_symbol` | `{ name: string }` | Existing symbols by name — reuse-first check before writing a new one; falls back to near-name matches. No match speaks for the map only, and the answer says what the map leaves out (0.54+). |
| `duplicate_symbols` | `{ limit?: number }` | Symbol names (functions/classes/types; methods excluded) defined in ≥2 files — consolidation candidates. |
| `call_path` | `{ from: string, to: string, depth?: number }` | Shortest call chain between two symbols through the `calls` graph. |
| `route_task` | `{ task: string }` | Which installed subagent/skill fits a task, and on which model — the Dispatcher's on-demand form; shares its scorer with `POST /route`. |

Plus the MCP envelope methods: `initialize`, `notifications/initialized`, `tools/list`, `tools/call`, `ping`.

**Protocol versions (0.40+).** Synthra speaks the handshake-based revisions `2025-11-25`, `2025-06-18`, `2025-03-26` and `2024-11-05`. `initialize` answers with the client's version when it is one of these, else `2025-11-25` (before 0.40 it echoed any version). It is not a `2026-07-28` server: Claude Code 2.1.274+ first probes with `server/discover`, gets "Method not found", and falls back to `initialize` with `2025-11-25`. The server records the client name, version and agreed protocol for doctor's "Claude connection" check.

**Tool loading (0.40+).** `tools/list` marks every tool except `graph_continue`, `graph_read` and `find_symbol` with `_meta: { "anthropic/alwaysLoad": false }`. With the setting "Keep map tools loaded" (`SYN_MAP_TOOLS_LOADED=1`), Synthra writes its `.mcp.json` entry with `"alwaysLoad": true`, so those three tools stay loaded in every session and the rest stay behind tool search. Without it (the default), Claude Code defers all of Synthra's tools until Claude searches for them.

**Read-only marks (0.41+).** The tools that only read carry `annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false }`: `graph_continue`, `graph_read`, `context_recall`, `recent_activity`, `count_tokens`, `blast_radius`, `dead_code`, `find_symbol`, `duplicate_symbols`, `call_path`, `route_task`. Codex runs those without an approval prompt (checked on Codex 0.160). The four that write carry none.

**stdio bridge for Codex (0.41+).** `syn mcp` speaks newline-delimited JSON-RPC on stdin/stdout. `syn codex` registers it in Codex's global list (`codex mcp add synthra -- syn mcp`). For each message the bridge finds the nearest folder at or above its working folder that holds `.synthra-graph`, looks up that project's live server (`checkOwner`: owner record plus `/health`), and forwards the message to `POST /mcp` with the header `x-synthra-via: stdio`. It sends the client's `initialize` again to a server instance that hasn't seen it (a restart, even on the same port). With no live server it answers `initialize`, `tools/list` and `ping` itself and returns `isError` for `tools/call`, with how to start Synthra. The server keeps one connection record per transport (`http` for Claude Code, `stdio` for the bridge); doctor shows the second as "Codex", and also when Codex's `config.toml` has no Synthra entry yet (with `syn codex` as the fix).

## Hook payloads

The PreToolUse hook matches `Grep|Glob|Bash|Skill` (v0.33): a `Skill` call is observe-only — `/gate` always allows it and counts the use for the Curator when it is a skill Synthra wrote.

(See `src/hooks/scripts/` for the actual scripts — five hook events (`SessionStart`, `PreToolUse`, `PreCompact`, `Stop`, `UserPromptSubmit`) × two platforms (`.ps1`/`.sh`) = ten scripts.)

### PreToolUse → POST `/gate`

Input (from Claude Code stdin):
```json
{ "tool_name": "Grep", "tool_input": { "pattern": "..." } }
```

Response:
```json
{ "decision": "block" | "allow", "reason": "..." }
```

If `block`, the hook prints `{"hookSpecificOutput":{"hookEventName":"PreToolUse","permissionDecision":"deny","permissionDecisionReason":"..."}}` and exits 0; Claude Code reads that JSON as the denial. Any failure (no server, a bad port file) also exits 0 with no output, so the tool call goes ahead.

### Stop → POST `/log`

The hook reads `$hookInput.transcript_path`, parses recent assistant turns out of the JSONL, sums `input_tokens` / `output_tokens` / `cache_creation_input_tokens` / `cache_read_input_tokens`, and POSTs:

```json
{
  "input_tokens": 23,
  "output_tokens": 4870,
  "cache_creation_input_tokens": 53177,
  "cache_read_input_tokens": 454496,
  "cache_creation_1h_input_tokens": 53177,
  "model": "claude-sonnet-4-6",
  "description": "auto",
  "project": "C:\\Users\\Jeff\\..."
}
```

`cache_creation_1h_input_tokens` (0.44+) is the part of the cache writes kept for 1 hour, summed from `usage.cache_creation.ephemeral_1h_input_tokens`. The dashboard prices those at 2x the input price and the rest at the 5-minute rate (1.25x); entries without the field count at the 5-minute rate.

Uses an offset file (`<transcript>.stopoffset`) to avoid double-counting on resume.

**Subagents (0.46+).** The payload also carries `transcript_path` (never stored). The server then reads the session's subagent transcripts, `<transcript dir>/<session id>/subagents/agent-<id>.jsonl`, and since 0.54 those of its workflows, `subagents/workflows/<run id>/agent-<id>.jsonl`, from a byte offset kept per file in `.synthra-graph/subagent_offsets.json` (above 500 files, the ones gone from disk drop out), and appends one token entry per file and model with `subagent: "<id>"`, `description: "synthra-subagent"` and, since 0.54, the file's last write as `written_at`. The dashboard counts those as cost, never as replies. Before Claude Code 2.1.307, streamed subagent replies recorded placeholder usage, so older numbers can be off. `stop.sh` parses lines one by one (`jq -cR 'fromjson? // empty'`), so a line that isn't JSON is skipped instead of losing the turn.

After `/log` and `/context-update`, the hook POSTs `{ "stop_hook_active": <bool>, "tool_calls": <n> }` to `/nudge` (v0.33) — `tool_calls` counts the `tool_use` blocks since the last Stop, for the skill nudge. When the answer has a `reason`, the hook prints `{"decision":"block","reason":"…"}` and exits 0 — Claude Code then keeps Claude for one more step and hands it the reason.

### UserPromptSubmit → POST `/route` (the Dispatcher, v0.16.0+)

Input:
```json
{ "prompt": "..." }
```

Response:
```json
{ "hint": "..." }
```

`hint` is `""` unless `SYN_ROUTE_HINTS=1` (injection is off by default since v0.21's shadow mode). Harness pseudo-prompts (`<ide_opened_file>`, task notifications, etc.) are detected and skipped without scoring or logging — they made up the majority of hints in the first field window. When non-empty, the hook prints `hint` to stdout, which Claude Code injects as added context.

### Codex hooks → `syn hook <event>` (v0.42+)

`syn codex` writes three handlers into Codex's global `hooks.json` (`$CODEX_HOME/hooks.json`, else `~/.codex/hooks.json`), next to any others there: `SessionStart` → `syn hook session-start` (timeout 10 s, `additionalContextLimit` 6000), `PreToolUse` with matcher `Bash` → `syn hook pre-tool-use` (5 s), `Stop` → `syn hook stop` (30 s). Ours are the handlers whose command starts with `syn hook `; `syn codex --remove` takes only those out. The handlers stay the same across versions, because Codex asks the user to trust a hook again whenever it changes. `bin/syn` loads only `dist/cli/hook.js` for `syn hook`, and any failure exits 0 with no output.

Each run reads Codex's event JSON on stdin (same shape as Claude Code's), finds the nearest mapped folder from its `cwd`, and calls the live server with the header `x-synthra-via: codex`. Calls with that header never touch `heartbeat.json`, which is the doctor's proof that Claude Code's hooks work.

- `session-start`: `GET /prime`, printed as `{"hookSpecificOutput":{"hookEventName":"SessionStart","additionalContext":<primer>}}`. Codex sends `source: "compact"` after a compaction, so this also replaces PreCompact.
- `pre-tool-use`: `POST /gate` with `tool_name`, `tool_input` (an argument-list `command` is joined with spaces) and `session_id`. Codex's shell calls arrive as `Bash`, which the gate only observes; a `block` answer would print a `permissionDecision: "deny"`.
- `stop`: reads Codex's session file (`transcript_path`) from the byte offset kept per session in `.synthra-graph/codex_sessions.json` (newest 50 sessions). The turn's usage is the change in the newest `event_msg`/`token_count` `total_token_usage`, logged to `POST /log` as `input_tokens` (input minus cached), `cache_read_input_tokens` (cached), `cache_creation_input_tokens`, `output_tokens`, with `agent: "codex"`, `model`, `session_id`, `tool_calls` (response items whose type ends in `_call`) and `codex_limits: { fiveHour, week }` (the percent used, from `rate_limits`). Only the first Stop to claim a stretch logs it. Then `POST /context-update` and `POST /nudge`; a nudge reason prints `{"decision":"block","reason":...}`, which makes Codex continue with that reason as the prompt. Codex's session format isn't a stable interface, so anything unexpected is skipped.

`estimateCostUsd` returns 0 for `agent: "codex"` and for GPT, `o<digit>` and `codex` model names. The dashboard's cost card keeps Codex out of the spend and reports `codex: { replies, tokens, fiveHour, week, limitsAt }` instead.
