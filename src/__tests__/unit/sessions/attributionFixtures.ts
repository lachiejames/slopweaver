/** Builders for `session attribute`'s inputs: one transcript, one spawned seat, one Codex pass record. */
import type { CodexArtifactRecord, CodexAttempt } from "../../../codex/types.js";
import type { SpawnedSeat } from "../../../sessions/attributionPlace.js";
import type { TranscriptSpend } from "../../../sessions/spendFold.js";

/** 100 fresh input and 10 output tokens on Sonnet 5 in two turns — worth 150 units on the weight card. */
const SONNET_TURNS = { cacheCreationTokens: 0, cacheReadTokens: 0, inputTokens: 100, outputTokens: 10, turns: 2 };

/**
 * One transcript, its usage on one day and model.
 *
 * @returns the transcript's contribution
 */
export function transcriptAt({
  path,
  cwd,
  openedIso,
  day = "2026-12-05",
  model = "claude-sonnet-5-20260101",
}: {
  path: string;
  cwd: string;
  openedIso: string | null;
  day?: string;
  model?: string;
}): TranscriptSpend {
  return {
    contextFloor: null,
    cwd,
    openedIso,
    path,
    refusals: { other: 0, "poll-gate": 0, python: 0, "raw-side-effect": 0, "shell-script": 0, "whole-tree": 0 },
    seat: "handover-seat",
    unreadable: 0,
    usage: [{ day, model, totals: SONNET_TURNS }],
  };
}

/**
 * One seat the ledger spawned, on a named Claude plan unless told otherwise.
 *
 * @returns the seat
 */
export function spawnAt({
  cwd,
  tsIso,
  slug,
  planAlias,
}: {
  cwd: string;
  tsIso: string;
  slug: string | undefined;
  planAlias: string | undefined;
}): SpawnedSeat {
  return {
    cwd,
    planChoice:
      planAlias === undefined
        ? undefined
        : {
            alias: planAlias,
            alternative: "--plan <alias>",
            basis: "routed",
            kind: "named",
            readings: [],
            reason: "ranked first",
            vendor: "claude",
          },
    slug,
    tsIso,
  };
}

/** One attempt that answered and reported 1,000 input and 50 output tokens. */
function measuredAttempt({ threadId, startedAtIso }: { threadId: string | null; startedAtIso: string }): CodexAttempt {
  return {
    elapsedMs: 10,
    finishedAtIso: startedAtIso,
    items: { counts: {}, kind: "measured" },
    kind: "initial",
    startedAtIso,
    status: "answered",
    threadId,
    usage: {
      kind: "measured",
      usage: {
        cache_write_input_tokens: 0,
        cached_input_tokens: 600,
        input_tokens: 1000,
        output_tokens: 50,
        reasoning_output_tokens: 20,
      },
    },
  };
}

/** One attempt aborted at its bound: no usage was ever reported. */
function abortedAttempt({ threadId, startedAtIso }: { threadId: string | null; startedAtIso: string }): CodexAttempt {
  return {
    elapsedMs: 10,
    finishedAtIso: startedAtIso,
    items: { kind: "not-measured", reason: "aborted" },
    kind: "initial",
    startedAtIso,
    status: "aborted",
    threadId,
    usage: { kind: "not-measured", reason: "aborted" },
  };
}

/**
 * One Codex plan pass, its attempts measured or aborted per thread, each starting ten seconds before the record was
 * written unless `startedAtIso` says when.
 *
 * @returns the record
 */
export function passAt({
  artifactId,
  repoRoot,
  createdAtIso,
  threads,
  startedAtIso = new Date(Date.parse(createdAtIso) - 10_000).toISOString(),
}: {
  artifactId: string;
  repoRoot: string;
  createdAtIso: string;
  threads: readonly { readonly id: string | null; readonly measured: boolean }[];
  startedAtIso?: string;
}): CodexArtifactRecord {
  return {
    artifactId,
    attempts: threads.map((thread) =>
      thread.measured
        ? measuredAttempt({ startedAtIso, threadId: thread.id })
        : abortedAttempt({ startedAtIso, threadId: thread.id }),
    ),
    bound: { conclusionWindowMs: 150, totalMs: 1000, warnAfterMs: 850 },
    createdAtIso,
    observedElapsedMs: 20,
    outcome: {
      answer: { blockers: [], bodyMarkdown: "", summary: "planned", verdict: "READY" },
      kind: "answered",
      rawFinalResponse: "{}",
    },
    repoRoot,
    requestedApprovalPolicy: "never",
    requestedModel: "gpt-5.6-sol",
    requestedNetworkAccess: true,
    requestedReasoningEffort: "medium",
    requestedSandboxMode: "workspace-write",
    requestedWebSearch: true,
    requestedWritableRoots: [],
    schemaVersion: 1,
    scope: { mode: "plan", pass: "p2", promptBytes: 1, promptSha256: "abc" },
  };
}
