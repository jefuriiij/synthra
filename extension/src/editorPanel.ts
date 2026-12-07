// The large Synthra panel: an editor tab with the sidebar's content as tabs
// (Memory, Capabilities, Agents), laid out like Hermes Studio's panel tabs but
// with no chat — Claude Code already has that. It renders the state the
// sidebar already read (SynthraPanels), so opening it costs no extra request.
//
// One panel per window. It survives a window reload through the serializer
// (activationEvents: onWebviewPanel:synthra.panel).

import { randomBytes } from "node:crypto";
import * as vscode from "vscode";

import { buildHtml } from "./html";
import {
  buildTabs,
  canFix,
  FIX_COMMAND_RE,
  FIX_REQUEST_RE,
  INSTALL_COMMAND,
  INSTALL_REQUEST,
  mergePrompt,
  messageTabs,
  REPO_RE,
  tildify,
  UPDATE_COMMAND_RE,
} from "./panelTabs";
import type { PanelTarget } from "./panelTrees";
import type { PanelsState, SynthraPanels } from "./panels";
import {
  type CapabilityRow,
  type HostToWebview,
  type ProposalRow,
  type Tab,
  type WebviewToHost,
  approvable,
} from "./shared/tabs";

export const PANEL_VIEW_TYPE = "synthra.panel";

export class SynthraEditorPanel implements vscode.Disposable {
  private panel?: vscode.WebviewPanel;
  /** What the keys of the last view open. Only these can be opened. */
  private targets = new Map<string, PanelTarget>();
  /** The Curator paths the last view offered: only these can be pinned or
   *  restored from the page. */
  private curatorPaths = new Set<string>();
  /** The skill rows the last view's Capabilities tab offered actions on, by
   *  path: only these can be starred, deleted or merged from the page. */
  private skillRows = new Map<string, CapabilityRow>();
  /** The merge groups the last view's Learning tab showed. */
  private groups = new Set<string>();
  /** The waiting changes the last view's Learning tab showed. */
  private pending: ProposalRow[] = [];
  /** The installed skills the last view offered updates on, by lock name. */
  private installed = new Map<string, CapabilityRow>();
  private readonly disposables: vscode.Disposable[] = [];

  constructor(
    private readonly extensionUri: vscode.Uri,
    /** The project's folder; null when no folder is open. */
    private readonly folder: string | null,
    private readonly source: SynthraPanels,
    private readonly log: (line: string) => void,
  ) {
    this.disposables.push(
      source.onDidChange((s) => this.publish(s)),
      vscode.window.registerWebviewPanelSerializer(PANEL_VIEW_TYPE, {
        deserializeWebviewPanel: async (panel) => this.adopt(panel),
      }),
    );
  }

  /** A tab to bring up once the page has loaded (it can't hear us before). */
  private pendingTab?: Tab;

  /** Open the panel, or bring it to the front — on `tab`, when given. */
  show(tab?: Tab): void {
    if (this.panel) {
      this.panel.reveal(undefined, false);
      if (tab) this.post({ type: "showTab", tab });
      return;
    }
    this.pendingTab = tab;
    const panel = vscode.window.createWebviewPanel(
      PANEL_VIEW_TYPE,
      "Synthra",
      { viewColumn: vscode.ViewColumn.Active, preserveFocus: false },
      this.options(),
    );
    this.adopt(panel);
  }

  private options(): vscode.WebviewOptions & vscode.WebviewPanelOptions {
    return {
      enableScripts: true,
      // Keeps the tab, filter and scroll when the panel is hidden behind
      // another editor, instead of rebuilding it each time.
      retainContextWhenHidden: true,
      localResourceRoots: [vscode.Uri.joinPath(this.extensionUri, "dist", "webview")],
    };
  }

