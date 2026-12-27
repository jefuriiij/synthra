# Changelog

What changed in the Synthra extension, newest first. For the full technical
list, see the [Synthra changelog](https://github.com/jefuriiij/synthra/blob/main/CHANGELOG.md).

## 0.43.0 (2026-12-27)

These come with Synthra 0.55.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **No more "needs repair" at each start.** Synthra fixes its own setup in
  the background, with no restart and no popup. Open Claude chats keep the
  tools.
- **Repair shows only when it can help.** For a problem in Claude itself, the
  message says what to do there. Before, the button restarted Synthra and
  fixed nothing.

## 0.42.0 (2026-12-07)

These come with Synthra 0.53.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **Approve all.** When two or more changes wait in Learning, a bar at the
  top shows **Approve all N**. One dialog comes first and says how many
  are scripts, other files or tool permissions. Only the changes you saw
  are approved.
- **Install with Claude.** After you restore a backup on a new machine,
  Capabilities shows the installed skills and plugins from the backup
  that are not there yet. **Install with Claude** opens a terminal named
  "Synthra: install from backup" and starts Claude Code, which shows you
  one plan and waits for your OK. **Copy request** puts the same request
  on the clipboard; **Dismiss** hides the list. The Settings tab offers
  the same button right after a restore, in place of Reinstall.

## 0.41.0 (2026-11-19)

These come with Synthra 0.50.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **Fix a stuck skill update with Claude.** A skill its repo removed has
  nothing to update to, and the installer skips it. In Capabilities, a
  repo with such skills now shows **Fix** (or **Fix N**) and **Copy
  request**, and a skill's menu has **Fix with Claude**. Fix opens a
  terminal named "Synthra: fix skills" and starts Claude Code there.
  Claude finds what replaced the skill, shows you one plan and waits for
  your OK before it changes anything.
- **Keep my edits.** When you changed an installed skill yourself, the
  Update dialog offers this next to Update: Claude updates the skill, then
  puts back the edits that still fit.
- A removed skill you decided to keep shows **kept** and is no longer
  marked.
- The cost numbers in the dashboard were two to three times too high.
  Synthra 0.50.0 fixes the count; `syn recount` fixes what is already
  logged.

## 0.40.0 (2026-11-03)

These come with Synthra 0.49.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **Automatic repair tries once.** 0.39 restarted Synthra again every 30
  minutes for a problem a restart doesn't fix. Now each set of problems
  gets one try, then the Repair / Details popup. A window that uses
  another window's server doesn't restart it.
- **Restart and Repair no longer lose the new server.** When an old
  server had to be forced to stop, its late exit could wipe the new
  server's state in the status bar.

## 0.39.0 (2026-11-03)

These come with Synthra 0.48.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **Synthra repairs itself.** When the health light would turn yellow or
  red for something a restart fixes (the port file, `.mcp.json`, the hooks,
  the CLAUDE.md block, a missing map), the extension restarts Synthra by
  itself and shows "Synthra repaired itself: ...". At most once per
  problem every 30 minutes, so it never loops; anything it can't fix still
  gets the Repair / Details popup. Turn it off with the `synthra.autoRepair`
  setting.

## 0.38.0 (2026-10-27)

These come with Synthra 0.46.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **"Removed from its repo" for skills their repo dropped.** In
  Capabilities, a skill installed with `npx skills` that its GitHub repo no
  longer has now says so, with no Update button and not counted in the
  updates. Hover the label to see what the repo has now. Your copy keeps
  working. "Moved in its repo" now means only a skill that really moved.
- **Check for updates says how many were removed** from their repo.

## 0.37.0 (2026-10-07)

These come with Synthra 0.39.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **One dashboard for every project.** The dashboard you open from the status
  bar now lists all your projects on the left and shows any of them, or all
  of them, across the full width of the window. It opens on this window's
  project.
- **Clearer approval setting.** With "New skills wait for my OK" off, the
  Learning tab now says that changes to skills you wrote yourself, and to
  scripts, still wait for your OK.

## 0.36.1 (2026-10-04)

These come with Synthra 0.38.1. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **Fixed: Check for updates said "Everything is up to date" when GitHub
  refused to answer.** It now says it couldn't check, keeps the updates it
  found before, and uses your GitHub CLI login (`gh`) when GitHub's hourly
  limit is used up.

## 0.36.0 (2026-10-04)

These come with Synthra 0.38.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **Updates for installed skills.** In Capabilities, **Check for updates**
  finds newer versions of the skills you installed with `npx skills`. See
  what changed next to your copy, then update one skill or a whole repo, or
  set a skill to **Don't update**.
- **A section for each repo.** Installed skills are grouped by the GitHub repo
  they came from, in sections you can fold, with a link to the repo.

## 0.35.0 (2026-10-04)

These come with Synthra 0.37.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **Back up and restore** in the Settings tab: save your skills for every
  project, your notes about yourself, favorites and history to one file, and
  restore it on a new computer. Restore adds what is missing and never
  overwrites: a skill that differs waits in the Learning tab for your pick, and
  **Reinstall** brings back the skills you installed with `npx skills`.

## 0.34.0 (2026-10-03)

These come with Synthra 0.36.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **A menu on every skill.** In Capabilities, the ⋯ next to a skill opens,
  edits, stars, merges or deletes it. Delete asks first and moves the skill to
  the archive, so Restore in the Learning tab brings it back.
- **Made by Synthra and Favorites.** Two new chips show the skills Synthra
  wrote and the ones you starred. A favorite Synthra wrote is never archived.
  This takes the place of Pin.
- **More on each skill:** how often it was used, when last, whether it is
  installed, linked or unused, and the files that come with it.
- **Merge narrow skills.** Pick two or more and Synthra puts a ready request
  on your clipboard for Claude Code. Claude writes one broader skill, and the
  whole merge comes to the Learning tab as one card with Approve all.
- **Clearer changes in Learning:** a change to one of your own skills says
  so, and a new support file shows its path.

## 0.33.2 (2026-10-02)

These come with Synthra 0.34.0. The extension offers the update, or run
`npm install -g @jefuriiij/synthra`.

- **Fixed: Synthra lost track of your project in subfolders.** When Claude
  moved into a subfolder of your project, Synthra stopped counting replies on
  the dashboard and stopped its memory and skill reminders. It now always finds
  your project. Reopen the folder once after the update.
- **A new dashboard.** The page you open from the status bar is now a report
  card. It shows whether Synthra works in each project (with a **Fix hooks**
  button when it doesn't), how Claude found code, how skills and memory are
  used, and what the work cost. Skills, agents and tools live in this
  extension, so the dashboard no longer lists them.
- **A Changelog tab** in VS Code and the stores: this list.

## 0.33.1 (2026-10-02)

- **Install Synthra in one click.** If the Synthra engine is not on your
  computer yet, the extension shows an **Install Synthra** button. It installs
  the engine, then starts it for your project. Without Node.js, it tells you
  where to get it.
- **A new store page** with pictures of each tab.
- The skill reminder has its own on/off switch in **Settings**.

## 0.33.0 (2026-10-02)

Synthra learns.

- **A sidebar and a large panel** with five tabs:
  - **Learning:** skills Claude wrote, waiting for your OK. See the change, then
    approve or reject it. The Curator's stale and archived skills are here too.
  - **Memory:** what every AI should know about the project, your own notes,
    and the session notes for this branch.
  - **Capabilities:** every skill, agent, connected tool and plugin Claude Code
    can use. Click one to open it.
  - **Agents:** the helper agents Claude started this week.
  - **Settings:** the memory and skill reminders, the memory size limits, skill
    approval and the Curator.
- Open the large panel with the **Synthra button** at the top right of any
  open file.

## 0.31.1 (2026-09-23)

- The health light is up to date as soon as you open a project.
- A warning popup no longer holds up the rest of the extension.

## 0.31.0 (2026-09-23)

- **A health light.** The status bar item turns yellow or red when something is
  wrong with Synthra, and lists the problem when you point at it. Click it to
  see every check, with a **Repair** button.
- **Updates.** The extension tells you when a new Synthra is out and offers to
  install it.
- New commands: **Show health**, **Repair** and **Check for updates**.

## 0.30.0 (2026-09-19)

- First release. The extension starts Synthra when you open a project and
  stops it when you close the window. The status bar shows whether it runs.
