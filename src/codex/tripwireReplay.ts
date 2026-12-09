/**
 * Replay ONE recorded pass through this checkout's off-track tripwire, so a change to `./tripwire.ts` can be
 * shown against a pass that really ran rather than only against a test's restatement of one.
 *
 * Pure: it takes a record already read and returns what the tripwire says about it. The verb that reads the
 * record and prints the result is `../cli/commands/codex/replayTripwireRun.ts`.
 *
 * ## What a record can and cannot replay
 *
 * A pass record keeps the salvage of what the pass did — its command count, its failure count and its last
 * command lines (the same capped window the live watcher judged) — plus the repository and scratch roots and each
 * attempt's elapsed time. It does NOT keep which command failed or when each one ran. So the replay judges the
 * early-window rule from the JUDGED attempt's total elapsed time and the total failure count, which is exactly
 * what the live watcher saw at the moment it last judged an aborted pass, and an approximation for any other.
 * The rendered result states that limit on every run rather than leaving it to be discovered.
 *
 * The judged attempt is the one the live watcher's salvage belongs to, on that watcher's own clock. A policy
 * retry (`./policyRetryPass.ts`) runs a second bounded pass with a FRESH watcher armed at its own start, and the
 * record's salvage is that second watcher's. Nothing in a record links its salvage to an attempt, so the replay
 * accepts only the two shapes the shipped code writes — `[initial]` or `[initial, policy-retry]`, in that order —
 * and judges the last of them; any other shape (empty, reordered, repeated, extended) is refused, never guessed at.
 *
 * A record carrying a wrap-up (`conclusion`) attempt is REFUSED, never approximated. The live watcher seals
 * before that turn (`./runPass.ts`) yet keeps folding its commands into the same activity the salvage is read
 * from, so the salvage mixes commands the tripwire judged with commands it never judged, and nothing in the
 * record separates them.
 */

import { err, ok, type Result } from "../lib/result.js";
import type { CodexActivity } from "./progress.js";
import { assessPassActivity, outsideSweeps, type TripwireAssessment } from "./tripwire.js";
import type { CodexArtifactRecord, CodexAttempt } from "./types.js";

/** The record kept no salvage, so there are no commands to replay. */
interface NoSalvageError {
  readonly code: "NO_SALVAGE";
  readonly message: string;
}

/** The record names no scratch directory, so a sweep cannot be told from a write inside it. */
interface NoWorkspaceError {
  readonly code: "NO_WORKSPACE";
  readonly message: string;
}

/** The record has a wrap-up turn, so its salvage mixes commands the live tripwire judged with ones it never did. */
interface ConclusionFoldedError {
  readonly code: "CONCLUSION_FOLDED";
  readonly message: string;
}

/** The record's attempts are a shape no shipped pass writes, so which attempt produced the salvage is unknown. */
interface UnexpectedAttemptsError {
  readonly code: "UNEXPECTED_ATTEMPTS";
  readonly message: string;
  readonly kinds: readonly CodexAttempt["kind"][];
}

/** Why one record cannot be replayed. */
export type TripwireReplayError = NoSalvageError | NoWorkspaceError | ConclusionFoldedError | UnexpectedAttemptsError;

/** The attempt kinds the live watcher judges: every kind but the sealed wrap-up turn. */
type JudgedAttemptKind = Exclude<CodexAttempt["kind"], "conclusion">;

/** The factories for {@link TripwireReplayError}. */
export const TripwireReplayErrors = {
  conclusionFolded: ({ artifactId }: { artifactId: string }): ConclusionFoldedError => ({
    code: "CONCLUSION_FOLDED",
    message:
      `record ${artifactId} has a wrap-up turn, and its salvage folds in that turn's commands, which the live ` +
      `tripwire never judged; no replay of it is the tripwire's`,
  }),
  unexpectedAttempts: ({
    artifactId,
    kinds,
  }: {
    artifactId: string;
    kinds: readonly CodexAttempt["kind"][];
  }): UnexpectedAttemptsError => ({
    code: "UNEXPECTED_ATTEMPTS",
    kinds,
    message:
      `record ${artifactId} has attempts [${kinds.join(", ")}], a shape no shipped pass writes (only [initial] or ` +
      `[initial, policy-retry]), so which attempt produced the salvage is unknown`,
  }),
  noSalvage: ({ artifactId }: { artifactId: string }): NoSalvageError => ({
    code: "NO_SALVAGE",
    message: `record ${artifactId} kept no salvage of what the pass did, so there are no commands to replay`,
  }),
  noWorkspace: ({ artifactId }: { artifactId: string }): NoWorkspaceError => ({
    code: "NO_WORKSPACE",
    message: `record ${artifactId} names no writable scratch directory, so a sweep cannot be told from a scratch write`,
  }),
} as const;