  private adopt(panel: vscode.WebviewPanel): void {
    if (this.panel) {
      // A second restored panel (two were open before a reload): keep one.
      panel.dispose();
      this.panel.reveal(undefined, false);
      return;
    }
    this.panel = panel;
    const webview = panel.webview;
    webview.options = this.options();
    panel.iconPath = {
      light: vscode.Uri.joinPath(this.extensionUri, "resources", "synthra-light.svg"),
      dark: vscode.Uri.joinPath(this.extensionUri, "resources", "synthra-dark.svg"),
    };
    const asset = (file: string) =>
      webview
        .asWebviewUri(vscode.Uri.joinPath(this.extensionUri, "dist", "webview", file))
        .toString();
    webview.html = buildHtml({
      cspSource: webview.cspSource,
      nonce: randomBytes(16).toString("base64"),
      scriptUri: asset("webview.js"),
      styleUri: asset("webview.css"),
    });

    const subs: vscode.Disposable[] = [
      webview.onDidReceiveMessage((m: unknown) => this.receive(m)),
      panel.onDidChangeViewState(() => {
        // Back on screen: what it shows may be minutes old.
        if (panel.visible) this.source.refresh();
      }),
    ];
    panel.onDidDispose(() => {
      for (const s of subs) s.dispose();
      if (this.panel === panel) this.panel = undefined;
    });
    this.source.refresh();
  }

