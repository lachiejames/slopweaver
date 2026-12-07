/**
 * `session close-done`'s judgement over the rows the desktop app hosts — pure. The cmux plan (`./closeDone.ts`)
 * leaves these out, because no cmux workspace ever pairs to an app session and it would read every one as drifted.
 *
 * An app row is judged on the app's own lifecycle (`../sessionHarness/appLifecycle.ts`), never on a screen:
 *
 * - a session the app reads `absent` or `failed` is over, so its ledger row is closed and nothing else is touched;
 * - a run seat whose row carries the owner's standing-session ruling, in force, is kept whatever its run says;
 * - a run seat whose run is done, but which another open run's writer still names or which was submitted to since,
 *   is kept on the same candidate holds a cmux seat answers to (`./closeDoneCandidateHold.ts`);
 * - any other run seat whose run is done (`./dispatchDoneEvidence.ts`'s evidence for its slug) is a close candidate, closed
 *   only once two looks both read it idle (`twoIdleLooks`), and through the guarded harness, so the lifetime tripwire
 *   holds it while its pull request is open;
 * - every other row is kept: a working seat with no done evidence parks itself (`handover park`), and an app row with
 *   no slug answers to nothing this sweep can judge.
 */
import { type StandingSessionRuling, standingSessionHolds } from "../handover/standingSession.js";
import { type AppLifecycle, appLifecycleOf } from "../sessionHarness/appLifecycle.js";
import type { AppSessionSnapshot } from "../sessionHarness/appProtocol.js";
import {
  type CloseDoneCandidateHold,
  closeDoneCandidateHold,
  describeCandidateHold,
  type OpenRunsAtWorktree,
} from "./closeDoneCandidateHold.js";
import type { DoneEvidence } from "./dispatchDoneEvidence.js";
import type { SessionItem } from "./session.js";

/**
 * One look at one app session: where it is, and — when the app lists it — its directory and when it was last
 * submitted to, which the candidate holds judge.
 */
export type AppCloseDoneLook =
  | { readonly kind: "absent" }
  | {
      readonly kind: "present";
      readonly lifecycle: Exclude<AppLifecycle, "absent">;
      readonly directory: string;
      readonly latestSubmittedAtIso: string | undefined;
    };

/**
 * One session's look from one list answer — its lifecycle read exactly as `appLifecycleOf` reads it, plus the snapshot
 * fields the candidate holds judge. Pure.
 *
 * @param snapshots every session the app listed, every state
 * @param sessionId the app's own id for the session asked about
 * @returns the look
 */
export function appCloseDoneLookOf({
  snapshots,
  sessionId,
}: {
  snapshots: readonly AppSessionSnapshot[];
  sessionId: string;
}): AppCloseDoneLook {
  const lifecycle = appLifecycleOf({ sessionId, snapshots });
  const snapshot = snapshots.find((candidate) => candidate.sessionId === sessionId);
  if (lifecycle === "absent" || snapshot === undefined) {
    return { kind: "absent" };
  }
  return {
    directory: snapshot.directory,
    kind: "present",
    latestSubmittedAtIso: snapshot.lastSubmittedAtIso,
    lifecycle,
  };
}

/**
 * The lifecycle one look read, for the two-idle-looks check that knows nothing else.
 *
 * @returns the look's lifecycle
 */
export function lifecycleOfLook({ look }: { look: AppCloseDoneLook }): AppLifecycle {
  if (look.kind === "absent") {
    return "absent";
  }
  return look.lifecycle;
}

/** What one look at an app row decided. */
export type AppRowDecision =
  | { readonly kind: "drift"; readonly lifecycle: "absent" | "failed" }
  | { readonly kind: "candidate"; readonly evidence: DoneEvidence }
  | { readonly kind: "kept"; readonly reason: "working" | "no-slug" | "standing-session" }
  | { readonly kind: "candidate-held"; readonly hold: CloseDoneCandidateHold };

/**
 * Decide one app row from the app's first look at its session and the run's done evidence — and, for a run that is
 * done, the same candidate holds a cmux seat answers to (`./closeDoneCandidateHold.ts`).
 *
 * @param row the open ledger row
 * @param look the app's first look at the row's session
 * @param evidenceFor reads one slug's done evidence — a plain function, so this never touches disk
 * @param openRunsIn reads which other open runs a worktree holds, for the same reason
 * @param standingFor reads the row's latest standing-session ruling, in force or not, for the same reason
 * @param nowIso the instant the submission hold and the standing ruling's bound are judged at
 * @returns drift, close candidate, or kept with why
 */
