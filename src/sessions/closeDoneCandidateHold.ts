/**
 * Why a seat whose OWN run is done is still not closed — pure, shared by the cmux plan (`./closeDone.ts`) and the
 * desktop-app rows (`./appCloseDone.ts`).
 *
 * A row's slug answering done says the work it was SPAWNED for is over, never that the seat is. MEASURED: close-done
 * closed a seat on a run that had finished eight days earlier while the owner was mid-conversation with it — cmux's own
 * `latest_submitted_at` read 22 minutes before the close, `session watch` read it `needs-input 22m` — and while four
 * other runs, each waiting on the owner, were held from that same worktree. Re-read one such run's holder with
 * `slopweaver handover resume <slug>`; the worktree is on its `launched`/`claimed` line.
 *
 * So two holds stand between done evidence and a close, the first durable and the second bounded:
 *
 * - **holds-open-run** — another run whose journal is open names this seat's worktree as its current writer's. It
 *   holds for as long as that run stays open, keyed on the worktree because that is the identity BOTH sides record: a
 *   ledger row's `sessionId` is the harness's id, never the Claude session a run journal names. Its wrong direction is
 *   two seats sharing a checkout both staying open, the cheap one. A journal that cannot be read to rule this out holds
 *   too, as `open-run-evidence-unreadable`, naming it, because a read failure never closes a seat.
 * - **worked-past-run-end** — something was submitted to the seat after its run ended, within
 *   {@link WORKED_PAST_RUN_END_HOLD_MS}. The submission's author is not on the wire (a chair's `cmux send` counts as the
 *   owner's typing does), and the hold is bounded on purpose: the owner's indefinite "keep it open" is a STANDING-SESSION
 *   ruling (`../handover/standingSession.ts`), and a seat chatted with once and left must still close.
 */
import type { DoneEvidence } from "./dispatchDoneEvidence.js";

/**
 * How long after the latest submission a seat whose run ended stays held.
 *
 * Two hours, PROVISIONAL — not measured off a distribution of how long the owner leaves a seat between turns. It matches
 * the one bounded-liveness precedent here (`grep -n "MAX_REVIEW_HOLD_HOURS =" src/live/turn/leaseJudgement.ts`) and
 * covers the anchored 22-minute wait across several supervisor sweeps.
 */
export const WORKED_PAST_RUN_END_HOLD_MS = 2 * 60 * 60 * 1000;

/** The open runs whose current writer stands in one worktree, or the journals that kept the answer from being known. */
export type OpenRunsAtWorktree =
  /** Every board journal read; these slugs' open runs name the worktree. */
  | { readonly kind: "known"; readonly slugs: readonly string[] }
  /** At least one board journal could not be read, so no answer for any worktree is complete. */
  | { readonly kind: "unreadable"; readonly slugs: readonly string[] };

/** What holds a seat whose own run is done. */
export type CloseDoneCandidateHold =
  | { readonly reason: "holds-open-run"; readonly heldSlugs: readonly string[] }
  | { readonly reason: "open-run-evidence-unreadable"; readonly unreadableSlugs: readonly string[] }
  | { readonly reason: "worked-past-run-end"; readonly endedAtIso: string; readonly latestSubmittedAtIso: string };

/**
 * Whether a submission landed after the run ended and inside the hold. Every instant must parse and the submission must
 * not be in the future, so an unordered interval never becomes a permanent exemption.
 */
function submittedPastEnd({
  endedAtIso,
  latestSubmittedAtIso,
  nowIso,
}: {
  endedAtIso: string;
  latestSubmittedAtIso: string;
  nowIso: string;
}): boolean {
  const ended = Date.parse(endedAtIso);
  const submitted = Date.parse(latestSubmittedAtIso);
  const now = Date.parse(nowIso);
  if (Number.isNaN(ended) || Number.isNaN(submitted) || Number.isNaN(now)) {
    return false;
  }
  return submitted > ended && submitted <= now && now - submitted < WORKED_PAST_RUN_END_HOLD_MS;
}

/**
 * Judge one seat whose own run is done: held, and why, or free to go on to its screen read.
 *
 * The open-run hold is asked first and outranks the submission one — it is the durable reason, and the one naming what
 * the seat still holds.
 *
 * @param evidence the done evidence the row's own slug carries
 * @param latestSubmittedAtIso when the harness last delivered a submission to the seat, when it says
 * @param openRunsIn reads which other runs' current writer stands in a worktree — a plain function, never disk
 * @param rowSlug the row's own slug, never counted as holding itself
 * @param worktree the seat's checkout
 * @returns the hold, or `undefined` when nothing holds the seat
 */
export function closeDoneCandidateHold({
  evidence,
  latestSubmittedAtIso,
  nowIso,
  openRunsIn,
  rowSlug,
  worktree,
}: {
  evidence: DoneEvidence;
  latestSubmittedAtIso: string | undefined;
  nowIso: string;
  openRunsIn: (args: { readonly worktree: string }) => OpenRunsAtWorktree;
  rowSlug: string;
  worktree: string;
}): CloseDoneCandidateHold | undefined {
  const open = openRunsIn({ worktree });
  if (open.kind === "unreadable") {
    return { reason: "open-run-evidence-unreadable", unreadableSlugs: [...new Set(open.slugs)].toSorted() };
  }
  const held = [...new Set(open.slugs.filter((slug) => slug !== rowSlug))].toSorted();
  if (held.length > 0) {
    return { heldSlugs: held, reason: "holds-open-run" };
  }
  if (evidence.kind !== "run-closed" || latestSubmittedAtIso === undefined) {
    return undefined;
  }
  if (!submittedPastEnd({ endedAtIso: evidence.endedAtIso, latestSubmittedAtIso, nowIso })) {
    return undefined;
  }
  return { endedAtIso: evidence.endedAtIso, latestSubmittedAtIso, reason: "worked-past-run-end" };
}

/**
 * One line of what holds a seat, for the sweep's per-row report.
 *
 * @returns the reason and its detail
 */
export function describeCandidateHold({ hold }: { hold: CloseDoneCandidateHold }): string {
  switch (hold.reason) {
    case "holds-open-run":
      return `holds-open-run: its worktree still holds ${hold.heldSlugs.join(", ")}`;
    case "open-run-evidence-unreadable":
      return `open-run-evidence-unreadable: ${hold.unreadableSlugs.join(", ")} could not be read, so an open run in its worktree cannot be ruled out`;
    case "worked-past-run-end":
      return `worked-past-run-end: submitted to at ${hold.latestSubmittedAtIso}, after its run ended at ${hold.endedAtIso}`;
    default: {
      const exhaustive: never = hold;
      return exhaustive;
    }
  }
}