  private receive(m: unknown): void {
    if (typeof m !== "object" || m === null) return;
    const msg = m as WebviewToHost;
    switch (msg.type) {
      case "ready":
        this.publish(this.source.state);
        if (this.pendingTab) this.post({ type: "showTab", tab: this.pendingTab });
        this.pendingTab = undefined;
        return;
      case "answer": {
        if (typeof msg.id !== "string" || (msg.verdict !== "approve" && msg.verdict !== "reject"))
          return;
        void this.source
          .answer(msg.id, msg.verdict)
          .then((error) => this.post({ type: "answerResult", id: msg.id, error }));
        return;
      }
      case "pin":
      case "restore":
      case "runCurator": {
        const target =
          msg.type === "pin" ? msg.path : msg.type === "restore" ? msg.archivePath : "run";
        if (
          msg.type !== "runCurator" &&
          (typeof target !== "string" || !this.curatorPaths.has(target))
        ) {
          this.log("[ext] ignored a Curator action the current view does not offer");
          return;
        }
        const action =
          msg.type === "pin"
            ? { pin: msg.path, on: msg.on === true }
            : msg.type === "restore"
              ? { restore: msg.archivePath }
              : ({ run: true } as const);
        void this.source
          .curatorAction(action)
          .then((error) => this.post({ type: "curatorResult", target, error }));
        return;
      }
      case "favorite": {
        const row = typeof msg.path === "string" ? this.skillRows.get(msg.path) : undefined;
        if (!row?.canFavorite) {
          this.log("[ext] ignored a favorite the current view does not offer");
          return;
        }
        void this.source
          .curatorAction({ pin: msg.path, on: msg.on === true })
          .then((error) => this.post({ type: "skillResult", target: msg.path, error }));
        return;
      }
      case "deleteSkill": {
        const row = typeof msg.path === "string" ? this.skillRows.get(msg.path) : undefined;
        if (!row?.canDelete) {
          this.log("[ext] ignored a delete the current view does not offer");
          return;
        }
        void this.confirmDelete(row).then(async (yes) => {
          const error = yes ? await this.source.deleteSkill(msg.path) : "";
          this.post({ type: "skillResult", target: msg.path, error });
        });
        return;
      }
      case "mergeSkills": {
        const rows = Array.isArray(msg.paths)
          ? msg.paths.flatMap((p) => {
              const r = typeof p === "string" ? this.skillRows.get(p) : undefined;
              return r?.canMerge && r.path ? [{ name: r.name, path: r.path }] : [];
            })
          : [];
        if (rows.length < 2) {
          this.post({ type: "mergeResult", error: "Pick at least two skills to merge." });
          return;
        }
        void vscode.env.clipboard.writeText(mergePrompt(rows)).then(() => {
          void vscode.window.showInformationMessage(
            `Synthra: the request to merge ${rows.length} skills is on your clipboard. Paste it in Claude Code; every change waits for your OK in the Learning tab.`,
          );
          this.post({ type: "mergeResult", error: "" });
        });
        return;
      }
      case "answerGroup": {
        if (
          typeof msg.group !== "string" ||
          !this.groups.has(msg.group) ||
          (msg.verdict !== "approve" && msg.verdict !== "reject")
        ) {
          this.log("[ext] ignored a merge answer the current view does not offer");
          return;
        }
        void this.source
          .answerGroup(msg.group, msg.verdict)
          .then((error) => this.post({ type: "answerResult", id: msg.group, error }));
        return;
      }
      case "backup": {
        void this.source
          .backup()
          .catch((e: Error) => ({ text: "", error: `The backup failed: ${e.message}` }))
          .then((r) => this.post({ type: "backupResult", ...r }));
        return;
      }
      case "restoreBackup": {
        void this.source
          .restore()
          .catch((e: Error) => ({
            lines: [],
            missing: 0,
            error: `The restore failed: ${e.message}`,
          }))
          .then((r) => this.post({ type: "restoreResult", ...r }));
        return;
      }
      case "installMissing": {
        void this.runInstall(msg.copy === true)
          .catch((e: Error) => e.message)
          .then((error) => this.post({ type: "skillResult", target: "missing", error }));
        return;
      }
      case "dismissMissing": {
        void this.source
          .dismissMissing()
          .catch((e: Error) => e.message)
          .then((error) => this.post({ type: "skillResult", target: "missing", error }));
        return;
      }
      case "answerAll": {
        const seen = new Set(Array.isArray(msg.ids) ? msg.ids : []);
        // Only changes the last view showed and that can still be applied.
        const rows = approvable(this.pending).filter((p) => seen.has(p.id));
        void this.approveAll(rows)
          .catch((e: Error) => e.message)
          .then((error) => this.post({ type: "answerResult", id: "all", error }));
        return;
      }
      case "checkUpdates": {
        void this.source
          .checkUpdates()
          .catch((e: Error) => ({ text: "", error: `The check failed: ${e.message}` }))
          .then((r) => this.post({ type: "updatesResult", ...r }));
        return;
      }
      case "skillChanges":
      case "holdSkill": {
        const row = typeof msg.name === "string" ? this.installed.get(msg.name) : undefined;
        if (!row?.path) {
          this.log("[ext] ignored an update action the current view does not offer");
          return;
        }
        const target = row.path;
        const run =
          msg.type === "holdSkill"
            ? this.source.holdSkill(msg.name, msg.on === true)
            : this.source.showUpdateDiff(msg.name);
        void run
          .catch((e: Error) => e.message)
          .then((error) => this.post({ type: "skillResult", target, error }));
        return;
      }
      case "updateSkills": {
        const rows = Array.isArray(msg.names)
          ? msg.names.flatMap((n) => {
              const r = typeof n === "string" ? this.installed.get(n) : undefined;
              return r?.update && !r.held ? [r] : [];
            })
          : [];
        const target = `update:${Array.isArray(msg.names) ? msg.names.join(" ") : ""}`;
        if (rows.length === 0 || rows.length !== msg.names.length) {
          this.log("[ext] ignored an update the current view does not offer");
          this.post({ type: "skillResult", target, error: "" });
          return;
        }
        void this.runUpdate(rows)
          .catch((e: Error) => e.message)
          .then((error) => this.post({ type: "skillResult", target, error }));
        return;
      }
      case "fixSkills": {
        const names = Array.isArray(msg.names)
          ? msg.names.filter((n): n is string => typeof n === "string")
          : [];
        const target = `fix:${names.join(" ")}`;
        // Only what the view offers: a stuck skill, or one with an update
        // waiting (its own edits may be in the way).
        const offered = names.every((n) => {
          const r = this.installed.get(n);
          return r !== undefined && !r.held && (canFix(r) || r.update === "available");
        });
        if (names.length === 0 || !offered) {
          this.log("[ext] ignored a fix the current view does not offer");
          this.post({ type: "skillResult", target, error: "" });
          return;
        }
        void this.runFix(names, msg.copy === true)
          .catch((e: Error) => e.message)
          .then((error) => this.post({ type: "skillResult", target, error }));
        return;
      }
      case "openRepo": {
        const known =
          typeof msg.repo === "string" &&
          REPO_RE.test(msg.repo) &&
          [...this.installed.values()].some((r) => r.thirdParty === msg.repo);
        if (known) void vscode.env.openExternal(vscode.Uri.parse(`https://github.com/${msg.repo}`));
        else this.log("[ext] ignored a repo link the current view does not offer");
        return;
      }
      case "setSetting": {
        if (typeof msg.key !== "string") return;
        const value =
          typeof msg.value === "number" || typeof msg.value === "boolean" ? msg.value : null;
        void this.source
          .setSetting(msg.key, value)
          .then((error) => this.post({ type: "settingResult", key: msg.key, error }));
        return;
      }
      case "refresh":
        this.post({ type: "refreshing", on: true });
        this.source.refresh({ fresh: true });
        return;
      case "open": {
        const t = typeof msg.key === "string" ? this.targets.get(msg.key) : undefined;
        if (t) void this.source.open(t);
        else this.log("[ext] ignored a panel click that the current view does not offer");
        return;
      }
    }
  }