export function decideAppRow({
  row,
  look,
  evidenceFor,
  openRunsIn,
  standingFor,
  nowIso,
}: {
  row: SessionItem;
  look: AppCloseDoneLook;
  evidenceFor: (args: { readonly slug: string }) => DoneEvidence | undefined;
  openRunsIn: (args: { readonly worktree: string }) => OpenRunsAtWorktree;
  standingFor: (args: { readonly slug: string }) => StandingSessionRuling | undefined;
  nowIso: string;
}): AppRowDecision {
  if (look.kind === "absent") {
    return { kind: "drift", lifecycle: "absent" };
  }
  if (look.lifecycle === "failed") {
    return { kind: "drift", lifecycle: "failed" };
  }
  if (row.slug === undefined) {
    return { kind: "kept", reason: "no-slug" };
  }
  // A standing seat is kept whatever its run says, exactly as a cmux one is (`./closeDone.ts`).
  const standing = standingFor({ slug: row.slug });
  if (standing !== undefined && standingSessionHolds({ nowIso, ruling: standing })) {
    return { kind: "kept", reason: "standing-session" };
  }
  const evidence = evidenceFor({ slug: row.slug });
  if (evidence === undefined) {
    return { kind: "kept", reason: "working" };
  }
  let worktree = look.directory;
  if (row.cwd !== undefined) {
    worktree = row.cwd;
  }
  const hold = closeDoneCandidateHold({
    evidence,
    latestSubmittedAtIso: look.latestSubmittedAtIso,
    nowIso,
    openRunsIn,
    rowSlug: row.slug,
    worktree,
  });
  if (hold !== undefined) {
    return { hold, kind: "candidate-held" };
  }
  return { evidence, kind: "candidate" };
}

/** How the sweep ended for one app row. */
export type AppCloseDoneOutcome =
  | { readonly kind: "closed"; readonly row: SessionItem; readonly handle: string }
  | { readonly kind: "held"; readonly row: SessionItem; readonly handle: string; readonly detail: string }
  | { readonly kind: "close-failed"; readonly row: SessionItem; readonly handle: string; readonly reason: string }
  | {
      readonly kind: "drift-closed";
      readonly row: SessionItem;
      readonly handle: string;
      readonly lifecycle: "absent" | "failed";
    }
  | {
      readonly kind: "kept";
      readonly row: SessionItem;
      readonly reason: "working" | "no-slug" | "no-session-id" | "unreadable" | "standing-session";
      readonly detail?: string;
    }
  /** The run is done, but a candidate hold keeps the seat (`./closeDoneCandidateHold.ts`); counted as kept. */
  | { readonly kind: "candidate-held"; readonly row: SessionItem; readonly hold: CloseDoneCandidateHold };

/** The keep reasons that print no line: the working fleet, listed every tick, is the wall rule 7 refuses. */
const QUIET: ReadonlySet<string> = new Set(["working"]);

/** The name a row is reported under: its slug, else its key. */
function rowName({ row }: { row: SessionItem }): string {
  if (row.slug === undefined) {
    return row.sessionKey;
  }
  return row.slug;
}

/**
 * One line for one app row's outcome, or `undefined` for a seat that is simply working.
 *
 * @param outcome how the sweep ended for the row
 * @param dryRun whether the sweep only reported what it would do
 * @returns the line, or `undefined`
 */
export function renderAppCloseDoneOutcome({
  outcome,
  dryRun,
}: {
  outcome: AppCloseDoneOutcome;
  dryRun: boolean;
}): string | undefined {
  const verb = dryRun ? "would close" : "closed";
  const name = rowName({ row: outcome.row });
  switch (outcome.kind) {
    case "closed":
      return `${verb} ${outcome.handle} ${name} — run done, idle on two looks`;
    case "held":
      return `held ${outcome.handle} ${name} — run done, but ${outcome.detail}`;
    case "close-failed":
      return `FAILED to close ${outcome.handle} ${name} — ${outcome.reason}`;
    case "drift-closed":
      return `${verb} ledger row ${outcome.handle} ${name} — the app reads the session ${outcome.lifecycle}`;
    case "kept": {
      if (QUIET.has(outcome.reason)) {
        return undefined;
      }
      const detail = outcome.detail === undefined ? "" : `: ${outcome.detail}`;
      return `kept app row ${name} — ${outcome.reason}${detail}`;
    }
    case "candidate-held":
      return `kept app row ${name} — run done, but ${describeCandidateHold({ hold: outcome.hold })}`;
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

/**
 * The app half of the summary line, or `undefined` when the sweep met no app row.
 *
 * @param outcomes every app row's outcome
 * @param dryRun whether the sweep only reported what it would do
 * @returns the clause the summary appends
 */
export function appCloseDoneSummary({
  outcomes,
  dryRun,
}: {
  outcomes: readonly AppCloseDoneOutcome[];
  dryRun: boolean;
}): string | undefined {
  if (outcomes.length === 0) {
    return undefined;
  }
  const count = ({ kind }: { kind: AppCloseDoneOutcome["kind"] }): number =>
    outcomes.filter((outcome) => outcome.kind === kind).length;
  const verb = dryRun ? "would close" : "closed";
  const parts = [
    `${verb} ${String(count({ kind: "closed" }))} done app session(s)`,
    `${String(count({ kind: "drift-closed" }))} ended app row(s)`,
    `held ${String(count({ kind: "held" }))}`,
    `kept ${String(count({ kind: "kept" }) + count({ kind: "candidate-held" }))}`,
  ];
  const failed = count({ kind: "close-failed" });
  if (failed > 0) {
    parts.push(`${String(failed)} FAILED`);
  }
  return `app: ${parts.join(", ")}`;
}
