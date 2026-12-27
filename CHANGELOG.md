# Synthra changelog

Notable changes per version. This file ships inside the npm tarball — `syn .`
reads it after an auto-update to show you what changed.

For older versions, see [GitHub Releases](https://github.com/jefuriiij/synthra/releases).

---

## [0.55.0] (2026-12-27)

### Fixed

- **"Needs repair" after every start of the editor.** Synthra took its entry
  out of `.mcp.json` when the editor closed and put it back late in the next
  start. A Claude chat that opened before that never saw Synthra's tools, and
  a restart could not help it. The entry now stays when the editor stops
  Synthra, and is written first at a start. A chat that opens too early
  connects by itself when Synthra is up. (`syn .` in a terminal still takes
  the entry out at the end.)
- **False "Claude connection" warnings.** After a restart, an open chat goes on
  without a new handshake, and the doctor called that "never connected". It now
  warns only when a new chat started and did not reach the tools.
- **No mix-up between projects.** The address in `.mcp.json` now says which
  project it is for, and the Synthra of another project refuses it. Each
  project also keeps a port of its own while there are free ones.

### Added

- **Synthra repairs itself without a restart.** `POST /heal` fixes the hooks,
  `.mcp.json`, the CLAUDE.md block, the port file and a missing map while the
  server runs, so open chats keep the tools. The extension (0.43.0) calls it
  before it shows a problem.
- The doctor also warns when a hook script is missing or old, not only when
  the hooks are not registered.

### Changed

- A start writes hook scripts and settings only when they differ.
- The `claude` command is no longer needed to register Synthra.

### Security

- `.mcp.json` is never written through a link that leads out of the project.
- On macOS and Linux, a file Synthra updates keeps its access rights, so a
  `.mcp.json` or settings file only you can read stays that way.

---

## [0.54.1] (2026-12-23)

### Fixed

- **`syn recount` keeps the cost of deleted chats.** Claude Code deletes
  old transcripts. The recount replaced every entry after the oldest
  transcript still on disk, so chats deleted since then lost their cost.
  Now it replaces only the entries a transcript on disk adds up to, and
  shows how much comes from deleted chats. Ran it before? Your old log is
  in `.synthra-graph/token_log.jsonl.before-recount-<time>`.

---

## [0.54.0] (2026-12-23)

### Fixed

- **The cost of workflows now counts.** Claude Code keeps a workflow's
  agents one folder deeper than other subagents, and Synthra didn't look
  there, so a workflow cost nothing on the dashboard. New ones count by
  themselves. For the ones already on disk, run `syn recount`.
- **Subagent work is dated when it ran**, not when Synthra first read it,
  and a session with more than 500 subagents is no longer counted twice.
- **"5x cheaper" is gone.** Synthra told Claude that Sonnet costs a fifth
  of Opus. With Opus 5.6 and Sonnet 5.6 it is half, so the CLAUDE.md block
  and the routing hints no longer name a number. The block updates on the
  next `syn .`.
- **A skill change with no replacement text is refused.** If Claude left
  out or misspelled `new_string`, the change became a deletion that waited
  for your OK. Now Claude is told what is missing.
- **`find_symbol` no longer says "safe to create".** It only knows the
  files in Synthra's map, so it now says what the map leaves out.

---

## [0.53.0] (2026-12-07)

### Added

- **Approve all.** After a restore, dozens of changes can wait in the
  Learning tab: each file of a skill with scripts waits on its own.
  Extension 0.42 adds **Approve all N** at the top. One dialog comes first
  and says how many are more than plain notes (scripts, other files or
  tool permissions). It approves only the changes you saw: one that comes
  in later still waits. A merge goes whole, and a new skill's SKILL.md
  goes in before its other files.
- **Install what your backup lists, with Claude.** A backup now also lists
  your Claude Code plugins and where each one comes from. Before, a new
  machine got none of them back. After a restore, the installed skills
  (`npx skills`) and plugins that are not on the new machine go on a list.
  The Capabilities tab shows how many, with **Install with Claude**: it
  starts Claude Code, which shows you one plan and waits for your OK, then
  installs the newest version of each from its source. The count goes down
  as they arrive; **Dismiss** forgets the list. `syn restore` prints the
  commands, and the same request for Claude. Make a new backup to get the
  plugin list: older backups don't have it.

### Fixed

- **Restoring the same backup twice no longer doubles what waits.** A new
  skill with scripts waits for your OK; restoring again before you
  approved it added each of its files a second time.
- **A backup can't point an installer at a folder on your machine.** A
  source must start with a letter or digit, so `../x` is refused.

---

## [0.52.1] (2026-12-05)

### Fixed

- **The check for skills that run shell commands looks wider.** 0.52.0
  looked for a ```! block only at the start of a line, after spaces or
  tabs. A block after another blank character, such as a no-break space,
  slipped past. Now any line where three or more backticks or tildes come
  before a `!` counts.

---

## [0.52.0] (2026-12-05)

### Fixed

- **The Windows Stop hook no longer reads the whole transcript after every
  reply.** It read the full file just to skip to the new lines. On a 674 MB
  transcript (a long session) that took 2.8 seconds and 1.6 GB of memory
  after each reply. It now remembers where it stopped and reads only what
  is new: 0.6 seconds, with almost no memory. Each project gets the new
  hook the next time Synthra starts there.
- **A skill that runs shell commands as it loads waits for your OK.** A
  SKILL.md can hold `!`command`` lines or a ```! block that Claude Code
  runs when the skill loads, before Claude reads it. A new skill from a
  backup with such a command now waits in Learning, and so does any change
  Claude makes to a skill that has one, even with approval off, as for
  scripts.

---

## [0.51.0] (2026-11-25)

### Fixed

- **Synthra no longer takes a port another app is using.** On Windows,
  Synthra's server (on `127.0.0.1`) could start on a port where another
  program already listened on `0.0.0.0`, `::` or `::1`. Both then held the
  port, and everything sent to `localhost` went to Synthra: a backend on
  port 8080 had its sign-in requests answered with "cross-origin request
  refused". Synthra now checks whether anything answers on a port before
  it takes it, also for a pinned `SYN_MCP_PORT` and for the dashboard.

### Changed

- **The MCP server's ports are now 47080 to 47099**, not 8080 to 8099,
  which dev servers use too. An app that starts after Synthra could still
  open the same port beside it, so Synthra stays away from those ports.
  Each project moves to a new port once; reload open Claude chats after
  the update. If you set `SYN_MCP_PORT` to work around the clash, remove
  it: a pinned port serves only one project at a time.
- **A refusal says who answered.** When a request meant for another app
  reaches Synthra, the answer now reads "This is Synthra's local server
  on port N, not your app", and Synthra's log names where the request
  came from.

---

## [0.50.0] (2026-11-19)

### Fixed

- **Cost was counted two to three times.** Claude Code writes one reply
  on several lines of its transcript (one per thinking, text or tool
  block), and every line repeats the reply's whole token use. Synthra added
  up every line. Measured on a real session: $1,170.82 shown, $476.06 real.
  Each reply now counts once, for the main session and for subagents. Each
  project gets the new hooks the next time Synthra starts there.
- **Fable 5.2 has its own price** ($8 in, $40 out, $0.20 cache read per
  million tokens). It was charged as Fable 5.1, 25% too high.

### Added

- **`syn recount [path]`** fixes the cost already in a project's log. It
  reads the transcripts Claude Code still keeps (30 days by default),
  counts each reply once, shows the numbers before and after, and asks
  before it replaces anything (`--yes` skips the question). The old log is
  kept as a backup. Entries older than the oldest transcript stay as they
  are. Run it once in each project you care about.
- **Fix a stuck skill update with Claude.** `npx skills update` can't
  finish some updates: it skips a skill its repo removed, so the skill
  stayed "removed from its repo" for good. Extension 0.41 adds **Fix**: it
  starts Claude Code in a terminal, Claude finds what replaced the skill,
  shows you one plan (replace it, keep your copy, or remove it) and waits
  for your OK before it runs the installer. **Copy request** puts the same
  request on the clipboard. When you changed an installed skill yourself,
  Update offers **Keep my edits**: Claude updates it, then puts back the
  edits that still fit. Claude gets the facts and the steps from a new
  Synthra tool, `skill_updates`.

---

## [0.49.2] (2026-11-03)

### Fixed

- **Restore reads a skill's frontmatter more strictly.** The 0.49.1 check
  could be fooled by a frontmatter block that is indented as a whole, a
  lone carriage return, or a `---` line with a space after it. Now any
  shape it can't be sure of makes the new skill wait for your OK.

---

## [0.49.1] (2026-11-03)

### Fixed

- **Restore checks a new skill more closely.** 0.49.0 held a new skill
  for your OK when it had a `scripts/` folder or `hooks` / `allowed-tools`
  in its frontmatter. That missed `Scripts/` (the same folder on
  Windows), other folders, binary files, and a key in quotes. Now a new
  skill from a backup goes live only when it is plain notes: text files,
  `SKILL.md` or under `references/` or `templates/`, and frontmatter that
  only describes it. Anything else waits for your OK. A skill that lists
  the same file twice is skipped.

---

## [0.49.0] (2026-11-03)

Fixes from a full audit of Synthra.

### Fixed

- **Accents and symbols on Windows.** PowerShell 5.1 read Synthra's
  replies as Latin-1 and wrote them in the console code page, so the
  primer and hints reached Claude garbled ("café → ≈" became "cafÃ© â â").
  Your prompts with accents reached Synthra garbled too. The server now
  says UTF-8, and the hooks read and write UTF-8. Each project gets the new
  hooks the next time Synthra starts there (`syn .`, or the extension).
- **Map tools take Windows paths.** `graph_read("src\auth.ts")` and full
  `C:\...` paths said "file not found", so Claude fell back to Read.
- **The Grep gate can't freeze Synthra.** A long search pattern made of
  hyphenated words took seconds to check, and every hook waited meanwhile.
- **Usage made while Synthra was down is no longer lost.** The Stop hook
  marked turns as sent before it knew the send worked.
- **`c:\` and `C:\` are one project.** The dashboard showed 0 for the
  current project, and the Curator could miss a favorite or a use and
  suggest archiving the skill.
- **Restore trusts a backup only as far as Claude.** A new skill with
  scripts or tool permissions waits for your OK, a skill or USER.md note
  with hidden characters is left out, a backup can't turn "New skills wait
  for my OK" off, and a `settings.json` that won't parse is left alone.
- **`syn remove` keeps what is yours.** It kept removing `.gitignore` lines
  you wrote yourself, changed the file's line endings, replaced a
  symlinked CLAUDE.md with a plain file, and missed an AGENTS.md left on
  its own.
- **Hooks work in a folder with `[` or `]` in its name** on Windows.
- **Docs:** the skill nudge default (25), route counts, the `removed`
  field of the update check, and the `synthra.autoRepair` setting.

---

## [0.48.0] (2026-11-03)

### Added

- **Synthra repairs itself.** The health check now marks the problems a
  restart fixes: the port file, `.mcp.json`, the hooks, the CLAUDE.md
  block, a missing map. Extension 0.39 restarts Synthra by itself for them
  and says what it fixed, at most once per problem every 30 minutes. What
  needs you (a new Claude session, a policy, a settings file that won't
  parse) still shows the Repair / Details popup.
- **A restart keeps its port.** The server remembers its last port and
  tries it first, so open Claude chats keep Synthra's tools after a restart.

---

## [0.47.0] (2026-11-03)

### Fixed

- **The primer always fits.** Claude Code 2.1.314 cuts what a PreCompact
  hook prints at 10,000 characters, and on Linux and macOS Synthra's own
  hooks cut the primer at 8,000 bytes, wherever that fell. A busy project's
  primer measured 7,848 bytes, right at the edge. Synthra now keeps it under
  9,000 bytes itself: your memory files come through whole, the "since you
  were last here" summary is shortened by whole lines when it must be, and
  a note says where to find the rest. Run **Synthra: Restart** (or `syn .`)
  so each project gets the updated hooks.
- **Model names written with a dot get their real price.** Behind some LLM
  gateways a model id reads `claude-opus-4.8`; Synthra priced that as Opus 4
  (three times too high) and `claude-haiku-5.5` as Haiku 4.5 (ten times).

---

## [0.46.0] (2026-10-27)

### Fixed

- **The dashboard counts what subagents cost.** Claude Code keeps each
  subagent's work in its own file, which Synthra never read: over 30 days
  on a real machine, $810 of $15,131 (5.4%) never reached the dashboard.
  The Stop hook now tells the server where the session's transcript is,
  and the server reads the subagent files next to it, each new line once.
  Subagent work counts as cost, never as a reply. Run **Synthra: Restart**
  (or `syn .`) so each project gets the new hook.
- **A skill its repo removed is no longer offered as an update.** When an
  author folds skills into one (as `Leonxlnx/taste-skill` did), Capabilities
  called the old ones "moved in its repo" and showed an Update that could
  never change anything, so "6 updates" stayed forever. Synthra now tells
  moved (the repo still has a skill folder of that name) from removed (it
  doesn't): a removed skill has no Update and isn't counted. Your copy keeps
  working. Click **Check for updates** once to refresh the labels. With
  extension 0.38.0, it says "removed from its repo" and what the repo has
  now.
- **Linux and macOS: one broken transcript line no longer loses a reply.**
  The Stop hook now skips just that line.

---

## [0.45.0] (2026-10-15)

### Added

- **Checks before each commit.** Claude Code runs a skill named `verify`
  right before each commit (2.1.286 and later). In a project with documented
  checks and no `verify` skill yet, Synthra now offers one, once, in the
  Learning tab, built from the project's own commands:
  - `package.json` scripts: type check, `check`, lint and tests, in that
    order, with the project's package manager (npm, pnpm, yarn or bun);
  - Python: ruff, mypy and pytest from `pyproject.toml`, or `test_*.py` files
    run with `unittest` (or pytest when a requirements file names it);
  - Rust (`cargo check`, `cargo test`) and Go (`go vet`, `go test`);
  - a Makefile's `check`, `lint` and `test`, when nothing else lists them.

  It always waits for your OK, even with approval off, and it is never
  offered again in that project, whatever you answer. The Curator never
  archives it. Note: a project `verify` skill replaces Claude Code's own
  `/verify` (which starts and drives your app) when you type it.

---

## [0.44.0] (2026-10-15)

### Fixed

- **The dashboard's cost counts 1-hour cache writes right.** Claude Code
  keeps its prompt cache for 1 hour, and a 1-hour cache write costs 2 times
  the input price (Opus 5.5: $8 per million). Synthra priced every cache
  write at the 5-minute rate (1.25 times, $5), so cost read low: on a real
  session, $448 before and $513 now (14% more). The Stop hook now passes the
  1-hour part of the writes, which the transcript already records. Replies
  logged before this version keep the old rate. Run **Synthra: Restart** (or
  `syn .`) so each project gets the new hook.
- **`syn remove` also deletes temp copies of its hook scripts** that an
  interrupted write left in `.claude/hooks`, such as
  `synthra-pre-tool-use.ps1.6552.10.tmp`. Other files there stay.

---

## [0.43.1] (2026-10-11)

### Security

- **The rules section in `graph_read` never follows a link out of the
  project.** In 0.43.0, a cloned repo could ship `src/CLAUDE.md` as a link to
  a secret outside the project (or link its `.claude` folder), and
  `graph_read` put that file's text into Claude's context. Claude Code asks
  before it loads such a file; Synthra now skips it. A `CLAUDE.md` that links
  to `AGENTS.md` in the same project still works. Found by a security review.

---

## [0.43.0] (2026-10-11)

### Fixed

- **Claude now sees a file's rules when it reads through Synthra.** Claude
  Code loads path rules (`.claude/rules` files with `paths:`) and the
  `CLAUDE.md` files in a file's folders only when Claude uses its own Read,
  Write or Edit. Synthra steers Claude to read code with `graph_read`, so
  those rules never loaded: in a live test Claude read a file through
  `graph_read`, saw no rules, and missed that the code broke one. `graph_read`
  now adds a short "Rules for this file" section with the matching rules from
  the project and from your own `~/.claude/rules`, and the `CLAUDE.md` and
  `CLAUDE.local.md` files between the project root and the file. Patterns
  match the way Claude Code matches them (checked live). The section stops at
  2,000 characters and says where to read the rest; `SYN_READ_RULES_CHARS=0`
  turns it off.

---

## [0.42.0] (2026-10-10)

### Added

- **Memory, tracking and reminders in Codex.** `syn codex` now also adds
  three hooks to Codex's global `~/.codex/hooks.json` (other hooks there
  stay as they are):
  - at session start, and again after a compaction, Codex gets the project
    memory, the notes about you and the "since you were last here" summary;
  - shell searches like `rg` are recorded for the dashboard. Codex has no
    Grep or Glob tool, so Synthra never blocks a search there;
  - at the end of each turn, Synthra logs the tokens and how much of your
    Codex limits is used, and adds the memory and skill reminders.

  Run `syn codex` again to add them. Codex runs new hooks only after you
  trust them, once: in a terminal, run `codex`, type `/hooks` and trust
  Synthra's three (the VS Code panel has no `/hooks`). The hook commands stay
  the same in later versions, so Codex won't ask again.
- **Codex on the dashboard.** Codex replies, tokens and limit use show next
  to Claude's, never as spend: a Codex plan is a flat fee, and Synthra has no
  GPT prices.
- **Doctor's Codex line** says whether the hooks are installed.

---

## [0.41.0] (2026-10-10)

### Added

- **Synthra's tools in Codex.** Run `syn codex` once: Codex then starts
  `syn mcp` in each session, and `syn mcp` finds the project's Synthra server
  from the folder Codex runs in. One setup covers every project Synthra has
  mapped. The tools that only read (the map, `find_symbol`, `blast_radius`
  and the others) run without an approval prompt; the ones that write
  (memory, skills) ask first. Synthra's server must be running for the
  project (VS Code with the extension, or `syn .`). `syn codex --remove`
  takes it out. Search stopping and tracking don't run in Codex yet.
- **Doctor has a Codex line.** It shows when Codex uses Synthra's tools, and
  suggests `syn codex` when Codex is installed without it. A Codex session
  never counts as a Claude session.

### Fixed

- **`syn <folder>` no longer creates a folder that isn't there.** Any word
  Synthra didn't know as a command became a new project: `syn codex` on
  0.40.4 made an empty `codex/` folder full of Synthra files, and a typo did
  the same. `syn <folder>`, `syn scan`, `syn serve` and `syn dashboard` now
  stop with a clear message. If you ran `syn codex` before updating, delete
  the `codex` folder it made.

---

## [0.40.4] (2026-10-10)

### Security

- **`git log` no longer runs a repo's signature program.** With
  `log.showSignature` in a repository's own config, `git log` verified a
  signed commit with the repo's `gpg.program`, and Synthra's own log format
  did too (checked with a planted script on a commit carrying a fake
  signature). Every git call Synthra makes now turns signature checks off, and
  the pager. Older than 0.40.2; found by a second security review.
- **Fail closed.** If Synthra can't read a repo's filter list for any reason
  other than the known harmless ones, it now skips that git call instead of
  running it with the filters on.

---

## [0.40.3] (2026-10-10)

### Security

- **Closed the gaps a security review found in 0.40.2's git hardening.**
  - The resume step's `git diff` took its base commit from
    `.synthra-graph/session.json`, a file a cloned repo can ship. A value
    like `--output=<file>` made git write a file. Only a commit id reaches
    git now, after `--end-of-options`. This one was older than 0.40.2.
  - Filter names are now read in git's exact machine format (`-z`), and from
    files the repo's config includes and from its worktree config, so an odd
    name or an `[include]` can't hide a filter. A name that can't be passed
    safely skips git for that repo.
  - `git status` and `git diff` skip submodules, whose own config Synthra
    doesn't read. (A submodule's `fsmonitor` program was already blocked in
    0.40.2.)
  Each case has a test with a hostile repo that proves plain git runs the
  planted program and Synthra's git doesn't.

---

## [0.40.2] (2026-10-10)

### Fixed

- **The dashboard's cost now uses today's prices.** The price list knew no
  5.x model and priced every Opus at Opus 4's $15 / $75 per million tokens.
  Opus 5.5 costs $4 / $20, so a week on Opus 5.5 read about 3.75 times too
  high. Now: Opus 5.5 $4 / $20; Opus 4.5 to 5 $5 / $25; Sonnet 5.5 and 5
  $2 / $10; Haiku 5.5 $0.10 / $0.50, and $0.50 / $2.50 for a request whose
  prompt (with cache reads and writes) is over 100,000 tokens; Fable 5.1 cache
  hits $0.25. Each model is matched by its version, and a new point release
  takes the newest known price of its family. Source: Anthropic's pricing
  page, 2026-10-10.
- **The search gate lets counting searches through.** A Grep asking how many
  lines match (`output_mode: "count"`, or grep's `-c`, which Claude Code
  2.1.295 accepts) was answered with code-map hints instead of a count. File
  lists stay with the map: they are Grep's default and the map's best answer.

### Security

- **Synthra's own git commands can't start a program a repo names.** Synthra
  runs `git status`, `git diff`, `git log`, `git branch` and
  `git rev-parse` in the background. A repository's own `.git/config` (for
  example in a project you got as an archive) could make those start a program:
  a filter, an `fsmonitor` program, an external diff tool. Tested on such a
  repo: plain git ran three of them. Synthra now switches off `core.fsmonitor`,
  the repo's own filters, external diff tools and textconv, and optional index
  writes for these calls. Filters from your global git config, such as Git LFS,
  keep working. Found through Hermes Agent v0.21.6, which fixed the same thing.

---

## [0.40.1] (2026-10-09)

A security fix for the hooks. Run `syn .` (or reopen the project in your editor)
in each project to get the fixed hook scripts.

### Security

- **The hooks now accept a port number only.** Every hook read its server's
  port from `.synthra-graph/mcp_port` and put that text into the URL as it
  was. A port file holding `8081@evil.com`, for example one committed to a repo
  you clone, made the hooks send your prompts, Bash commands and transcript
  paths to that host, and take the primer, hints, gate decisions and Stop
  nudges back from it. All ten hook scripts (PowerShell and bash) now exit
  quietly unless the file holds a number from 1 to 65535, so they can only
  reach `127.0.0.1`. A new test runs every hook against a crafted port file
  and a local spy server: before the fix the spy's text reached Claude, now
  nothing reaches the spy. Thanks to the report that found it.

---

## [0.40.0] (2026-10-07)

Synthra and Claude Code, checked against Claude Code 2.1.292: an honest MCP
handshake, a way to keep the map tools in front of Claude, and a doctor that
checks what Claude really loaded. The IDE extension needs no update.

### Added

- **Keep map tools loaded** (Settings, `SYN_MAP_TOOLS_LOADED=1`). Claude Code
  hides an MCP server's tools until Claude searches for them, and by default
  that hides all of Synthra's: tested on Claude Code 2.1.292, a session could
  call none of them directly, which matches map shares around 1%. With the
  setting on, Synthra registers itself with `alwaysLoad` and only its three map
  tools (`graph_continue`, `graph_read`, `find_symbol`) stay loaded, about
  350 tokens a session; every other tool marks itself
  `_meta['anthropic/alwaysLoad']: false` and stays behind tool search. Off by
  default: turn it on and compare the dashboard's map share.
- **Doctor checks what Claude Code really loaded.** "Claude connection": the
  server records who connected to its tools, so doctor says "Claude Code
  2.1.292 uses Synthra's tools (MCP 2025-11-25, last call 2 min ago)", or warns
  when Claude worked in the project since Synthra started but never connected.
  "Claude Code policy": settings that switch Synthra off (`disableAllHooks`,
  `allowManagedHooksOnly`, `deniedMcpServers`, an `allowedMcpServers` list
  without Synthra, a `managed-mcp.json`), read from your own and your
  organization's settings files. "MCP registration" now checks that
  `.mcp.json` names Synthra at the port it runs on, and no longer warns when
  Synthra is simply stopped (it removes its entry when it stops).

### Fixed

- **The MCP handshake no longer claims versions Synthra doesn't speak.**
  `initialize` echoed whatever protocol version the client asked for. Claude
  Code now speaks 2026-07-28, a stateless revision without `initialize`;
  Synthra speaks the handshake revisions (2025-11-25 and older) and now answers
  with one of those. Claude Code already falls back to 2025-11-25 after its
  `server/discover` probe, so nothing changes for it today.
- **A notification gets 202 Accepted and no body**, as MCP's Streamable HTTP
  transport asks, instead of a JSON-RPC answer with a null id.
- A test keeps every MCP tool description under 1,800 characters: Claude Code
  cuts them at 2,048 (`skill_manage` is the longest, at 1,736).

---

## [0.39.0] (2026-10-07)

One dashboard for all your projects, across the full width of the window.

### Added

- **One dashboard for every project.** Any window's dashboard now shows every
  project Synthra knows, in a list on the left: the ones used this week first,
  each with a dot (works, needs a look, quiet) and its cost, and the older ones
  folded away. It opens on that window's project; **All projects** shows the
  totals (spend, replies, map share, projects that need a look), the health
  table with each project's cost, and cost and code lookups per project. A
  project's page now shows its own lookups, missed chances and cost, with its
  share of all your spend. Click any project, in the list or a table, to open
  it; the address keeps the view, so back and bookmarks work. Closing one
  window never breaks the others' dashboards.
- **The dashboard uses the full width.** No more 1120 px column: the cards
  fill the window in a grid and stack on a narrow one.
- `GET /overview` takes `project=<path>`, only for a project in
  `~/.synthra/projects.json`, and returns `home`, `this_project` and
  `projects`.

### Fixed

- **The "New skills wait for my OK" setting says what it covers.** Turned off,
  it lets the skills Synthra writes go live at once; a change to a skill you
  wrote yourself, or to a skill's scripts, has always waited for your OK. The
  setting, the Learning tab and the docs now say so.

---

## [0.38.1] (2026-10-04)

### Fixed

- **Check for updates when GitHub's hourly limit is used up.** GitHub answers
  60 checks an hour without a login. Past that, Synthra now asks the GitHub CLI
  (`gh api`) when you are logged in to it, as `npx skills` does: 5,000 checks
  an hour, and Synthra never sees the token. Without `gh`, it stops asking
  after the first refusal.
- **A failed check no longer says "Everything is up to date"**, and no longer
  clears the updates the last check found: a repo that can't be checked keeps
  its last results.
- **One line per reason.** The same error for seven repos is now one sentence
  that names the seven repos, with the time the limit ends.

---

## [0.38.0] (2026-10-04)

Keep the skills you installed with `npx skills` up to date, from the IDE, and
see them grouped by the repo they came from.

### Added

- **Updates for installed skills.** **Check for updates** in the IDE's
  Capabilities tab compares each skill installed with `npx skills` against its
  GitHub repo, the way `npx skills check` does: one tree request per repo, the
  folder hash in `~/.agents/.skill-lock.json` against GitHub's. **See changes**
  opens VS Code's diff of your `SKILL.md` against the new one, names the other
  files the update adds, changes or removes, and warns when you changed the
  skill yourself (Windows line endings don't count as a change). **Update** runs
  `npx -y skills update <names> -g -y` in a terminal, for one skill or a whole
  repo, so the installer stays the only one that writes what it installed.
  **Don't update** keeps a skill at its version. A skill whose folder moved in
  its repo says so. Skills not in the lock file (yours, Synthra's, or copied by
  hand) are never touched. New routes: `POST /skills/updates/check`,
  `GET /skills/update-diff`, `POST /skills/hold`, `POST /skills/update-command`;
  new `/panels` skill fields `updatable`, `update`, `held`, and
  `capabilities.updates`.
- **Skills grouped by the repo they came from.** In the Capabilities tab, each
  GitHub repo you installed skills from is a section you can fold, with its
  update count, a **GitHub** link and an **Update** button. The sidebar gets a
  folder per repo too.

---

## [0.37.0] (2026-10-04)

Take your skills and notes to a new computer. One file holds what lives on
this machine only; restore merges it in and never overwrites.

### Added

- **Backup and restore, for a new device.** `syn backup [file]` (or **Back
  up...** in the IDE's Settings tab) saves what lives on this machine only to
  one JSON file: the skills for every project that you or Synthra wrote, with
  their support files (a linked skill as a plain copy), `USER.md`, settings,
  favorites, use counts, the archive, and the skill history with the texts its
  diffs show. Installed skills (`npx skills`) go in as a list. `syn restore
  <file>` (or **Restore from backup...**) merges it in and never overwrites: a
  skill that isn't here is added, one that differs waits in the Learning tab,
  the notes about you are combined without duplicates, favorites, history and
  the archive are joined, a setting already set here stays, and paths under
  the old home folder move to the new one, across Windows, macOS and Linux.
  **Reinstall** runs `npx skills add <source> -g -s <name>` for each missing
  installed skill in a terminal. Restoring twice adds nothing twice. A damaged
  or edited file can't write outside the skill folders, and its history can't
  make Restore in the Learning tab move any other folder. New routes:
  `GET /backup` and `POST /restore`.

---

## [0.36.0] (2026-10-03)

Fewer, broader skills, and your hands on them. Claude now improves the skill
it used (or adds a `references/` file to it) before it writes a new one, may
improve your own skills too (always with your OK), and the IDE gets a menu on
every skill: open, edit, star, merge, delete. Run `syn .` once in each
project, or reopen it in the editor, to get the new CLAUDE.md block.

### Changed

- **Broad skills: update first, create last.** Synthra wrote one narrow skill
  per hard task ("rail-travelling-light", "holographic-tilt-badge") because its
  reminder asked whether the work took "several steps or tries". The skill
  reminder, the `skill_manage` description and the CLAUDE.md block (policy
  v12) now give the order Hermes Agent uses: patch the skill used for the
  task, then an existing skill for the same kind of work, then add a topical
  `references/<topic>.md` to it, and only then create a skill named for the
  kind of work. Lessons, not stories; a short list of what not to save; facts
  about one client go to `.synthra/MEMORY.md`, never a global skill. A create
  must say which skills were checked. The reminder now comes after 25 tool
  calls, not 15, and "No skill to save" is a normal answer.

### Added

- **Skills are folders.** `skill_manage` writes and removes support files
  under `references/`, `templates/` and `scripts/` (text only, 40,000
  characters each, 30 per skill, never out of the skill's folder), and `view`
  and `patch` take `file_path`. A change to a script always waits for your OK.
- **Claude may improve your own skills.** A patch or a support file, never a
  rewrite; written byte for byte, never marked as Synthra's; and every change
  waits for your OK, even with approval off. Skills listed in an
  `npx skills` lock file stay read-only.
- **One waiting change per file.** A second change to a file folds into the
  one that waits, and one that undoes it drops it.
- **Delete a skill from the IDE** (`POST /skills/delete`): it moves to the
  archive at once, so Restore brings it back. A linked skill moves as a link
  and never empties the folder it points at.
- **Merge narrow skills into one.** `skill_manage` action `archive` with
  `absorbed_into` archives a skill once a broader one holds it, and
  `POST /skills/answer-group` approves or rejects a whole merge: the umbrella
  first, then its files, then the archives, and nothing at all if any part
  changed meanwhile.
- **Favorites** take the place of pins: any skill can be one, plugin skills
  too, and a favorite Synthra wrote is never archived by the Curator. Your
  pins carry over as favorites.
- `/panels` skill rows say who wrote a skill, whether it is installed,
  linked, a favorite or unused, how often it was used, and its support files.
  Uses are now counted for your own skills too.

### Fixed

- **The activity watcher watched the folders it meant to skip.** Its ignore
  list was glob patterns, which chokidar 4 and later no longer read, so it
  watched `.git`, `.claude`, `.synthra` and `node_modules` too. On Windows a
  watched folder can't be renamed, so archiving a project skill failed with
  EPERM while Synthra ran. It now checks each folder name.

---

## [0.35.0] (2026-10-02)

One set of rules for every AI tool. The rules starter moves from `CLAUDE.md`
to `AGENTS.md`, which Codex, Cursor, Copilot and Gemini CLI read, and
Synthra's `CLAUDE.md` block now imports `AGENTS.md`, so Claude Code reads the
same rules. Run `syn .` once (or reopen the folder in the editor) to move an
existing project over. Your own text stays where it is.

### Changed

- **The project's rules live in AGENTS.md, for every AI tool.** A new
  project's `AGENTS.md` now starts with the rules starter (Build & test,
  Conventions, Key decisions, Gotchas) that `CLAUDE.md` used to carry, so
  Codex, Cursor, Copilot and Gemini CLI read the same rules as Claude. A new
  `CLAUDE.md` holds a short note and Synthra's block.
- **Claude Code reads those rules through an import.** Claude Code reads
  `AGENTS.md` by itself only when a project has no `CLAUDE.md`, and Synthra
  always writes one. So the policy block (now v11) opens with an `@AGENTS.md`
  line, the setup Claude Code's docs recommend. It works on every Claude Code
  version and every "Project instructions" setting, and Claude Code never
  loads the file twice. When `CLAUDE.md` is a symlink to `AGENTS.md`, the line
  is left out so the file does not import itself.
- **Existing projects move over by themselves on the next `syn .`.** A
  `CLAUDE.md` that still holds the old starter untouched gets the short note
  instead, and the starter goes to `AGENTS.md`. Rules you wrote in `CLAUDE.md`
  stay where they are, and then `AGENTS.md` gets no second, empty starter.
  `syn remove` knows the old and the new files, and still deletes only what
  Synthra wrote.
- The `/init` tip is gone from the starter: `/init` writes `CLAUDE.md`, not
  `AGENTS.md`.

---

## [0.34.0] (2026-10-02)

Synthra checks on itself. The 0.33 hooks lost the project as soon as Claude
moved into a subfolder, and nothing said so: no replies were logged, no
search was stopped, no reminder came. That is fixed, two guards now make a
hook loop impossible, and the dashboard is a report card that would have
caught it on day one: is Synthra working in each project (with a **Fix hooks**
button), is it helping, what Claude learned and remembers, and what the work
cost. Run `syn .` once in each project, or reopen it in the editor, to get the
new hooks.

### Fixed

- **Hooks stopped working once Claude moved into a subfolder.** Every hook
  looked for Synthra in the shell's current folder, so after a `cd` into, say,
  `Website Overhaul/pages`, each one found nothing and quietly gave up: no
  replies logged on the dashboard, no search stopping, no memory or skill
  nudges, no primer after a compact. The hooks now use Claude Code's
  `CLAUDE_PROJECT_DIR`, the project root. Run `syn .` (or reopen the folder in
  the IDE) once per project to get the new hooks.
- **Two guards so a hook can never keep Claude busy in a loop.** The memory
  and skill reminders already skipped the step Claude takes because of a
  reminder, but only when Claude Code marks it (`stop_hook_active`). Now the
  stop right after a reminder is never reminded, marker or not. And search
  stopping now stops each Grep or Glob search only once: asked again within 10
  minutes, the same search goes through, so a Claude that keeps retrying
  can't keep paying for the same hint.

### Changed

- **The dashboard is a report card.** One page, for this week or this month,
  that answers five questions in plain words:
  - *Is it working?* When each hook last ran in each project, and whether its
    hook scripts are current. A stopped hook gets a reason and a **Fix hooks**
    button, which rewrites that project's hooks (`POST /repair`, only for a
    project this machine already runs Synthra in).
  - *Is it helping?* How Claude found code (Synthra's map, whole files, or a
    search), week by week, and the terminal searches the map could have
    answered.
  - *Learning:* skills live, waiting, stale and archived, the most and never
    used, and reminders against the skills that followed.
  - *Memory:* how full MEMORY.md and USER.md are, out-of-date session notes,
    and reminders against the saves that followed.
  - *Cost:* spend at API prices against the last period, the model mix, the
    most expensive replies.

  Gone: the Arsenal and Commands pages (the extension shows skills, agents and
  tools) with the Arsenal's favorites, the side bar, and the cards only
  Synthra's developers could read (the number strip, the Moat, the Dispatcher,
  hot files, the savings estimate, the full replies table). The dashboard
  server drops `/arsenal`, `/arsenal/item` and `/favorites`, and adds
  `/overview` and `/repair`.
- **New records for the report card.** Each project's server notes when each
  hook last reached it (`.synthra-graph/heartbeat.json`, written at most every
  30 seconds) and logs each reminder (`nudge_log.jsonl`). The Stop hook sends
  the reply's Read calls with its token counts.
- **The README is rewritten** for how Synthra is used now: the editor extension
  first, then the terminal; the Learning, Memory and Settings features; Linux
  tested like Windows; and an honest note that search stopping rarely fires
  when Claude searches through Bash.

### Added (extension 0.33.2)

- **A Changelog tab.** The extension now ships `extension/CHANGELOG.md`, a
  short list of changes in plain words, so VS Code, the Marketplace and Open
  VSX show it next to Details.

### Added (extension 0.33.1)

- **Install Synthra in one click.** The extension is only the window (the
  engine is the `syn` command from npm), so a new user used to hit "syn not
  found" and had to install it by hand. Now a missing `syn` shows an
  **Install Synthra** button (a popup, the sidebar, and the
  **Synthra: Install Synthra** command). It runs the npm install with a
  progress bar, then starts Synthra in a project that already uses it, or
  offers to set up the open folder. Without Node.js it says so and links to
  nodejs.org; a permissions error offers the command in a terminal.
- **A store page for users**, with screenshots, written like a product page.
  The technical notes moved to `docs/EXTENSION.md`.

### Changed (extension 0.33.1)

- The skill nudge has an on/off switch in Settings, like the memory nudge.

---

## [0.33.0] — 2026-10-02

Synthra learns. This release brings Hermes Agent's learning loop to Claude
Code — without a chat, a model layer or a gateway; Claude stays the brain.
Each project gets a knowledge base any AI can read (`.synthra/MEMORY.md`,
`~/.synthra/USER.md`, and an `AGENTS.md` block for Codex, Cursor, Copilot and
others); Claude writes and improves its own skills, each one waiting for your
OK; a weekly Curator keeps them few and current; and the IDE extension (now
0.33.0) shows all of it in a sidebar and a large panel with Learning, Memory,
Capabilities, Agents and Settings tabs. Run `syn .` once in each project to
pick up the new hooks, the CLAUDE.md block (v10) and AGENTS.md.

### Added

- **Each project gets a knowledge base any AI can use, not only Claude.**
  - `.synthra/MEMORY.md` holds what every AI should know about the project:
    conventions, gotchas, how to build and run it. It is git-tracked, so the
    team shares it and each project keeps its own.
  - `~/.synthra/USER.md` holds what AIs should know about you. It lives in
    your home folder, never in a repo, and every project reads it.
  - Both are plain Markdown bullets with a size limit (3,500 and 2,000
    characters, as Hermes keeps its own small). A full file gets merged
    instead of growing stale.
  - Both load at the start of every Claude session.
  - `syn .` adds a block to `AGENTS.md` (created if missing) that points
    Codex, Cursor, Copilot, Gemini CLI and other tools at the same files,
    and at your skills.

- **The `memory` MCP tool** reads and changes the two files: add, replace or
  remove entries, several at once to consolidate. It refuses to grow a file
  past its limit, and refuses anything that looks like a key, token or
  password.

- **The memory nudge.** Every 10 Claude replies without a change to either
  file, the Stop hook keeps Claude for one more step and asks whether
  anything from the conversation is worth keeping — Hermes' memory nudge, in
  the same chat. `SYN_MEMORY_NUDGE_EVERY=0` turns it off.

- **The sidebar and the large panel show both files first**, with how full
  each one is.

- **Claude writes and improves its own skills — Hermes' learning, for Claude
  Code.** The new `skill_manage` MCP tool saves a repeatable workflow as a
  real Claude Code skill: in `.claude/skills/` for steps that only make sense
  in this repo (shared in git), or `~/.claude/skills/` for ones reusable in
  every project (recording the project it was learned in). Claude Code loads
  them by itself, with no restart.
  - Synthra changes only the skills it wrote (each is marked in its
    frontmatter), and only after the AI has viewed it.
  - By default every new or changed skill **waits for your OK** in the new
    Learning tab and sidebar panel, with a diff, the AI's reason, and Approve
    and Reject buttons. A proposal whose skill changed in the meantime can't
    be approved by mistake.
  - Every change is recorded in `~/.synthra/skills/`, so Learning lists the
    last 30 days, each one viewable as a diff.
  - The number on the Synthra icon counts the skills waiting for you.
  - "New skills wait for my OK" can be turned off in Settings.
  - `syn .` creates `.claude/skills/` so the first skill shows up without a
    `/reload-skills`.

- **The skill nudge.** After 15 tool calls without a skill saved, the Stop
  hook asks Claude — in the same chat — whether the work was a repeatable
  workflow worth saving. When the memory nudge is due too, it is one
  question. `SYN_SKILL_NUDGE_EVERY` (or Settings) changes it; 0 turns it off.

- **The Curator** tidies the skills Synthra wrote, once a week: unused for 14
  days → stale, unused for 30 → archived (waiting for your OK, when that is
  on). Nothing is deleted: a project skill's archive is
  `.synthra/skills-archive/`, so the team keeps it in git, and any archived
  skill can be restored. Pinned skills are never touched, and a skill Synthra
  has never seen used — a teammate's, from git — starts its clock when the
  Curator first sees it. Use is counted when Claude loads a skill (the
  PreToolUse hook now also matches `Skill`, observe-only). The Learning tab
  shows its last and next run, the stale and archived skills, and a Run now
  button.

- **A Settings tab** in the large panel (and a ⚙ on the sidebar) for the
  memory nudge (on or off, every how many replies), the two memory limits,
  and the Dispatcher's in-chat hints. They are saved in
  `~/.synthra/settings.json`, so they apply to every project and work from a
  terminal too. An environment variable still wins, and the tab shows the
  setting as locked when one does. Changing a limit rewrites the AGENTS.md
  block at once.

- **The IDE extension has a sidebar: Memory, Capabilities, Agents.** Click the
  Synthra icon in the activity bar to browse what Synthra knows about the
  project, the way Hermes Studio shows Hermes:
  - **Memory:** this branch's notes, grouped as current task, blockers, next
    steps, decisions and facts, with a ⚠ on a note whose file changed since it
    was saved. A click opens the file the note is about.
  - **Capabilities:** skills, agents, MCP servers and plugins, grouped by where
    they come from. A click opens the skill or agent file.
  - **Agents:** the helper agents Claude started in the last 7 days, and which
    ones it uses most.

  The panels refresh when the files behind them change. They read a new
  server route, `GET /panels`, so they need the 0.33 CLI; an older `syn` gets a
  message saying so.

- **The same content opens large, in an editor tab.** The Synthra button in
  the editor title bar (or **Synthra: Open panel**) shows Memory, Capabilities
  and Agents as tabs, laid out like Hermes Studio's panel tabs but without a
  chat: a summary card per tab, a filter on Memory and Capabilities, full note
  text with the files it names and a ⚠ line when they changed. It renders what
  the sidebar already read, so it costs no extra request; a click can only open
  a file the extension offered.

- **Skills synced from your claude.ai account now show up.** They live one
  level deeper than personal skills (`~/.claude/skills/synced/<bucket>/`), so
  the Arsenal, the Dispatcher and the new sidebar all missed them — 13 skills
  on the machine where this was found. They are listed the way Claude Code
  names them, under `anthropic-skills`.

- **The Stop hook records each helper agent's task name** (the Task/Agent
  call's `description`), so the Agents panel can say what a helper was for,
  not only which agent it was.

### Changed

- **CLAUDE.md policy block v10** adds a "Memory files" section telling Claude
  when to use `memory` versus `context_remember`.
- **CLAUDE.md and AGENTS.md are written through a symlink** when one links
  to the other, instead of replacing the link with a plain file.

### Fixed

- **The MCP server told Claude Code it was version `0.0.1`.** The `initialize`
  handshake's `serverInfo` carried a literal from the first commit, never
  updated — the same stale value `GET /` reported until 0.32.0. It now reads
  the version from `package.json` at build time, as the CLI and dashboard do.

### Fixed (extension 0.31.1)

- **Synthra: Show health could show a result from before the problem.** It
  replayed the last poll, which may be minutes old — found in the first real
  run, when a deliberately broken `mcp_port` still listed "all good". Opening
  the list now runs a fresh check first (one local HTTP call), and the title
  says when it checked.

- **One ignored health warning stopped all later health checks.** The popup's
  promise only settles when the user clicks or dismisses it, and a toast that
  auto-hides into the notification centre may never settle. The first check
  awaited it, and the poll timer and the update check were chained after the
  first check — so neither started. The popup is no longer awaited.

---

## [0.32.0] — 2026-09-23

### Added

- **The IDE extension now shows whether Synthra is healthy, not just whether it
  is running.** The status-bar item turns yellow or red when a doctor check
  fails, lists the problems on hover, and a click opens every check with a
  **Repair** button.

  Every serious Synthra failure so far has been silent. 0.31.1's duplicate hooks
  sat in one project at seven copies apiece; a dead `mcp_port` turns every hook
  into a no-op; 0.27.0's CRLF hook scripts broke bash outright. `syn doctor`
  could see most of it, but nobody runs doctor without a reason — so now the
  extension runs it: once at start, every 5 minutes (`synthra.healthCheckMinutes`),
  and again when you come back to the window.

  **Repair** restarts Synthra. A managed start *is* `syn .` — it reinstalls hooks,
  refreshes the policy block and re-registers MCP — which is the remedy nearly
  every doctor warning names.

  A popup fires only for a problem set you haven't been shown yet, remembered per
  workspace. A warning you can't act on right now (no `claude` on PATH, say)
  would otherwise toast on every window open, and a toast that always fires is
  one that gets ignored the time it matters. The status bar tells the truth
  either way.

- **`GET /doctor`** on the MCP server — `syn doctor`'s checks as JSON, plus the
  server's version and its worst status. This is what the extension polls.
  `?env=1` adds the checks that spawn processes (Node, jq, `claude --version`);
  the extension asks for those once, not per poll, since `claude --version`
  alone is a Node cold start.

  From inside the server the `MCP server` check changes meaning. Probing our own
  `/health` would prove only that we are answering, which we are. So it checks
  what the hooks will actually do instead: if `mcp_port` is missing or names a
  different port, every hook in the project is talking to someone else while
  this server looks healthy — and that is now a **fail**.

- **The extension offers updates.** It starts `syn` with no terminal and
  `SYN_NO_UPDATE_CHECK=1`, so the CLI's `Update now? [y/N]` prompt could never
  appear under it: anyone who opened projects only from the editor was never
  told a new version existed. The extension now checks npm itself, once per
  window, in the background after the server is up — never on the startup path.

  It compares **three** versions, not two: what npm has, what `syn --version`
  says is on disk, and what the live server reports. The third is what makes
  several windows behave. Update from one, and the others still run the old
  code in memory; compared with npm alone they would offer an install that is
  already done, forever. Compared with the disk, they offer what actually helps
  — *Restart*.

  **Update** stops the server (on Windows a running process can hold files npm
  needs to replace), runs `npm install -g @jefuriiij/synthra@latest` with its
  output in the Synthra log, and starts it again. If npm fails — usually a
  permissions problem on macOS/Linux — a button runs the same command in a
  terminal. *Skip this version* is remembered across windows; **Synthra: Check
  for updates** ignores it. Off with `synthra.checkForUpdates`.

- **`version` in the `[syn:ready]` line**, and in `syn serve`'s owner record.

- Extension **0.31.0**: new commands *Show health*, *Repair*, *Check for
  updates*; new settings `synthra.healthCheckMinutes` and
  `synthra.checkForUpdates`. With a CLI older than 0.32 there is no `/doctor`:
  the extension notices the 404 and turns the health light off. The update
  check keeps working — it needs only `syn --version` and npm — which is the
  point: an old CLI is exactly the one that should be told to update.

### Fixed

- **Two servers starting at the same moment could leave one project's hooks
  talking to the other project's server.** `reserveFreePort()` holds its probe
  socket, but has to let go of it for the real listen, and in that gap another
  server can take the port. Nothing waited for the listen to succeed: the
  `EADDRINUSE` arrived later as an uncaught error, while `mcp_port` had already
  been written naming a port that someone else now answered on. Every hook in
  the project then read and wrote another project's state — silently.

  Starting several at once is ordinary, and the IDE extension makes it more so:
  an editor restoring three windows starts three servers together. The server
  now waits until the port is really bound before writing `mcp_port`, and a lost
  race simply moves on to the next free port. This is also the case 0.32's
  health light shows in red, from the other side.

  Found by the release audit as a one-off test failure (`EADDRINUSE`) that would
  not reproduce — the kind of flake that is really a product race.

- **`GET /` reported version `0.0.1`** — a literal from the first commit, never
  updated. It now reports the running version.

---

## [0.31.1] — 2026-09-23

### Fixed

- **Every hook could be registered several times over, so each one fired several
  times per event.** The visible symptom was the dashboard's *Recent decisions*
  showing every prompt twice — and those rows were honest: `route_log.jsonl`
  really did hold two identical entries, to the millisecond. The quiet half was
  worse. `PreToolUse` doubled too, so every `Grep`, `Glob` and `Bash` call went
  through the Moat as many times as there were copies, as did every CONTEXT.md
  refresh on `Stop` and every prime on `SessionStart`.

  `syn .` is meant to be idempotent: it strips its own hook entries from
  `.claude/settings.local.json`, then writes one fresh set. It recognized those
  entries by a `meta: "synthra-hook=true"` key it stamped on each one. But Claude
  Code owns that file too, and a rewrite drops keys outside its own hook schema —
  `meta` among them. A marker-less entry read as somebody else's hook, so it was
  preserved, and a second copy was appended beside it. Every later run that found
  a stripped marker added another.

  Entries are now matched on the script path inside the command
  (`.claude/hooks/synthra-*.ps1|sh`), case-insensitively — a string we write and
  nothing else rewrites. `meta` is still stamped, as a second signal for an entry
  whose path was hand-edited.

  This was never a legacy problem. Every version since 0.1.1 stamped the marker,
  so a marker-less entry is not an old install — it is one Claude Code has
  rewritten, which can happen to any install of any version, however fresh.

  It repairs itself: the next `syn .` in a project removes every copy and
  registers one. Verified against 14 real projects — one of them carrying
  **seven** copies of every hook — with foreign hooks and permissions untouched.

- **`syn doctor` reported "no Synthra hooks — run `syn .`" while the hooks were
  installed and firing**, and `syn remove`'s confirmation prompt left hooks off
  the list of things it was about to delete. Both detected our entries by the
  same `meta` marker, so both went blind in exactly the case above. They now use
  the shared path match. (`syn remove` always *removed* them correctly — it calls
  `stripOurHooks` unconditionally; only its printed summary was wrong.)

---

## [0.31.0] — 2026-09-19

### Changed

- **The `/data` payload dropped from 483 KB to 172 KB (-64%), and a poll that
  finds nothing new now costs 8 ms instead of 45 ms.**

  Two separate problems, both measured on a real 14-project install before and
  after.

  `/data` carried 500 rows of each `recent_*` array — together ~96% of the
  payload, re-sent every 10 seconds. Most of it was unreachable: `Moat.svelte`
  slices gates to 50 and bash to 12, `Dispatcher.svelte` slices routes to 50.
  Those three feeds now send 60.

  `recent_turns` deliberately still sends 500. It is *paginated* by
  `RecentTurns.svelte` at 25 rows a page, so all 500 rows are reachable — 20
  pages of real history. Cutting it to match the others would have silently
  thrown away 17 of them. `SYN_DASHBOARD_RECENT_N` still overrides both.

  Separately, every poll re-read and re-parsed every log of every registered
  project, on an interval, whether or not anything had changed. The logs are now
  fingerprinted on size+mtime — `stat` only, no content read — and an unchanged
  fingerprint serves the previous payload. A log *appearing* (a project's first
  gate block creates `gate_log.jsonl`) counts as a change, so a new feature's
  first event is never hidden behind a stale cache.

### Fixed

- **The dashboard listed the active project twice, counting its logs twice in
  every global total.** 0.30.2 stopped the registry *file* holding one root
  under two spellings, but the dashboard merges the active project into that
  list separately and still compared raw path strings. Since the editor
  extension host passes a lowercased drive letter and a shell passes an
  uppercase one, the duplicate came straight back on the next poll. Now uses the
  same `sameRoot()` as the registry.

- **`activity.jsonl` grew without bound while nothing read it.** At 3.4 MB
  across 13 projects in 113 days it was the largest file Synthra writes, behind
  a comment promising audit tooling that never arrived — `recent_activity` is
  served entirely from the 100-event in-memory ring, and `/data` never opens the
  file. Now capped at 512 KB, truncated to its recent half on a newline boundary
  so no partial JSON line is ever left behind. A single line longer than the
  window has no safe cut point and is left intact rather than corrupted.
  `SYN_ACTIVITY_LOG_MAX_BYTES` overrides; `0` disables.

---

## [0.30.2] — 2026-09-19

### Fixed

- **The same project could register twice, and every global total counted it
  twice.** The project registry matched on an exact path string, but Windows
  hands the same directory over spelled differently depending on who launched
  Synthra: a shell gives `C:\…`, an editor's extension host gives `c:\…`. Both
  resolve to one `.synthra-graph/`, so the dashboard read those logs twice —
  visible as the same project listed twice in the Projects card, with every
  global figure inflated.

  The ownership check already normalized paths for exactly this reason; the
  registry just wasn't using it. `normalizeRoot`/`sameRoot` now live in
  `shared/paths.ts` and both call sites share them, so they can't drift apart on
  what counts as the same project.

  `recordProject` also merges any duplicate pairs already on disk (keeping the
  earliest `first_seen` and the latest `last_seen`), `listProjects` dedupes on
  read so the dashboard is correct before any write happens, and `forgetProject`
  matches the same way — `syn remove` previously couldn't delete an entry
  recorded under a different spelling.

---

## [0.30.1] — 2026-09-19

### Fixed

- **The dashboard rendered nothing but skeletons once your logs got busy.** Every
  card stayed a grey placeholder while the sidebar showed a live clock — so the
  data was arriving fine, and the failure looked like a loading bug rather than a
  crash.

  It was `each_key_duplicate`: four `{#each}` blocks keyed their rows on
  `ts + query` (or `ts + prompt`), and Svelte 5 throws when a keyed each sees the
  same key twice. That kills the whole component subtree mid-render, which is why
  the sidebar — rendered before it — survived and the entire overview did not.

  Duplicate keys are not exotic here: one Grep is recorded by the gate *and* the
  Bash observer inside the same millisecond, so two entries legitimately share a
  timestamp and a query. On a real log this was 220 collisions in
  `recent_gates`, 111 in `recent_bash`, 110 in `recent_routes`. The lists are
  append-ordered slices, so they are now keyed by `ts + index` — unique by
  construction, no matter how dense the logs get.

  Nothing in the backend was wrong: `/data` was answering 200 with 499 KB in
  49 ms the whole time.

---

## [0.30.0] — 2026-09-19

### Added

- **IDE extension — Synthra starts itself when you open a project.** No more
  typing `syn .` in every window. A status-bar item shows the live symbol count,
  opens the dashboard on click, and reports the MCP port and graph stats on
  hover. Commands: start / stop / restart / open dashboard / show log / run
  doctor. Built from `extension/`, packaged as a `.vsix`.

  It uses stock VS Code APIs only, so one build installs into **VS Code,
  Antigravity, Cursor, Windsurf and VSCodium** — the AI-IDE forks all install
  from Open VSX, and anything Microsoft-specific would work in one editor and
  silently fail in the others.

  Auto-start only fires in folders Synthra already knows (`.synthra-graph/` or
  `.synthra/` present). Bootstrapping on every folder open would append
  `.gitignore` entries, a `CLAUDE.md` policy block and `.claude/` hooks into
  repos you never opted in — so a new project needs the explicit
  **Synthra: Start for this project** command once.

- **`syn . --managed`** — run under a supervising process. Emits one
  machine-readable `[syn:ready] {…}` line (port, dashboard URL, registration
  state, graph counts) so a parent doesn't have to re-derive any of it from
  `.synthra-graph/`, and shuts down cleanly when the parent closes stdin.

  stdin EOF rather than a signal, because there is no portable signal that runs
  our cleanup: on Windows Node has no real POSIX signals, so `kill()` becomes
  TerminateProcess and the `finally` that unregisters MCP and releases
  `mcp_port` / `mcp_owner.json` never runs. That leaves a port file naming a
  dead port — and since every hook script ends in `catch { exit 0 }`, the Moat
  and the CONTEXT.md refresh would stop working *silently*, with nothing logged
  anywhere. Opt-in, so an interactive `syn .` is unaffected.

### Fixed

- **`graph_continue` ignored its own token budget.** The pack budget knob was
  read from the environment into config and then never passed to the packer, so
  `pack()` fell through to its own hardcoded default. Both constants were 4000,
  which is exactly why nobody noticed: setting the variable changed nothing, and
  the output looked correct. It now reaches both pack entry points
  (`graph_continue` and `POST /pack`), and the default lives in one exported
  constant instead of two independent literals that could drift.
- **The knob is now named for what it measures.** `SYN_HARD_MAX_READ_CHARS` said
  CHARS while its documented meaning, its default, and its only consumer were all
  TOKENS. It is now `SYN_PACK_BUDGET_TOKENS`; the old name is still honored as a
  fallback, so an existing export keeps working.

### Changed

- **`calls` edges are now resolved using the caller's imports.** Cross-file
  callee resolution previously required a repo-wide unique name and dropped the
  edge otherwise — so a call to a name defined in several files was thrown away
  even when the calling file imported exactly one of them. Those imports were
  already being resolved for the `imports` edges and then discarded. Resolution
  order is now: same-file symbol → the unique *imported* definer → the unique
  repo-wide definer. Ambiguous after all three is still skipped rather than
  guessed, and a file that imports none of the candidates no longer falls back to
  the repo-wide guess. `blast_radius`, `call_path` and `graph_read`'s dependency
  footer all read these edges, so all three get more complete at once.
- **`SCHEMA_VERSION` → 3.** Stored v2 graphs auto-rescan on load, as designed.

### Removed

- **`FileNode.summary`.** Three regexes ran over every file's full text on every
  scan to populate a field that nothing has ever read. Dropping it removes work
  from the hot scan path and bytes from `info_graph.json`.
- **Three config knobs that were never read:** `SYN_TURN_READ_BUDGET_CHARS`,
  `SYN_FALLBACK_MAX_CALLS_PER_TURN`, `SYN_RETRIEVE_CACHE_TTL_SEC`. They parsed
  into `SynthraConfig` and no code consumed them. A documented knob that silently
  does nothing is worse than an undocumented one.

---

## [0.29.0] — 2026-09-16

### Added

- **Skills installed with the `npx skills` CLI now group under the repo they came
  from** in the Arsenal, the same way plugin skills group under their plugin. That
  CLI copies a skill into `.claude/skills` with no symlink and no marker, so the
  dashboard used to list every one as a plain personal skill with nothing to say
  where it came from. Synthra now reads the CLI's lock file
  (`.agents/.skill-lock.json`) and labels each skill with its source repo — e.g.
  `emilkowalski/skills`, `flutter/skills`. The project lock labels project skills
  and your home lock labels personal ones, never crossed.

  These stay real standalone skills: the invoke string is still `/<name>`, and they
  remain visible to the Dispatcher. A command pack like impeccable keeps its own
  grouping even if it also appears in the lock. A missing or unreadable lock file
  changes nothing. Skills the lock lists but that are no longer on disk are not
  shown — the dashboard reflects what is actually installed.

---

## [0.28.0] — 2026-08-28

Synthra worked well on code and badly on markup, and the reason turned out to be
one missing line rather than a missing feature.

### Fixed

- **HTML files were never parsed at all.** `.html` and `.hubl` were absent from the
  list of extensions the scanner hands to a parser, so every markup file scanned to
  **zero symbols** - including HubSpot templates, whose HubL macro/block extraction
  shipped back in v0.1.21 and has been dead code ever since. The unit tests never
  caught it because they call the parser directly and skip that filter; there is now
  a test that scans a real project end to end.

  Two things followed from that, both reported across six dogfood sessions: a search
  for a CSS class in a file you already had open would be blocked and then redirected
  to whatever vendored JavaScript happened to rank for the token, and `graph_read`
  could not slice a markup file at all, so every edit round on a long page meant
  reading the whole thing.

### Added

- **Plain HTML now has symbols.** A page is indexed in three passes: `<section>` and
  any element with an `id` become landmarks you can slice, every CSS rule in a
  `<style>` block becomes a symbol, and inline `<script>` is parsed as JavaScript.
  Both tree-sitter grammars were already bundled, so nothing new is downloaded.

  On a real 3,438-line page this goes from 0 symbols to 490. Searching `bcard` now
  matches the page that defines it, and `graph_read("page.html::hero")` returns that
  one section.

  BEM variants fold together - `.bcard`, `.bcard--feat` and `.bcard--nar` are one
  symbol, and its line range stays on the base rule rather than stretching across
  the `@media` override, so a slice stays small. The signature says how many rules
  exist when there is more than one.

- **Third-party code no longer wins by accident.** Files under `vendor/`,
  `bower_components/` and friends, and bundles named `*.min.js` / `*.bundle.js`, are
  ranked down unless the query names one of their symbols outright - so looking
  *into* a library still works. `lib/` and `assets/` are deliberately not treated as
  vendor markers, since plenty of projects keep their own source there.

---

## [0.27.1] — 2026-08-14

0.27.0 shipped `synthra-pre-tool-use.sh` with CRLF line endings on macOS and Linux.
bash doesn't tolerate that — it fails while *parsing* the file, before any of the
script's logic runs:

```
PreToolUse:Bash hook error: line 7: $'\r': command not found
line 8: set: +: invalid option
line 36: syntax error: unexpected end of file from `if' command on line 30
```

That hook is registered for the `Grep|Glob|Bash` matcher, so the failure took **all
three tools out of the session**. Its `# Always exits 0` contract couldn't save it;
bash died before reaching the code that guarantees it. And because repairing the
file needs Bash, the agent couldn't fix it either — the one failure mode an agent
can't work around.

**You must re-run `syn .` to pick this up.** Unlike the last two releases, updating
the package is not enough: the CR bytes are in the hook file already written into
your project, and only `installHooks()` rewrites it. One `syn .` per affected
project heals it.

### Fixed

- **POSIX hook scripts are now normalized to LF at the moment they're written**, and
  PowerShell hooks to CRLF, instead of trusting the bytes baked into the bundle.
  This is the only defense that holds no matter what state the machine that built
  the release was in, and it repairs an already-broken install rather than just
  avoiding new ones.

  The bug was build-time contamination, not a source bug. Every `.sh` file in git
  was clean the whole time. `.gitattributes` sets `* text=auto eol=lf`, which makes
  git normalize CRLF→LF when it hashes the working tree — so a CRLF file on disk
  hashes *identical* to its LF blob, produces no content diff, and can never be
  committed. esbuild's text loader reads from disk rather than from git, so it
  inlined the CR verbatim. One editor writing CRLF once (VS Code `files.eol`,
  Notepad, a PowerShell rewrite) silently poisons every build from that machine,
  and `git add --renormalize` is a no-op because the index was never wrong.

- **Stale hooks for the other platform are now pruned on install.** `syn .` only
  ever writes the current platform's extension, so upgrading from a version that
  wrote both — or sharing a checkout across platforms — left orphan `.ps1` files in
  `.claude/hooks/` that nothing but `syn remove` cleaned up. They were never
  registered, but they read as live hooks to anyone auditing that directory.

### Added

- **Two build guards, so this class of bug can't ship again.** `prebuild` strips CR
  from the hook sources before esbuild sees them and warns when it has to; `postbuild`
  (also `npm run verify:eol`) extracts every inlined bash body from the built bundle
  and fails if any carries a CR. The check runs against `dist`, not `src` — a
  source-level check passed for 0.27.0 because the source genuinely was clean.

---

## [0.27.0] — 2026-08-09

Synthra runs two unauthenticated HTTP servers on your machine while you work, and
binding them to `127.0.0.1` is not the boundary it feels like. This release closes
that, and finishes the last three items from v0.26's concurrency audit.

Nothing here changes the hook scripts, so **no need to re-run `syn .`** — updating
the package is enough.

### Security

- **Both servers now refuse requests that aren't addressed to localhost.** Previously
  any page open in your browser could be used to reach them. The technique is DNS
  rebinding: an attacker's page re-points its own domain at `127.0.0.1`, then fetches
  its own origin. The browser considers that same-origin, so no CORS applies and the
  response body is readable by the attacker's script. Binding to loopback doesn't
  help — the browser is *on* your machine and makes the request for them.

  This mattered most for the MCP server, where `POST /mcp` exposes `graph_read` — a
  read-any-file-in-the-project primitive with nothing in front of it. The dashboard
  exposed `/report`, `/data`, and the full body of any installed skill or agent via
  `/arsenal/item`.

  The check keys on the `Host` header because browsers forbid page script from
  setting it, so a rebound request always arrives naming the attacker's domain while
  a real one says `127.0.0.1` or `localhost`. `Origin` cannot do this job: a rebound
  request is same-origin, so no `Origin` is sent at all.

  **If you reach Synthra from another device** — a phone on your LAN, a tunnel, a
  container — list the hostname in the new `SYN_ALLOWED_HOSTS` (comma-separated;
  `dev.box` matches any port, `dev.box:8901` pins one). Refused requests return 403
  and name the variable, so the fix is in the error.

### Fixed

- **Registered edits no longer leak between sessions or grow without bound.** The MCP
  server outlives any single Claude session, and the set of files reported via
  `graph_register_edit` was never cleared — so every later session inherited every
  earlier one's edits, which then rode into that session's saved `filesTouched` as
  though they'd just been worked on. Entries are now timestamped and age out on the
  same 24-hour window already used for the human half of that same question, with a
  cap as a backstop.
- **`.gitignore` and `CLAUDE.md` are no longer read and rewritten as separate steps.**
  Both are yours, and an edit landing in the gap was silently dropped. They now go
  through a new text-mode read-modify-write with the same per-path serialization and
  byte-comparison the JSON state files have used since v0.25 — which means every
  write Synthra makes to a file it doesn't own now takes the same safe path.

### Added

- `SYN_ALLOWED_HOSTS` — extra hostnames both servers will answer on, for LAN, tunnel
  and container setups.

---

## [0.26.0] — 2026-08-08

v0.25 stopped Synthra from destroying a file it had misread. This one is about the
other half: **nothing in Synthra knew who owned a project right now.** No lockfile,
no liveness check, no link between a port and the project it serves. Open a second
`syn` on the same repo — or just close one and open it later — and the pieces
started talking past each other, silently.

Nothing here changes the hook scripts, so **you don't need to re-run `syn .`** for
these fixes to take effect. Updating the package is enough.

### Fixed

- **A second `syn` no longer orphans the first.** It used to bind another port,
  overwrite `.synthra-graph/mcp_port`, and leave the original server running —
  still watching your files and writing state — while every hook talked to
  whichever process wrote the port file last. Synthra now checks whether a server
  for this project is already answering and reuses it: `Synthra is already running
  for this project on :8081 — reusing it.`
- **Shutting one instance down no longer unregisters another's MCP server.**
  `claude mcp remove --scope project` targets a single shared entry in `.mcp.json`,
  not one per process, so the first instance to exit deleted the *other's*
  registration. Claude Code lost the `synthra` MCP server mid-session while a
  healthy server was still listening — both `claude mcp` calls exited 0 and nothing
  was logged. The registration is now only removed when it still points at the
  instance that's leaving.
- **A clean exit no longer leaves a port file naming a dead port.** Nothing ever
  removed `mcp_port`, and every hook script ends in `catch { exit 0 }` by design —
  so a stale file didn't produce an error anywhere, it just quietly switched off
  the Moat and stopped `CONTEXT.md` from refreshing. Both the port file and the new
  owner record are now cleared on shutdown, and only ever by their own owner.
- **Synthra won't adopt a port that another project now serves.** Ports are
  machine-global and `mcp_port` outlives the process that wrote it, so a stale file
  could name a port a *different* project's Synthra had since claimed — sending
  this project's `/context-update` into that project's paths and rewriting **its**
  git-tracked `CONTEXT.md`. `/health` now reports which project root it serves, and
  the answer is checked before anything trusts the port.
- **`syn doctor` diagnoses all of the above.** New `MCP server` check: warns
  `stale port file — nothing is listening on :8081, so every hook silently no-ops`,
  and fails outright when the port belongs to another project.
- **`CONTEXT.md` can no longer lose an entry it just saved.** The narrative was
  rendered from a store read taken *before* a concurrent `context_remember` landed,
  and its write won. The entry survived in the store, so the only evidence was a
  git-tracked file quietly missing a line. Rendering now happens inside the store's
  write window.
- **`graph_read` can no longer return the wrong lines.** It captured a file's
  content, awaited, then looked the symbol up again — so an auto-reindex landing in
  between paired old file content with new line numbers and sliced out whatever
  happened to be there. Every handler that spans an await now pins one graph
  generation. Same fix in `graph_continue`, `/pack`, `/gate` and `/prime`, where
  retrieval and rendering could describe two different graphs.
- **A branch switch no longer starts a scan alongside one already running.** Both
  wrote the same graph files, and whichever finished last won — regardless of which
  had seen the newer tree. Branch switches now go through the same non-overlap
  guard as edit-scans. Relatedly, `.git/HEAD` fires two or three times per checkout
  on Windows, and the branch comparison happened after an await, so one switch
  could be detected twice.
- **A permission granted while `syn .` is starting is no longer discarded.**
  Claude Code writes `settings.local.json` on every approval; the hook installer
  read it, merged, and wrote it back as separate steps.
- **The usage-learning store now repairs itself.** It's a cache of an append-only
  log, but it only replayed that log when it was completely *empty* — so a store
  clobbered by an older writer kept some files, passed the check, and served a
  ranking built on partial history indefinitely. It now replays whenever it's
  behind the log, and merges against what's on disk rather than overwriting it.
- **`~/.synthra/last-seen-version.json`** goes through the same safe read-write
  path as every other state file, and never moves backwards.

### Added

- `.synthra-graph/mcp_owner.json` — who owns this project: port, pid, project root,
  start time, version. Only `syn` reads it. `mcp_port` deliberately stays a bare
  integer, because the hook scripts parse it directly and are only rewritten on
  `syn .`.
- `GET /health` now returns `{ ok, project_root, pid, port }` instead of `{ ok }`.

---

## [0.25.0] — 2026-07-29

Audit of every state-file write in Synthra. It found three ways your data could be
destroyed silently, all sharing one mechanism: **a reader that treated a damaged
file as an empty one, and a writer that then saved that emptiness over it.** Being
graceful about a missing file was right; being graceful about a *damaged* file
quietly deleted things.

### Fixed

- **`.claude/settings.local.json` could be rewritten with only Synthra's hooks.**
  If that file didn't parse — a hand edit, a merge-conflict marker, an interrupted
  write by any tool — the hook installer read it as `{}` and saved it back
  containing nothing but its own entries, discarding every permission you'd
  granted and every hook another tool had installed. It now refuses to touch a
  settings file it can't read, sets a copy aside, and tells you which file and why.
  The hook scripts still get written, so fixing the JSON and re-running completes
  the install.
- **A damaged context store could destroy your memory.** `.synthra/` is
  git-tracked, so this got *committed*. A failed parse read as zero entries, which
  then (a) saved a one-entry store over however many were really there and
  (b) rewrote `CONTEXT.md` to say there were none. A damaged store is now set
  aside intact and nothing is written in its place. Separately, an empty store can
  no longer replace a `CONTEXT.md` that has content — the guard is on the outcome,
  so it also covers a deleted store or a mis-resolved branch.
- **`~/.synthra/projects.json` and `favorites.json` had the same shape of bug** —
  one bad read and the next write persisted a single-entry file. Both refuse now.
- **A corrupt graph refused to start Synthra.** `info_graph.json` is ~900 KB and
  was the likeliest file to be caught half-written, and reading it threw a fatal
  *"Run `syn scan` first"*. The graph is rebuilt from your filesystem, so losing it
  costs seconds — Synthra now rescans automatically instead of telling you to run
  the command it could run itself.
- **Two `syn .` runs at the same moment could lose a project** from the registry.
  Each read the file, each added only itself, and one won. Updates are serialized
  and retried against what actually landed.

### Changed

- **Every state file is now written atomically** — to a temp file, then one rename
  — so a crash or a killed process can no longer leave a half-written file behind.
  That's what produced corrupt state in the first place. Covers the graph,
  `CONTEXT.md`, `CLAUDE.md`, `.gitignore`, `settings.local.json`, `.mcp.json`, the
  hook scripts, the session snapshot, the parse cache and the usage store. Append-only
  `.jsonl` logs are untouched — single small appends whose readers already skip bad lines.
- A file that can't be parsed is moved to `<name>.corrupt-<timestamp>` rather than
  deleted, so it stays recoverable by hand. `syn doctor` will learn to report these.

---

## [0.24.0] — 2026-07-28

### Added

- **Favorite the skills and agents you actually use.** With 100+ of each
  installed, the ones you reach for daily are buried in an alphabetical wall. A
  heart on every skill and agent card now pins it to a **Favorites** row that
  sits directly under `All` in the group panel. Favoriting doesn't move anything
  — a favorited personal skill still shows under `Personal` too, so the row is a
  shortcut rather than a filing decision, and it only appears once you have one.
  MCP servers have no heart: they're config entries with nothing to bookmark.
- Favorites are stored **machine-wide** at `~/.synthra/favorites.json`, next to
  `projects.json`, because skills and agents are installed per-machine rather
  than per-project. Heart something in one project and it's hearted everywhere.
  The file is plain JSON and safe to hand-edit or delete; entries for skills you
  later uninstall are kept rather than pruned, since a "missing" skill is usually
  just a disabled plugin or a project you don't have open.
- New routes `GET /favorites` and `POST /favorites` — the dashboard's first
  write endpoints. The POST takes an explicit boolean rather than toggling, so a
  double-clicked heart is idempotent instead of a coin flip, and it requires
  `content-type: application/json` from a same-origin caller, which is what stops
  a random web page from firing a no-preflight write at your localhost server.
  Favorites are deliberately **browsing-only**: nothing in the routing path reads
  them, so a favorite can never change which agent Claude gets pointed at.

---

## [0.23.0] — 2026-07-28

### Added

- **Command packs get their own group.** Impeccable v4 collapsed 17 separate
  skills into one skill whose 23 commands live inside it as reference files —
  which made `/impeccable polish` unfindable in the Arsenal. Such a skill now
  expands into browsable cards under its own left-panel row (`Impeccable 24`),
  sorted after `Personal` and before the plugins, with the pack's own skill
  leading the row. Searching `polish` finds the command; searching the pack name
  finds all of them. Membership comes from the pack's own command manifest, not
  from globbing its folder — impeccable ships 34 reference files of which only
  23 are commands. A missing or malformed manifest degrades to the parent skill
  alone. One narrow table entry per pack; nothing else is affected.
- **Cards open a detail modal.** Clicking any Arsenal card used to un-clamp two
  lines of description; the file body never left the server. A new
  `GET /arsenal/item` serves one item's full source, and a centered modal shows
  the unclipped description, every frontmatter key, and the complete file text
  as scrollable monospace with a line count and a copy button. Skills and agents
  show their file; MCP entries show type/url (they have no file). The client
  sends only the identity it already has — the server re-resolves name → file
  through its own scan index, so no path ever crosses the wire.

### Fixed

- **Block-scalar frontmatter values were read as `|`.** A skill or agent written
  as `description: |` followed by indented lines showed a bare pipe on its card,
  and the Dispatcher scored it with zero description tokens. Both now read the
  real text. Note for anyone comparing routing logs across this version: newly
  legible descriptions can shift a prompt's routing score.

### Changed

- `counts.skills` now includes expanded pack members, so the Skills tab count
  can exceed the number of `SKILL.md` files on disk.
- The Dispatcher skips pack members — it recommends skills to load, not
  sub-invocations of one, and 23 keyword-dense design commands from a single
  vendor would swamp the shadow-mode follow-rate baseline.

---

## [0.22.0] — 2026-07-25

### Added

- **The Arsenal is a browser now.** With 100+ skills and 100+ agents installed,
  one long scroll wasn't cutting it. A left panel lists every source — `All`,
  `In this project`, `Personal`, then each plugin (`Marketing Skills`, `Figma`,
  `Voltagent Lang`…) with its item count — and clicking one shows just that
  group on the right. Works on all three tabs, the search box filters both
  panes at once (group counts follow along, empty groups disappear), and each
  pane scrolls independently so the page itself stays put.

### Changed

- Layout elements across the dashboard carry `syn-*` class hooks
  (`syn-arsenal-item-grid`, `syn-card-moat`, `syn-sidebar`…) so a region can be
  found by grep or in devtools while editing. They're inert — nothing styles
  them.
- Inside a selected group every card shares the same scope, so the redundant
  scope/plugin badge is hidden there (it still shows under `All`, and a
  disabled item is still marked `off`).

---

## [0.21.0] — 2026-07-24

### Changed

- **Routing hints are now silent by default ("shadow mode").** v0.20's
  instrumentation measured the Dispatcher over 390 real prompts: hints were
  followed **2 times (1.2%)**, and none went to the recommended agent. So it
  stops interrupting. Synthra still scores every prompt and records the verdict
  — the dashboard reports it as *"would have hinted N"* — but injects nothing
  until the numbers say it earned the right to speak. Set **`SYN_ROUTE_HINTS=1`**
  to re-enable injection. `route_task(task)` is unaffected and remains the
  intended way to ask for a recommendation. No hook reinstall needed; updating
  the package is enough.
- **`SYN_ROUTE_MIN_SCORE` default 3 → 5** — a stronger match is required before
  a verdict counts.

### Fixed

- **The Dispatcher stops routing on things you never typed.** Two-thirds of all
  hints (112 of 166) had fired on harness-injected notices — `<ide_opened_file>`,
  `<task-notification>`, `<ide_selection>`. These are now skipped outright and
  never logged, so the route log finally counts only real prompts.
- **File and URL paths no longer pick the agent.** Path-ish words collapse to
  their basename before scoring, which ends a whole family of misroutes:
  `/data/horses` no longer routes to `data-analyst`, a `…\custom modules\x.module`
  path no longer routes to `powershell-module-architect`, and
  `Documents\Windsor Project` no longer routes to `project-manager`.
- **Role words in agent names stop matching casual prose.** Generic tokens
  (manager, developer, tester, data, project, content, api…) no longer earn a
  full name-match, so "i want to test them locally" stops summoning
  `test-automator`.

Replayed against every prompt Synthra had ever logged, these fixes take it from
**166 hints to 1** — and the three misroutes above to zero.

---

## [0.20.0] — 2026-07-15

### Added

- **Dispatcher follow-rate.** The Stop hook now spots actual subagent
  delegations (Task/Agent calls) in the transcript and logs them to
  `delegation_log.jsonl`; the dashboard's Dispatcher card correlates them with
  routing hints and shows `followed X of Y hints (Z exact)` — the honest
  measure of whether the router changes behavior. Hook update lands on your
  next `syn .`.
- **Suspected-false-block metric.** A Moat block followed within 2 minutes by
  a terminal search sharing its query terms is counted as a bypass — the Moat
  card now shows `N bypassed via terminal — suspected false blocks`. Block log
  entries also record their top matched files for later grading.

### Changed

- **The Moat no longer blocks test-file-only matches.** When every top match
  for a query lives in test files and the query isn't about tests, the search
  is allowed — this was the most common false block in the field (a UI-state
  query matching test symbols).

---

## [0.19.0] — 2026-07-06

### Added

- **The dashboard now shows the Dispatcher at work.** A new full-width Overview
  card reads `route_log.jsonl`: how many prompts were scored vs actually hinted,
  the standard/complex difficulty split, your most-recommended agents, and a
  live feed of recent routing decisions (with the recommended agent when one
  fired). The route log itself now records the top agent + model per decision,
  so the card gets richer as you use it.

### Changed

- **Dashboard polish:** hero numbers (spend, savings, Moat blocks, routes)
  animate to their new values on each refresh (and snap instantly under
  reduced-motion); the first load shows a skeleton grid instead of a blank
  page; cards get a subtle border highlight on hover; empty states now say
  what makes their data appear.
- **Model usage is a real chart now.** The hand-drawn donut was replaced with
  a LayerChart donut-with-text: animated arcs, a hover tooltip per model
  family, and the turn total in the center. Same card, same legend, better
  chart.

### Security

- Bumped `hono` to 4.12.28 — fixes a high-severity path-traversal advisory in
  `serve-static` on Windows (Synthra never uses serve-static, so this is
  defense-in-depth, but you shouldn't ship a known-vulnerable version).

---

## [0.18.0] — 2026-07-03

### Added

- **The router judges task difficulty.** Prompts carrying two or more hard
  signals (races, leaks, teardown, migrations, security, performance, …) are
  flagged **complex**: the routing hint now says *plan AND execute on your
  primary model* instead of blanket-recommending sonnet, unpinned agents are
  recommended on opus, and `route_task` reports the verdict on a `Difficulty:`
  line with a matching model policy. A complex verdict always speaks — even
  when no installed agent matches — and every decision lands in
  `route_log.jsonl` so the heuristic can be graded in the field.

### Fixed

- **Routing noise, straight from the first field report.** Generic prose words
  (add/new/app/across/without/…) no longer score; an item must hit a name token
  or two distinct words to rank at all; agents declaring a different ecosystem
  than the project's language fingerprint are penalized out (no more
  `powershell-module-architect` winning a Svelte task via "module"); and
  same-named entries installed twice (personal copy + plugin) are deduped.

---

## [0.17.0] — 2026-07-02

### Added

- **Report an issue (or suggest a feature) straight from the dashboard.** A new
  **Report** button in the sidebar runs the doctor checks live and shows the
  results — often that alone tells you the fix (e.g. "jq missing — hooks silently
  no-op"). One click copies a markdown diagnostic (Synthra/OS/Node versions +
  every check, home paths redacted to `~`), and two buttons open GitHub's bug /
  feature forms — paste and submit. Nothing is ever sent automatically.
- **`syn doctor --report`** — the same copy-pasteable diagnostic from the
  terminal.
- **GitHub issue templates** — the bug form asks for the diagnostic report, so
  every report arrives debuggable.

---

## [0.16.1] — 2026-07-02

### Added

- **Dashboard: a Commands page.** New sidebar entry (below Arsenal) listing every
  `syn` command with its description and flags — including the macOS/Linux note
  that the hooks need `jq`. No more digging through the README to remember
  `syn remove --yes` or what `doctor` checks.

---

## [0.16.0] — 2026-07-02

### Added

- **The Dispatcher — Synthra now routes your tasks.** On every prompt, Synthra
  scores the request against every installed subagent and skill (plus the
  project's language fingerprint) and — when it finds a clear fit — injects a
  one-line hint: *"[Synthra route] This task fits agent 'X' (model: sonnet) +
  skill 'Y'. Plan here first, then delegate execution."* Works for any domain
  your arsenal covers: UI work routes to your frontend agents, security audits
  to your security agents, and so on. Silent when unsure. Disable with
  `SYN_NO_ROUTE`; tune the confidence bar with `SYN_ROUTE_MIN_SCORE`.
- **`route_task` tool** — the on-demand version: ask which installed
  agent/skill fits a task and which model to run it on; returns ranked
  candidates with match reasons.
- **Model policy baked in:** plan on the primary model, delegate execution to a
  subagent on a cheaper one (Sonnet is ~5× cheaper than Opus on every rate).
  Agents that pin their own `model:` are respected; everything else defaults to
  a `sonnet` recommendation.

---

## [0.15.0] — 2026-07-02

### Added

- **Your remembered context now talks back.** Synthra's second brain was
  write-only — decisions and gotchas went in via `context_remember` and never
  resurfaced. Now they appear exactly where they're relevant:
  - `graph_read` of a file (or a symbol in it) shows a `📌 Remembered for this
    file` block with the entries linked to that file.
  - `graph_continue` packs include `Remembered:` lines for entries matching the
    query.
- **Memories know when they might be wrong.** Entries linked to files are now
  *anchored* to those files' content hashes at capture time. When the code
  changes afterwards (tracked live by auto-reindex), every surfacing of that
  entry — graph_read, graph_continue, context_recall — carries
  `⚠ possibly stale — <file> changed since stored`. Old entries without anchors
  keep working and are never flagged; the shared context-store format is
  unchanged (additive optional field).

---

## [0.14.1] — 2026-07-02

### Added

- **Dashboard: copy button beside every Arsenal card name.** One click copies the
  skill/agent/MCP name to your clipboard (with a ✓ flash) — handy for invoking a
  skill or referencing an agent — without toggling the card open.

### Fixed

- **Dashboard: expanding an Arsenal card no longer stretches its neighbors.**
  Opening a skill/agent card made the cards beside it in the same grid row grow
  to matching height — looking expanded while their text stayed clamped until
  clicked. Cards now align to the top of their row, so only the clicked card
  grows and neighbors keep their compact size.

---

## [0.14.0] — 2026-07-02

### Added

- **`syn remove [path]` — cleanly uninstall Synthra from a project.** Ran `syn .`
  in the wrong folder, or just want Synthra out of a repo? `syn remove` reverses
  the bootstrap: deletes `.synthra-graph/` and `.synthra/`, strips the policy
  block from `CLAUDE.md`, Synthra's entries from `.gitignore`, its hooks from
  `.claude/` — **your own content in those files survives**; a file is deleted
  only when nothing else remains. Also deregisters the MCP entry (with a direct
  `.mcp.json` fallback when the `claude` CLI isn't available) and removes the
  project from the dashboard registry. Shows a summary and asks `[y/N]` first;
  pass `--yes` to skip (required when not running in a terminal).

---

## [0.13.1] — 2026-06-24

### Fixed

- **Minified/bundle files are no longer indexed.** Committed vendored plugin JS
  (`*.min.js`, `*.bundle.js`, `*.min.css`, …) has no readable symbols, so indexing
  it only polluted retrieval and caused **useless Moat blocks** on markup-heavy
  projects — a Grep for CSS classes like `nav|menu|toggle` would spuriously match a
  symbol *inside* the minified library and get blocked, only for `graph_continue` to
  then find nothing. The scanner now skips these files (cleaner retrieval, smaller
  graph, no behavior change for real source).

---

## [0.13.0] — 2026-06-24

### Added

- **The resume digest now lists the symbols that changed since your last session.**
  The SessionStart "Since you were last here" primer showed *files* touched; it now
  leads its supporting context with the actual **symbols/signatures** that changed —
  e.g. `src/auth.ts::login (function) — function login(creds: Creds): Promise<...>`.
  Computed from a git diff against the previous session's HEAD (committed **and**
  uncommitted changes), overlapped with the current graph. Best-effort: silently
  omitted in non-git projects.
- **`call_path(from, to)` — trace control flow.** Returns the shortest chain of
  calls from one symbol to another (`handler → service → repo`), so you can see how
  one symbol reaches another. The forward complement to `blast_radius` (callers).
  Each of `from`/`to` is a `file::symbol` target or a bare symbol name when unique.

Both reuse the existing call graph + git — no graph schema change, no new dependencies.

---

## [0.12.0] — 2026-06-24

### Added

- **`find_symbol(name)` — reuse before you re-implement.** Before writing a new
  helper, ask Synthra whether one already exists: `find_symbol` returns every
  exact-name definition (with signatures + ready `graph_read` targets), or — if
  there's no exact match — similarly-named symbols to reuse or extend. "No symbol
  matching … — safe to create" is the green light that it's genuinely new. The
  injected policy now nudges the agent to check first.
- **`duplicate_symbols` — consolidation candidates.** Lists symbol names defined
  in more than one file (functions/classes/types; methods excluded, since shared
  method names are normal). Advisory — duplicates can be intentional; it never
  says "delete."

Both are built on the symbol index (exact name lookup) — no false-positive risk,
no new dependencies.

---

## [0.11.0] — 2026-06-24

### Added

- **`graph_read` now shows which tests cover a symbol.** A symbol read appends a
  `Tests (file-level): …` line listing the test files linked to the symbol's file
  (via the graph's `tests` edges) — so after an edit you run the *right* test
  instead of guessing or running the whole suite. Ordinary source files with no
  linked test get a one-line "none linked" nudge.
- **`blast_radius` is now symbol-aware.** A `file::symbol` target returns the
  exact caller **symbols** that transitively call it (`name → file:line`), plus a
  line naming the test files that guard the impact — the precise view you want
  before a rename. A bare file target keeps the existing file-level dependent
  list. (The `graph_read` "Used by (N)" footer remains the cheap always-on
  direct-caller summary; this is the complete, transitive, on-demand one.)

---

## [0.10.0] — 2026-06-20

### Added

- **Terminal-bypass visibility (observe-only).** The Moat blocks `Grep`/`Glob`,
  but the agent can still explore the codebase through the shell — `rg foo src/`,
  `cat src/x.ts`, `find …` — and every such call is a read the graph could have
  served in ~50 tokens. Synthra now watches `Bash` too: it classifies these
  exploration commands and records each one — with whether the graph could have
  answered it — to `bash_log.jsonl`, surfaced on the dashboard's Moat card as
  "N terminal hunts · M the graph could answer." It is **observe-only — it never
  blocks a Bash command** — so you can measure the leak before deciding whether
  to close it. Conservative by design (it ignores `npm`/`git`/builds, stdin
  filters like `… | grep`, and any command with a redirect). Disable with
  `SYN_NO_BASH_OBSERVE`.

---

## [0.9.0] — 2026-06-20

### Added

- **The graph auto-reindexes edited files mid-session — it never goes stale.**
  Previously the in-memory graph was a snapshot from the last `syn .`: edit a
  file and `graph_read` / `blast_radius` / the dependency footer would keep
  serving the *old* signature, body, and line ranges until the next manual scan.
  Now the running server watches for source changes and, ~1s after edits settle,
  re-runs the incremental scan and hot-swaps the graph in place — so reads always
  reflect what's on disk. The rescan is incremental (only the changed file hits
  tree-sitter; everything else reuses the content-hash parse cache) and debounced
  so a burst of saves coalesces into one rebuild. Tune with
  `SYN_REINDEX_DEBOUNCE_MS` (default `1000`); disable with `SYN_NO_AUTOREINDEX`.

### Fixed

- **In-session rescans (auto-reindex and branch-switch) no longer rewrite your
  `CLAUDE.md` / `.gitignore`.** A rescan now skips the bootstrap step — it only
  rebuilds the graph. This also closes a feedback loop the new auto-reindex would
  otherwise hit (rewriting the watched `CLAUDE.md` on every rescan would retrigger
  the watcher endlessly).
- **`CLAUDE.md` no longer accumulates a blank line on every `syn .`.** The policy
  block patcher is now idempotent — re-running with nothing to change is a true
  no-op instead of appending an empty line above the managed block each time.

---

## [0.8.1] — 2026-06-16

### Changed

- **Dashboard polish.** The Overview is now a tidy bento — equal-height cards,
  with the Savings and Total-spend cards sized to their content and a tall Moat
  spanning the right that scrolls internally. The Arsenal view groups skills,
  agents, and MCP servers into labeled sections by source ("In this project",
  "Personal · this machine", and one per plugin) so a big toolkit is easy to
  scan. Base text bumped to 14px for readability. UI-only; data unchanged.

---

## [0.8.0] — 2026-06-15

### Changed

- **The dashboard is rebuilt on Svelte + shadcn-svelte with a real sidebar.** A
  persistent, collapsible left sidebar (Overview · Arsenal · FAQ) replaces the
  old top-nav + cramped drawer; the **Arsenal is now a roomy first-class view**
  (tabs, filter, expandable cards) instead of a 340px slide-out. Same data, same
  endpoints, same numbers — only the UI changed. The Svelte/Tailwind/Vite
  toolchain is build-time only: it compiles to a single inlined HTML the server
  serves exactly as before, so the installed runtime and zero-config setup are
  unchanged (no new runtime dependencies).

---

## [0.7.0] — 2026-06-15

### Added

- **Dashboard "Arsenal" drawer.** A collapsible panel (toggle in the nav) lists
  everything Claude Code has available to you — **skills, subagents, and MCP
  servers** — scoped project / personal / plugin, each expandable to its
  description (agents also show tools + model). It scans your project `.claude/`,
  your personal `~/.claude/`, and every installed plugin, so you never have to
  drop to the CLI to remember what's in your toolkit. MCP entries are shown as
  name / type / url only — auth headers and tokens are never read into the view.

---

## [0.6.0] — 2026-06-13

### Added

- **`graph_read` now delivers a symbol's dependency surface.** Reading a symbol
  appends a footer built from the call graph: **Depends on** — the symbols it
  calls, each with its full one-line signature and a `graph_read` target, so you
  can edit against real signatures instead of guessing parameter shapes or
  re-reading the callee files; and **Used by** — the names of the symbols that
  call it, so a change's blast radius is visible at a glance. Budgeted via
  `SYN_READ_DEPS_CHARS` (default 900); leaf symbols with no calls add nothing.

---

## [0.5.0] — 2026-06-13

### Added

- **`graph_read` hands you the cheap edit recipe.** Reading a symbol slice now
  ends with the exact targeted `Read(path, offset, limit)` (covering the symbol
  plus a little headroom) that satisfies Claude Code's Edit read-gate, plus a
  "do not re-read the whole file" nudge. A `graph_read` slice doesn't satisfy
  the gate on its own, so editing a symbol used to force a whole-file Read —
  and the same large file would get re-read many times across a session.
  Delivering the recipe at the point of use (not just once in the session
  primer) keeps edits cheap.

### Changed

- **The Moat stops wasting blocks on styling searches.** Grep/Glob patterns for
  CSS custom properties (`var(--brand)`, `--sidebar`), hex color literals
  (`#fff`), and all-kebab class names (`cw-code-chip`) now pass through instead
  of being blocked and redirected to a graph the symbol index can't answer.
  Mixed queries that also name a real symbol still block.

---

## [0.4.1] — 2026-06-10

### Added

- **Claude Fable model family.** Fable turns (`claude-fable-5`, including the
  `[1m]` long-context variant) were bucketed as "Other" in the model donut and
  billed at the Sonnet fallback rates. The dashboard now prices Fable at its
  published rates ($10/M input, $50/M output, $1/M cache read, $12.50/M cache
  write) and gives it its own donut segment, legend entry, turn pill, color,
  and FAQ rate-table column. Historical Fable turns reprice correctly on the
  next dashboard load — cost is computed at read time from the raw model IDs
  in the token log.

---

## [0.4.0] — 2026-06-10

### Changed

- **The Moat's block messages now deliver the answer, not just directions.**
  When the gate blocks a Grep/Glob, the deny reason used to name the relevant
  file paths — and agents responded by Reading those files whole, erasing the
  savings the block was meant to create. The block message now carries
  copy-pasteable `mcp__synthra__graph_read("file::symbol")` targets with
  one-line signatures for the query's best-matching symbols (~300 tokens,
  signatures only), plus a `graph_continue` pointer for the full pack. The
  cheap path is now the path of least resistance. Budget tunable via
  `SYN_GATE_HINT_CHARS` (default 1200 chars). Gate decisions are unchanged —
  only the message got smarter.
- **Policy v7 — full namespaced tool names.** Agents wasted tool-discovery
  round-trips searching for short names like `graph_continue` that don't
  resolve. The CLAUDE.md policy block now states the `mcp__synthra__` namespace
  requirement up front, provides a ready ToolSearch `select:` line for the
  graph tools, and uses the full form in every invocation example. Existing
  policy blocks upgrade automatically on the next `syn .`.

---

## [0.3.1] — 2026-06-09

### Changed

- **Dashboard layout.** The Total-spend (cost) hero now sits beside the Savings
  card in a responsive two-column row at the top of the center column (collapsing
  to one column on narrow viewports), and the new "Hot files" list is height-capped
  with its own scrollbar so a long list never crowds the Moat card beneath it.

---

## [0.3.0] — 2026-06-09

### Added

- **Incremental scanner.** `syn .` now re-parses only the files whose content
  changed since the last scan, reusing cached parses (symbols, imports, calls)
  for everything else via a content-hash parse cache. Rescans of a large repo
  after editing a handful of files are dramatically faster; the resulting graph
  is byte-identical to a full scan. `syn . --full` forces a clean rebuild. This
  makes the long-standing "updated incrementally" claim actually true.
- **Call-graph edges.** Function and method call sites are now captured during
  parsing and resolved (name-based, precision-first: same-file wins, else the
  unique repo-wide symbol; ambiguous/external calls are skipped) into
  symbol→symbol `calls` edges. `blast_radius` therefore surfaces **callers**,
  not just importers and tests — so the impact of changing a function includes
  the code that calls it. Captured across 14 languages (TypeScript, Python, Go,
  Rust, Java, C, C++, C#, plus best-effort Kotlin/PHP/Ruby and Svelte/Vue
  passthrough); this makes the "call relationships" claim honest.
- **Dashboard "Hot files" card.** The dashboard now surfaces the usage-learning
  layer directly: the active project's hottest files by recent, decayed access.
- **Dashboard favicon.** The dashboard tab now carries the Synthra S mark.

### Internal

- The scanner is now under test — directory walker, parser dispatch, a
  per-language symbol/call smoke suite, and the context packer — alongside the
  call-resolution and incremental-equivalence tests. CI runs on Node 24 actions
  with the test matrix on Node 22 (ubuntu + windows).

---

## [0.2.1] — 2026-06-06

### Changed

- **Keyword retrieval is now IDF-weighted (BM25's term-rarity component).** A
  query token that's rare across the repo counts for more than a common one, so
  on a multi-term query the files matching the *specific* terms rank above those
  matching generic ones — instead of every keyword match counting the same. The
  weighting is normalized to the query's mean IDF, so a typical match scores the
  same as before: overall ranking magnitude — and the confidence / Moat gating
  that depends on it — is unchanged. Purely an in-repo ranking refinement, no API
  or data-model change. (TF-saturation / length-norm parts of full BM25 don't
  apply to the deduped top-N keyword representation.)

---

## [0.2.0] — 2026-06-06

### Added

- **Cross-session "second brain" — a resume digest at session start.** Synthra
  now captures a snapshot at session end (open next-steps/decisions, files
  touched, and commits since your last session) and, on the next session, leads
  the SessionStart primer with a budget-bounded **"Since you were last here"**
  digest. A fresh session arrives already oriented instead of re-paying tokens
  to rediscover recent work. The snapshot lives in `.synthra-graph/`
  (machine-local) and falls back to the normal primer when there's nothing to
  show.
- **Usage learning — retrieval that gets smarter the more you use it.** Files
  you actually open (`graph_read`) or edit (`graph_register_edit`) accrue a
  time-decayed weight (7-day half-life), and retrieval gives genuinely "hot"
  files a small, capped re-rank boost. It's anchored to files that already match
  your query and capped below the existing seed boost, so it sharpens ranking
  without ever overriding relevance. Purely local, per-developer; degrades to
  the exact prior ranking when there's no usage history. Tunable via
  `SYN_LEARN_HALFLIFE_DAYS` and `SYN_LEARN_BOOST_CAP`.
- **CLAUDE.md policy v6** — teaches the assistant to trust the resume digest and
  pull concrete next steps via `context_recall({kind:"next"})` instead of
  re-exploring the codebase.

### Fixed

- **`pre-compact.sh` now parses the primer with `jq`, not a greedy `sed`
  capture** — completing the `jq` migration across all four bash hooks (matches
  the Stop/Prime/PreToolUse fixes). The multi-line resume digest contains quotes
  and newlines the old `sed` capture would have mangled.

### Internal

- **CI (GitHub Actions), Biome (lint + format), and coverage** added. CI runs on
  an ubuntu + windows matrix, so cross-platform hook regressions are caught
  automatically. `.gitattributes` enforces LF line endings on every platform.

---

## [0.1.25] — 2026-06-06

### Fixed

- **PreToolUse (Moat) bash hook now parses the gate response with `jq`, not a
  greedy `sed` capture (issue #13).** `src/hooks/scripts/pre-tool-use.sh`
  extracted the block `reason` via `sed -n 's/.*"reason"…\(.*\)".*/\1/p'`. The
  greedy `\(.*\)"` capture over-ran into the trailing JSON fields, and because a
  block `reason` legitimately contains double quotes (it quotes the searched
  query, e.g. `"login"`), the captured text broke the deny JSON when embedded
  raw in the output heredoc — so on a real block Claude Code received malformed
  `hookSpecificOutput` and the deny was silently dropped. The hook now reads
  `.decision` / `.reason` with `jq -r '… // empty'` and re-emits the deny object
  with `jq -nc --arg` (correct escaping), behind a `command -v jq` guard that
  silently no-ops when `jq` is absent — mirroring the Stop/Prime hooks fixed in
  #1. Gate/Moat decision logic is unchanged. This completes the `jq` migration
  across all three bash hooks (the last v0.2 item). Verified end-to-end under
  bash on Linux: SessionStart primer injection, Grep/Glob Moat blocks with
  well-formed escaped deny JSON, and Stop-hook token totals reaching the
  dashboard.

---

## [0.1.24] — 2026-06-06

### Added

- **`syn doctor [path]` — setup and environment health check (issue #9).** New
  read-only CLI subcommand that runs a one-shot checklist and exits. Checks: Node
  version, `jq` availability (bash Stop/Prime hooks silently no-op without it),
  `claude` CLI on PATH, graph freshness (symbol count, schema version, scan age),
  `.mcp.json` project-scope registration (required for Synthra tools to appear in
  the Claude Code IDE), CLAUDE.md policy-block version, and hook installation
  status. Warnings surface with the exact `syn .` command needed to resolve them.
  The command mutates nothing — safe to run at any time.

- **Graph-tool usage metric on the dashboard (issue #2).** The MCP server now
  appends a record to `.synthra-graph/tool_log.jsonl` on every Synthra tool call
  (`graph_continue`, `graph_read`, `graph_register_edit`, etc.). `delta.ts`
  aggregates per-tool call counts into `ProjectStats.tool_calls` (per-project) and
  `global.tool_calls` (cross-project totals). The dashboard shows a new "Graph
  tools used" card in the right column with per-tool counts. This is a positive
  signal complementing the Moat's blocked-Grep count: it captures Synthra pivots
  that happen before a Grep fires, which the block counter misses entirely.

- **Session-aware routing — `graph_continue` seeds retrieval with the session's
  touched files (issue #14).** Files the human recently saved (last 15 min) and
  files the AI registered via `graph_register_edit` now get a ranking boost in
  `graph_continue` results, so the returned context tracks what you're actually
  working on. Mirrors the `/pack` route, which already seeded retrieval this way.

---

## [0.1.23] — 2026-06-06

### Added

- **Dashboard token-log dedupe can now be disabled via `SYN_DASHBOARD_DEDUPE=0`.**
  By default, `delta.ts` deduplicates `token_log.jsonl` entries that share the
  same project, usage totals, and second-rounded timestamp — collapsing the
  duplicate writes that a co-installed AI tool's Stop hook may produce. Set
  `SYN_DASHBOARD_DEDUPE=0` (also accepts `off` or `false`) to see every raw
  entry. Useful when debugging multi-tool coexistence or auditing raw log data.

- **Graph schema-migration check on load.** A new `SCHEMA_VERSION` constant is
  exported from `src/graph/types.ts` and stamped into `info_graph.json` by
  `buildGraph`. On server start, `http.ts` compares the stored graph's
  `schema_version` to the current constant; if they differ it triggers an
  automatic one-time rescan instead of serving an incompatible graph. No
  behavior change today — all graphs are v1 and schema_version matches — but
  this is the forward-safety mechanism for future schema bumps so existing
  graphs are never silently misread.

### Fixed

- **JS/TS parser now captures member-assigned functions** (`exports.handler = fn`,
  `module.exports.route = () => {}`, `this.x = () => {}`). Previously these
  CommonJS/member-export patterns were invisible to the query, so modules that
  exclusively use this style extracted zero symbols and degraded to whole-file
  reads via `graph_read`. A member-assignment capture has been added to both
  `JS_QUERY` and `TS_QUERY` in `src/scanner/parsers/typescript.ts`. Note: a
  pure-wiring `server.js` whose only structure is anonymous inline-callback
  arguments (e.g. `io.use(...)` / `socket.on(event, fn)`) is genuinely
  symbol-less — that is correct, and the gate's symbol-hit guard already
  prevents blocking such files.

### Changed

- **Policy block v4 → v5.** Adds a "large file — pull the symbol, don't
  chunk" nudge to address recurring dogfood friction: on large files Claude
  was reading successive line-range chunks instead of fetching the specific
  symbol via `graph_read("file::symbol")`. The v5 block now explicitly
  instructs: when a file is large, use `graph_read("file/path.ts::SymbolName")`
  to pull the symbol directly rather than reading successive line-range chunks.
  `POLICY_VERSION` bumped `4 → 5`; existing v4 blocks auto-upgrade on the
  next `syn .` run.

---

## [0.1.22] — 2026-06-06

### Fixed

- **`graph_read` now resolves shortened file paths (path-suffix fallback).** Previously
  `graph_read` performed an exact `path === target` match only. Passing a shortened path
  like `appsettings.json` returned "file not found" even when
  `connectwarev2/.../appsettings.json` was indexed. A new `resolveFileTarget` helper (now
  exported) tries an exact match first; on a miss it looks for a unique path-suffix match
  and serves that file; if multiple files share the suffix it reports them as ambiguous with
  candidate paths rather than guessing. Symbol lookups use the resolved path. No API or
  protocol change. Roadmap item #11.

- **Gate content-keyword relaxation now intersects file contents, not just file paths.**
  The Moat's recent-activity relaxation previously matched query tokens against the paths of
  recently-touched files only. A query like `Grep "login"` would not relax on a recent save
  of `auth.ts` unless the word "login" appeared in the path. Now the relaxation also checks
  the recently-touched file's graph-node keywords (its indexed content), so a recent save
  relaxes a Grep whenever the file *contains* the queried term — not just when the path
  matches it. Completes roadmap item #3.

### Changed

- **Dashboard Projects card shows a first-run hint in the empty state.** When no projects
  have run `syn .` yet, the Projects card now displays "No projects yet — run `syn .` in a
  project to start" instead of a blank card. The Recent-turns card already carried this
  hint; Projects now matches it. Roadmap item #10.

- **`bin` path normalization (chore).** Ran `npm pkg fix` to normalize `bin` entries from
  `./bin/syn` to `bin/syn`. Silences the cosmetic publish warnings
  (`"bin[syn]" script name was cleaned`). `syn` and `synthra` still resolve to the same
  entry point. Roadmap item #4.

---

## [0.1.21] — 2026-06-06

### Added

- **HubL (HubSpot CMS) symbol extraction for `.html` and `.hubl` files.**
  Previously `.html` files were content-indexed only — keyword search and
  whole-file reads, no symbol-level granularity. On HubSpot projects this
  meant the graph contributed nothing: zero `graph_continue`/`graph_read`
  calls resolved to symbol slices all session. Now `.html` and `.hubl` files
  run through a new **regex-based** parser (`parsers/hubl.ts`; there is no
  tree-sitter grammar for HubL):
  - `{% macro name(args) %}` → extracted as a `function` symbol
  - `{% block name %}` → extracted as a `component` symbol
  - `{% include / extends / import / from "path" %}` → import edges (relative
    paths resolve to local templates; `.html`/`.hubl` added to the resolver's
    extension list)

  Plain HTML with no HubL tags is unaffected — the parser yields zero symbols
  and zero imports, identical to before. No API, protocol, or policy-block
  change. Roadmap item #12.

---

## [0.1.20] — 2026-06-06

### Fixed

- **Gate (Moat) no longer blocks Grep/Glob queries the graph cannot answer with a symbol.**
  Previously, the PreToolUse gate blocked whenever retrieval confidence was `medium` or `high`,
  but confidence is driven by keyword and path hits too — not only by symbol matches. This meant
  literal/attribute/CSS-selector patterns (`data-tour=`, `class=`, `: 100%`, `.filter-bar`,
  `<div>`) and path-only Globs were blocked and redirected to `graph_read`, which has no symbol
  slice to return for those queries, so Claude fell back to Grep or a whole-file Read anyway —
  a wasted round-trip. Found across multiple dogfood sessions including well-indexed Svelte
  repos. Two new guards close the gap:
  - **Query-shape pre-filter** — Grep patterns that target markup, CSS, attributes, or string
    literals are allowed through up front, before the retrieval step runs.
  - **Symbol-hit requirement** — the gate now only blocks when retrieval matched a symbol whose
    name the query mentions exactly. `RetrievalResult` gained a `symbolMatched` flag; the scorer
    exposes `exactSym`.

  Net effect: genuine symbol lookups still block (verified: `fetchWith429Retry`,
  `MAX_ROWS_PER_TABLE`, `verifyPin`, `SOCKET_AUTH_SECRET`, `seedCredentials`); queries that
  could never have been answered by the graph now allow through without the wasted redirect.
  No API, protocol, or policy-block change — purely server-side gate behavior.

- **Gate and rank test coverage added** (`tests/gate.test.ts`, `tests/rank.test.ts`).
  Chips at the v0.2 backlog item to fill vitest tests beyond `it.todo` placeholders.

---

## [0.1.19] — 2026-06-01

### Changed

- **Policy block v4: targeted Read-before-Edit for graph-discovered files.**
  Claude Code's `Edit` tool requires a file to have been opened with its own
  `Read` tool; a `graph_read` slice does not satisfy that gate. Previously,
  editing a file known only through `graph_read` would fail with *"File has
  not been read yet"* and force a whole-file `Read` — eroding token savings on
  edit-heavy sessions. The v4 policy now instructs: take the line range already
  reported in the `graph_read` header (e.g. `…::handler (L120-168)`), do a
  targeted `Read` with matching `offset`/`limit`, then `Edit`. This satisfies
  the gate while keeping the read small. Existing v3 blocks auto-upgrade on the
  next `syn .` run.

---

## [0.1.18] — 2026-06-01

### Fixed

- **Stop hook on Linux/macOS no longer posts zero tokens to the dashboard.** The bash
  `stop.sh` hook extracted `transcript_path` from the Claude Code Stop payload using a
  greedy `sed` capture (`\(.*\)"`). Because the real payload has additional fields after
  `transcript_path`, the capture grabbed those trailing fields and produced a
  non-existent path string. The `-f` file check therefore always failed, totals were
  never POSTed to `/log`, and the dashboard stayed stuck at 0 on every turn (GitHub
  issue #1). Fixed by parsing with `jq -r '.transcript_path // empty'` and moving the
  `command -v jq` guard above the parse so the hook exits cleanly when `jq` is absent.
- **SessionStart/PreCompact primer hook (`prime.sh`) hardened the same way.** The
  `/prime` response is `{"primer":"…","port":…}`, so the old greedy capture accidentally
  injected trailing `","port":…` junk into the primer string. Because primer text can
  contain inner quotes, a negated-class fix (`[^"]*`) would have truncated it at the
  first quote — `jq -r '.primer // empty'` is the correct parse. Switched `printf '%b'`
  to `printf '%s'` since `jq -r` already decodes JSON escapes.
- Both fixes are **bash-only**. The Windows PowerShell hooks (`stop.ps1`, `prime.ps1`)
  use `ConvertFrom-Json` and were already correct.

---

## [0.1.17] — 2026-05-29

### Added

- **`syn .` scaffolds an agent-onboarding CLAUDE.md on brand-new projects.**
  When a project has no CLAUDE.md, Synthra now writes a lean skeleton —
  `Build & test`, `Conventions`, `Key decisions`, `Gotchas` (with TODO
  prompts) — *above* its managed policy block, instead of a bare policy
  block. This is the durable "why/how" layer the graph can't infer; the
  graph still owns "what/where." Fill it in, or run `/init` to auto-draft.
  The skeleton is written **once** and lives outside the
  `<!-- synthra-policy -->` markers, so re-running `syn .` (which
  refreshes the policy block) never clobbers what you've written.
  Projects that already have a CLAUDE.md are untouched — no skeleton is
  injected.

---

## [0.1.16] — 2026-05-29

### Changed

- **Moat card shows 50 recent gate decisions** (was 12). The inline list
  already scrolls within the card, and the `/data` payload already carries
  up to 500 gates, so this just renders more of them. The headline block
  count was always all-time/uncapped — unchanged.

---

## [0.1.15] — 2026-05-29

### Changed

- **Recent turns are paginated.** The dashboard now carries up to 500 turns
  (was 25) and shows them 25 per page with Prev/Next controls — so you can
  browse history instead of only seeing the last 25. Configurable via
  `SYN_DASHBOARD_RECENT_N` (default 500).
- **Model-usage donut is now all-time, not last-25.** It was tallying models
  from the capped recent-turns window, so a run of >25 same-model turns showed
  that model at 100% and hid the rest. It now sums the uncapped per-project
  model counts, so it always reflects your true all-time split.
- **Dashboard poll slowed 2s → 10s.** Lighter on resources and steadier to
  read; pagination stays live (the current page re-renders each poll).

---

## [0.1.14] — 2026-05-29

### Changed

- **Dashboard visual refresh.** No API surface change — all visual / UX.
  - Removed the hero strip and the standalone Legend card. Date + active
    project now live as compact chips inside the top nav (active-project
    path uses RTL truncation so the folder name stays visible).
  - New **Projects bar chart** in the left column — colored bars ranked
    by turn count. Stable per-name OKLCH palette (8 colors, hash-keyed)
    so a project keeps the same color across sessions. Click any row to
    open its full breakdown.
  - **Donut legend** gains a turn-count column alongside the percentage.
  - **Savings card** elevated: radial green backdrop, money figure 40px,
    soft glow — makes the "what Synthra saved you" number the visual
    anchor of the dashboard.
  - **Recent turns column headers** are now hover-explainable.
  - Active-project chip tightens + month name hides under 1100px width.

---

## [0.1.13] — 2026-05-29

### Fixed

- **Dashboard footer version is now dynamic.** Was hardcoded to `v0.1.8`
  in the HTML and never updated. The dashboard server now injects the
  running binary's version (from `package.json`) into the footer on every
  `GET /` via a `__SYN_VERSION__` placeholder. Re-run `syn .` after an
  update and the dashboard reflects the new version automatically.

---

## [0.1.12] — 2026-05-29

### Fixed

- **`Language.query is deprecated` spam at scan time.** Every parsed file
  printed the warning — 57 prints on a Flutter codebase, one per parsed
  file. Switched all four parsers (TypeScript, JavaScript, Python, Dart,
  plus the generic helper) from the deprecated `language.query(QUERY)`
  to `new Query(language, QUERY)`. No behavior change, just clean
  terminal output.

---

## [0.1.11] — 2026-05-29

### Fixed

- **Dart parser actually runs now.** Was silently broken since v0.1 due to an
  ABI mismatch (shipped wasm was ABI v15, pinned `web-tree-sitter` only
  supported v13–v14). Every `.dart` file got zero symbols, zero imports —
  the exception was swallowed by the parser's try/catch. Bumped
  `web-tree-sitter` to `^0.25.10` to fix.
- **Real Dart symbol extraction.** Classes, mixins, extensions, enums,
  typedefs, top-level functions, methods, getters, setters, constructors.
- **Dart import normalization.** `package:foo/bar.dart` and `dart:async` are
  stripped (cross-project); bare `'sibling.dart'` is rewritten to
  `./sibling.dart` so the project resolver can complete them.

### Changed

- **Update check runs on every `syn .`** (no more 24h cache). If you're on
  latest, stays silent. If outdated, prompts `[y/N]` as before.
- **Auto-update now shows a changelog.** After `npm install -g …@latest`
  succeeds, Synthra prints the new version's section from this file before
  telling you to re-run. Catches `npm install` outside of `syn .` too —
  next startup compares your current version to `~/.synthra/last-seen-version.json`
  and prints if it's newer.

---

## [0.1.10] — 2026-05-29

### Changed

- **CLAUDE.md policy v2 → v3.** Session-end now goes through
  `context_remember({kind: "task"|"decision"|"next"})` instead of writing
  `.synthra/CONTEXT.md` directly. The Stop hook always re-rendered CONTEXT.md
  from `context-store.json` — under v2 Claude's direct writes were getting
  wiped on session end. Existing v2 blocks auto-upgrade.

### Added

- **Scanner ignores more build caches.** `.dart_tool/`, `.flutter-plugins`,
  `.flutter-plugins-dependencies`, `.gradle/`, `target/`, `Pods/`,
  `DerivedData/`, `__pycache__/`, `.venv/`, `venv/`, `.tox/`,
  `.pytest_cache/`, `.mypy_cache/`, `.ruff_cache/`, `obj/`, `.vs/`.

---

## [0.1.9] — 2026-05-29

### Fixed

- **Crash on prototype-colliding symbol names.** `buildSymbolIndex` built
  the lookup on a plain `{}`, so a symbol named `toString` (which every
  Dart class overrides), `constructor`, `valueOf`, etc. resolved to the
  inherited `Object.prototype` member and crashed on `.push`. Now uses
  `Object.create(null)` on both fresh-build and load-from-disk paths.

---

## [0.1.8] — 2026-05-29

### Added

- **Interactive auto-update.** `syn .` checks npm at startup; if a newer
  version is available, prompts `[y/N]`. On `y`, runs
  `npm install -g @jefuriiij/synthra@latest` with stdio inherited and
  exits with re-run instructions. Non-TTY runs (CI, piped stdin) fall
  back to a silent one-line hint. `SYN_NO_UPDATE_CHECK=1` opts out.

---

## [0.1.7] — 2026-05-29

### Fixed

- **JS parser missed CommonJS imports + JS class names.** Unified TS/JS
  query only matched ES `import_statement`, and used `(type_identifier)`
  for class names — which is TS-grammar-only. Result: every `.js`/`.cjs`/
  `.mjs` file silently produced zero imports, and any class in a JS file
  was skipped. Split into `TS_QUERY` and `JS_QUERY`; JS query adds a
  `require()` capture and uses `(identifier)` for class names.

---

## [0.1.6] — 2026-05-29

### Fixed

- **MCP registration now uses `--scope project`** so the Claude Code IDE
  extension actually sees Synthra. The previous `--scope local` wrote to
  a per-project section of `~/.claude.json` that only the `claude` CLI
  reads — invisible to the IDE.

---

## [0.1.5] and earlier

See [GitHub commits](https://github.com/jefuriiij/synthra/commits/main) for
detail. v0.1.5 introduced the v2 policy template with namespace + skip rules;
v0.1.4 fixed a DEP0190 deprecation on Windows; v0.1.3 was the dashboard
redesign (Cool Marine palette, FAQ modal, savings audit row).