  private publish(s: PanelsState): void {
    if (!this.panel) return;
    const folder = this.folder ?? "";
    const built = s.kind === "payload" ? buildTabs(folder, s.payload) : messageTabs(folder, s.text);
    this.targets = built.targets;
    const c = built.view.learning?.curator;
    this.curatorPaths = new Set([
      ...(c?.stale.map((x) => x.path) ?? []),
      ...(c?.pinned.map((x) => x.path) ?? []),
      ...(c?.archived.map((x) => x.archivePath) ?? []),
    ]);
    this.skillRows = new Map(
      (built.view.capabilities?.skills ?? []).flatMap((r) =>
        r.path ? [[r.path, r] as const] : [],
      ),
    );
    this.installed = new Map(
      (built.view.capabilities?.skills ?? []).flatMap((r) =>
        r.updatable ? [[r.updatable, r] as const] : [],
      ),
    );
    this.pending = built.view.learning?.pending ?? [];
    this.groups = new Set(this.pending.flatMap((p) => (p.group ? [p.group] : [])));
    this.post({ type: "view", view: built.view });
    this.post({ type: "refreshing", on: false });
  }

  /**
   * Update installed skills: ask first (an update replaces the skill's files,
   * edits made here too), then run the engine's command in a terminal. The
   * official installer does the work, so its lock and every agent's copy stay
   * right; the lock-file watcher refreshes the panel when it is done.
   */
  /**
   * Hand stuck skill updates to Claude (extension 0.41, Synthra 0.50+): start
   * Claude Code in a terminal in the project's folder, with one sentence that
   * points it at Synthra's `skill_updates` tool. That tool holds the facts and
   * the steps; Claude shows a plan and waits for the user's OK before it runs
   * anything. With `copy`, the sentence goes to the clipboard instead, for a
   * Claude Code chat that is open already. Returns "" or what went wrong.
   */
  private async runFix(names: string[], copy: boolean): Promise<string> {
    const r = await this.source.fixCommand(names);
    if (r.error) return r.error;
    // Only the engine's own wording: this text is typed into a shell.
    if (!FIX_COMMAND_RE.test(r.command) || !FIX_REQUEST_RE.test(r.request)) {
      return "Synthra sent a request this extension won't run.";
    }
    if (copy) {
      await vscode.env.clipboard.writeText(r.request);
      void vscode.window.showInformationMessage(
        "Synthra: the fix request is on your clipboard. Paste it in a Claude Code chat in this project; Claude shows a plan first and waits for your OK.",
      );
      return "";
    }
    if (!this.folder) return "Open the project's folder first: Claude needs it to reach Synthra.";
    const t = vscode.window.createTerminal({ name: "Synthra: fix skills", cwd: this.folder });
    t.show();
    t.sendText(r.command);
    return "";
  }