/** What the tripwire says about one recorded pass, beside what the record says happened. */
export interface TripwireReplay {
  readonly artifactId: string;
  /** How the pass really ended: `answered`, `fatal`, or `no-verdict (<reason>)`. */
  readonly recordedOutcome: string;
  readonly commands: number;
  readonly failedCommands: number;
  /** How many command lines the record kept, at most the live watcher's cap. */
  readonly keptCommands: number;
  /** Which attempt was judged: the policy-retry attempt when there is one, else the initial. */
  readonly judgedAttempt: JudgedAttemptKind;
  /** The judged attempt's elapsed time, the clock the early-window rule is judged on. */
  readonly elapsedMs: number;
  /** The paths outside both roots, first per command, deduplicated. */
  readonly sweeps: readonly string[];
  readonly assessment: TripwireAssessment;
}

/**
 * The attempt the live watcher judged, accepted only in the two shapes the shipped code writes: `[initial]`
 * (`./runPass.ts`) or `[initial, policy-retry]` (`./policyRetryPass.ts`). Any shape carrying a wrap-up turn is
 * `conclusion-folded`; every other shape — empty, reordered, repeated or extended — is `unexpected`.
 */
function judgedAttemptOf({
  attempts,
}: {
  attempts: readonly CodexAttempt[];
}): { readonly kind: JudgedAttemptKind; readonly elapsedMs: number } | "conclusion-folded" | "unexpected" {
  if (attempts.some((attempt) => attempt.kind === "conclusion")) {
    return "conclusion-folded";
  }
  const [first, second, ...rest] = attempts;
  if (first?.kind !== "initial" || rest.length > 0) {
    return "unexpected";
  }
  if (second === undefined) {
    return { elapsedMs: first.elapsedMs, kind: "initial" };
  }
  if (second.kind !== "policy-retry") {
    return "unexpected";
  }
  return { elapsedMs: second.elapsedMs, kind: "policy-retry" };
}

/**
 * Replay one record through this checkout's tripwire.
 *
 * @param record a pass record as the pass port's `read` returns it
 * @param evidenceRoots where the passes' records live, watched exactly as a live pass's tripwire watches them
 * @returns the replay, or why this record cannot be replayed
 */
export function replayTripwire({
  record,
  evidenceRoots,
}: {
  record: CodexArtifactRecord;
  evidenceRoots: readonly string[];
}): Result<TripwireReplay, TripwireReplayError> {
  const { artifactId, outcome } = record;
  if (outcome.kind === "answered" || outcome.salvage === null) {
    return err(TripwireReplayErrors.noSalvage({ artifactId }));
  }
  const workspaceRoot = record.requestedWritableRoots[0];
  if (workspaceRoot === undefined) {
    return err(TripwireReplayErrors.noWorkspace({ artifactId }));
  }
  const judged = judgedAttemptOf({ attempts: record.attempts });
  if (judged === "conclusion-folded") {
    return err(TripwireReplayErrors.conclusionFolded({ artifactId }));
  }
  if (judged === "unexpected") {
    const kinds = record.attempts.map((attempt) => attempt.kind);
    return err(TripwireReplayErrors.unexpectedAttempts({ artifactId, kinds }));
  }
  const { salvage } = outcome;
  const activity: CodexActivity = {
    commands: salvage.commands,
    failedCommands: salvage.failedCommands,
    fileChanges: salvage.fileChanges,
    lastAgentMessage: undefined,
    lastCommand: salvage.recentCommands.at(-1),
    lastReportedFailure: undefined,
    recentCommands: salvage.recentCommands,
    searches: salvage.searches,
    threadId: undefined,
  };
  const { repoRoot } = record;
  return ok({
    artifactId,
    assessment: assessPassActivity({ activity, elapsedMs: judged.elapsedMs, evidenceRoots, repoRoot, workspaceRoot }),
    commands: salvage.commands,
    elapsedMs: judged.elapsedMs,
    failedCommands: salvage.failedCommands,
    judgedAttempt: judged.kind,
    keptCommands: salvage.recentCommands.length,
    recordedOutcome: outcome.kind === "no-verdict" ? `no-verdict (${outcome.reason})` : outcome.kind,
    sweeps: outsideSweeps({ commands: salvage.recentCommands, repoRoot, workspaceRoot }),
  });
}

/**
 * The lines the verb prints for one replay: the verdict, the sweeps, the reasons, then the limit.
 *
 * @param replay what {@link replayTripwire} returned
 * @returns the lines, verdict first; no root path is printed, only the sweeps
 */
export function renderTripwireReplay({ replay }: { replay: TripwireReplay }): readonly string[] {
  const sweepLine = replay.sweeps.length === 0 ? "none" : replay.sweeps.join(", ");
  return [
    `codex replay-tripwire ${replay.artifactId}: ${replay.assessment.verdict} under this checkout's tripwire`,
    `  recorded outcome: ${replay.recordedOutcome}`,
    `  sweeps outside the workspace and the repo: ${sweepLine}`,
    ...replay.assessment.reasons.map((reason) => `  reason: ${reason}`),
    `  limit: the early-window rule is judged from the ${replay.judgedAttempt} attempt's total elapsed time ` +
      `(${String(replay.elapsedMs)}ms) and failure count (${String(replay.failedCommands)} of ` +
      `${String(replay.commands)}), because a record does not say which command failed or when; ` +
      `${String(replay.keptCommands)} kept command line(s) were replayed; a record with a wrap-up turn is ` +
      `refused, because its salvage folds in commands the live tripwire never judged`,
  ];
}
