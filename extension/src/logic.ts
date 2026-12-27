// Pure decision logic for the extension — no `vscode` import, so the main
// Synthra test suite can exercise it (the extension has no test harness of its
// own, and these are the parts that are easy to get subtly wrong).

export type Health = "ok" | "warn" | "fail";

export interface DoctorCheck {
  status: Health;
  label: string;
  detail: string;
  /** Synthra 0.48+: "restart" when restarting Synthra fixes it. */
  fix?: "restart";
}

/** `GET /doctor` on the running server (CLI 0.32+). */
export interface DoctorReport {
  version: string;
  status: Health;
  checks: DoctorCheck[];
}

// ─── versions ────────────────────────────────────────────────────────────────

/** "0.31.1" → [0, 31, 1]. Pre-release tags are ignored: Synthra doesn't ship
 *  them, and treating "0.32.0-beta" as 0.32.0 errs toward offering the update. */
export function parseVersion(v: string | null | undefined): [number, number, number] | null {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(v ?? "");
  if (!m) return null;
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

/** >0 when a is newer than b. An unparseable side compares as equal, so a
 *  version we couldn't read never triggers an update or a restart prompt. */
export function compareVersions(
  a: string | null | undefined,
  b: string | null | undefined,
): number {
  const pa = parseVersion(a);
  const pb = parseVersion(b);
  if (!pa || !pb) return 0;
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] as number) - (pb[i] as number);
    if (d !== 0) return d;
  }
  return 0;
}

export type UpdateAdvice =
  | { kind: "none" }
  | { kind: "update"; latest: string; current: string }
  | { kind: "restart"; installed: string; running: string };

/**
 * Three versions, not two:
 *   latest    — what npm has
 *   installed — what `syn --version` says is on disk
 *   running   — what the live server reports
 *
 * "installed" is what makes multi-window work. Update from window 1 and windows
 * 2 and 3 still run the old code in memory. Compared against npm alone, they
 * would offer an update that is already installed, forever. Compared against
 * what's on disk, they offer the thing that actually helps: a restart.
 */
export function adviseUpdate(v: {
  latest: string | null;
  installed: string | null;
  running: string | null;
  skipped?: string | null;
}): UpdateAdvice {
  const current = v.installed ?? v.running;
  if (v.latest && current && compareVersions(v.latest, current) > 0) {
    if (v.skipped && compareVersions(v.latest, v.skipped) <= 0) return { kind: "none" };
    return { kind: "update", latest: v.latest, current };
  }
  if (v.installed && v.running && compareVersions(v.installed, v.running) > 0) {
    return { kind: "restart", installed: v.installed, running: v.running };
  }
  return { kind: "none" };
}

// ─── health notifications ────────────────────────────────────────────────────

/** Worst status in a set of checks. Mirrors the server's worstStatus — the
 *  extension needs it when it merges a light poll with earlier env checks. */
export function worstOf(checks: DoctorCheck[]): Health {
  if (checks.some((c) => c.status === "fail")) return "fail";
  if (checks.some((c) => c.status === "warn")) return "warn";
  return "ok";
}

/** Identifies the current SET of problems, so we can tell a new problem from
 *  one we've already told the user about. "" means healthy. */
export function problemSignature(checks: DoctorCheck[]): string {
  return checks
    .filter((c) => c.status !== "ok")
    .map((c) => `${c.status}:${c.label}`)
    .sort()
    .join("|");
}

/**
 * Pop a notification only for a problem set we haven't shown before.
 *
 * The status bar always tells the truth; the popup is for news. Without this,
 * a warning the user can't fix right now (no `claude` on PATH, say) would toast
 * on every window open and every poll, and a toast that always fires is a
 * toast that gets ignored — including the one time it matters.
 */
export function shouldNotify(signature: string, lastNotified: string | undefined): boolean {
  return signature !== "" && signature !== (lastNotified ?? "");
}

// ─── automatic repair ────────────────────────────────────────────────────────

/**
 * Whether to restart Synthra by itself for these checks (extension 0.39): only
 * for problems the server marks as fixed by a restart, and only once for the
 * same set. Extension 0.39 tried again every 30 minutes, so a problem a
 * restart doesn't fix restarted Synthra all day (extension 0.40). `last` is the
 * set tried last; the caller forgets it when the restart problems are gone.
 * A window that adopted another window's server (`adopted`) never restarts:
 * its restart adopts the same server again and fixes nothing.
 */
export function shouldAutoRepair(v: {
  checks: DoctorCheck[];
  enabled: boolean;
  last: string | undefined;
  adopted: boolean;
}): { repair: false } | { repair: true; signature: string; problems: DoctorCheck[] } {
  if (!v.enabled || v.adopted) return { repair: false };
  const problems = restartProblems(v.checks);
  if (problems.length === 0) return { repair: false };
  const signature = problemSignature(problems);
  if (signature === v.last) return { repair: false };
  return { repair: true, signature, problems };
}

/** The failing checks a restart fixes. */
export function restartProblems(checks: DoctorCheck[]): DoctorCheck[] {
  return checks.filter((c) => c.status !== "ok" && c.fix === "restart");
}

/** Whether a Repair button can help. Before extension 0.43 every warning had
 *  one, and for a warning about Claude itself it restarted Synthra, fixed
 *  nothing, and cut open chats off from the tools. Synthra before 0.48 doesn't
 *  say what a restart fixes, so there it stays. */
export function canRepair(report: DoctorReport): boolean {
  return restartProblems(report.checks).length > 0 || compareVersions(report.version, "0.48.0") < 0;
}

/** A light report has no environment checks: keep the ones from the last full
 *  one, so a real `claude CLI` warning doesn't vanish between polls. */
export function carryChecks(
  checks: DoctorCheck[],
  before: DoctorCheck[],
  labels: ReadonlySet<string>,
): DoctorCheck[] {
  const seen = new Set(checks.map((c) => c.label));
  return [...before.filter((c) => !seen.has(c.label) && labels.has(c.label)), ...checks];
}

/** After an automatic restart: which of the problems it was for are gone. */
export function fixedBy(before: DoctorCheck[], after: DoctorCheck[]): DoctorCheck[] {
  const still = new Set(after.filter((c) => c.status !== "ok").map((c) => c.label));
  return before.filter((c) => !still.has(c.label));
}