  /**
   * "Approve all" (extension 0.42, Synthra 0.53+): ask once, in VS Code's own
   * dialog, saying how many changes are more than plain notes; then approve
   * exactly these. Returns "" or what didn't go.
   */
  private async approveAll(rows: ProposalRow[]): Promise<string> {
    if (rows.length === 0) return "";
    const skills = new Set(rows.map((p) => p.name)).size;
    const power = rows.filter((p) => p.power).length;
    const left = this.pending.length - approvable(this.pending).length;
    const pick = await vscode.window.showWarningMessage(
      `Approve all ${rows.length} waiting changes?`,
      {
        modal: true,
        detail: [
          `They change ${skills} skill${skills === 1 ? "" : "s"}.`,
          power
            ? `${power} of them ${power === 1 ? "is" : "are"} more than plain notes: scripts, other files, or a SKILL.md that asks for tools or runs a command as it loads. Approve all only if you trust where they came from.`
            : "All of them are plain notes: no scripts, no tool permissions.",
          left
            ? `${left} can't be applied any more and ${left === 1 ? "stays" : "stay"}: reject ${left === 1 ? "it" : "them"} on ${left === 1 ? "its" : "their"} own.`
            : "",
          "Every change you approve is listed in Recent changes.",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
      "Approve all",
    );
    if (pick !== "Approve all") return "";
    return this.source.answerAll(rows.map((p) => p.id));
  }

  /**
   * Hand what a restored backup lists, and this machine lacks, to Claude
   * (extension 0.42, Synthra 0.53+), the same way as Fix: Claude Code in a
   * terminal in the project's folder, or with `copy` the request on the
   * clipboard. Claude shows a plan and waits for the user's OK.
   */
  private async runInstall(copy: boolean): Promise<string> {
    const r = await this.source.missingCommand();
    if (r.error) return r.error;
    // Only the one fixed sentence: this text is typed into a shell.
    if (r.command !== INSTALL_COMMAND || r.request !== INSTALL_REQUEST) {
      return "Synthra sent a request this extension won't run.";
    }
    if (copy) {
      await vscode.env.clipboard.writeText(r.request);
      void vscode.window.showInformationMessage(
        "Synthra: the install request is on your clipboard. Paste it in a Claude Code chat in this project; Claude shows a plan first and waits for your OK.",
      );
      return "";
    }
    if (!this.folder) return "Open the project's folder first: Claude needs it to reach Synthra.";
    const t = vscode.window.createTerminal({
      name: "Synthra: install from backup",
      cwd: this.folder,
    });
    t.show();
    t.sendText(r.command);
    return "";
  }

  private async runUpdate(rows: CapabilityRow[]): Promise<string> {
    const names = rows.flatMap((r) => (r.updatable ? [r.updatable] : []));
    const first = rows[0];
    if (!first) return "";
    const repos = [...new Set(rows.map((r) => r.thirdParty ?? r.group))];
    let edited = "";
    if (rows.length === 1 && first.update === "available" && first.updatable) {
      const d = await this.source.updateDiff(first.updatable);
      if (typeof d !== "string" && d.editedHere?.length) {
        edited = `You changed ${d.editedHere.join(", ")} here. The update replaces ${d.editedHere.length === 1 ? "it" : "them"}.`;
      }
    }
    const pick = await vscode.window.showWarningMessage(
      rows.length === 1
        ? `Update "${first.name}" from ${repos[0]}?`
        : `Update ${rows.length} skills from ${repos.join(", ")}?`,
      {
        modal: true,
        detail: [
          "npx skills downloads the new version and replaces the skill's files, in every AI tool it is installed for.",
          edited
            ? `${edited} "Keep my edits" hands it to Claude: it updates the skill, then puts back the edits that still fit.`
            : rows.length === 1
              ? "Use See changes first to read what is new."
              : "Changes you made to these skills here are replaced too.",
          rows.some((r) => r.update === "moved")
            ? "A skill that moved in its repo is looked up there; one that was removed is reported."
            : "",
        ]
          .filter(Boolean)
          .join("\n\n"),
      },
      "Update",
      ...(edited ? ["Keep my edits"] : []),
    );
    if (pick === "Keep my edits") return this.runFix(names, false);
    if (pick !== "Update") return "";
    const r = await this.source.updateCommand(names);
    if (r.error) return r.error;
    if (!UPDATE_COMMAND_RE.test(r.command))
      return "Synthra sent a command this extension won't run.";
    const t = vscode.window.createTerminal({ name: "Synthra: update skills" });
    t.show();
    t.sendText(r.command);
    return "";
  }

  /** VS Code's own dialog, so a delete is never one stray click. */
  private async confirmDelete(row: CapabilityRow): Promise<boolean> {
    const archive =
      row.scope === "project"
        ? `.synthra/skills-archive/${row.name} in this project`
        : `~/.synthra/skills/archive/${row.name}`;
    const detail = [
      `It moves to ${archive}. You can restore it from the Learning tab.`,
      row.linkedTo
        ? `It is a link to ${tildify(row.linkedTo)}. Only the link moves; that folder is not touched.`
        : "",
    ]
      .filter(Boolean)
      .join("\n\n");
    const pick = await vscode.window.showWarningMessage(
      `Delete the skill "${row.name}"?`,
      { modal: true, detail },
      "Delete",
    );
    return pick === "Delete";
  }

  private post(msg: HostToWebview): void {
    void this.panel?.webview.postMessage(msg);
  }

  dispose(): void {
    this.panel?.dispose();
    for (const d of this.disposables) d.dispose();
  }
}
