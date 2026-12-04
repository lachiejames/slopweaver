/**
 * Which chair the gate judges, decided off the supervisor pin record before any Claude tab is read — the pure half
 * of `./chairGateRun.ts`.
 *
 * The record alone names the chair (`../../../supervisor/recordedChairHost.ts`, through `decideSupervisor`). No record
 * is nobody: the gate steps aside saying so, and nothing in a pinned, titled cmux workspace is judged as the chair. A
 * record too damaged to name the host HOLDS the gated verb, whatever the caller's environment says: it fails closed
 * as `hand post` does, so neither `CODEX_THREAD_ID` nor any Claude tab can tick past a record that could name anyone,
 * and the hold names the repair rather than an escape hatch.
 *
 * A Codex chair has no Claude transcript and no Fable requirement (AGENTS.md rule 5), so the gate steps aside for it.
 * It still hands its cadence what was MEASURED: the thread id and the instant its record took the chair, which is
 * the floor its loaded canon is judged from (`../../../supervisor/codexChairCadence.ts`).
 *
 * A Claude caller standing in the recorded chair's own cmux workspace under a different session id is not the chair:
 * the workspace locates the recorded session, never identifies it. A `/clear` or a forked resume gives the chair a
 * new id, so the gate tells that caller the one command that re-records it.
 */
import type { RecordedChair } from "../../../supervisor/recordedChairHost.js";
import {
  UNMEASURED_CHAIR_HOST,
  UNREADABLE_RECORD_REPAIR,
  UNRESOLVED_CHAIR_RECORD,
} from "../../../supervisor/recordedChairHost.js";
import { type SupervisorSessionDetection, sameSupervisorSession } from "../../../supervisor/session.js";
import type { ChairGateEvidence } from "./chairGateRun.js";

/** Why the gate does not judge a Codex caller: it has no Fable requirement and spends no Anthropic organisation. */
const CODEX_CALLER_DIAGNOSTIC =
  "this is a Codex-hosted chair, which has no Fable requirement and spends no Anthropic organisation";

/** The command that re-records the chair from its own cmux workspace. */
export const RERECORD_CHAIR_COMMAND = "slopweaver cmux pin";

/**
 * What the record decides: judge the recorded Claude chair, printing any notes first, step aside with this evidence,
 * or hold the gated verb because the record is there and will not read.
 */
export type RecordedChairDecision =
  | { readonly kind: "claude-gate"; readonly notes: readonly string[] }
  | { readonly kind: "step-aside"; readonly stderrLine: string; readonly evidence: ChairGateEvidence }
  | { readonly kind: "hold"; readonly lines: readonly string[]; readonly evidence: ChairGateEvidence };

/**
 * The hold an unreadable record puts on the gated verb, carrying its whole way back: which session repairs it, from
 * where, and that `cmux pin` then records it. No hatch opens it, because a record that could name anyone is not one
 * a seat may tick past.
 *
 * @param why why the record would not read
 * @returns the hold's lines, in order
 */
export function unreadableRecordHoldLines({ why }: { why: string }): readonly string[] {
  return [
    `${UNRESOLVED_CHAIR_RECORD}: ${why}, so the chair gate holds this verb rather than letting any session past it.`,
    "This is a hold, and no escape hatch opens it: a damaged record could name any session.",
    `The way back: ${UNREADABLE_RECORD_REPAIR}; with no record the gate steps aside, and ` +
      `\`${RERECORD_CHAIR_COMMAND}\` from that same tab then records it as the chair.`,
  ];
}

/**
 * The line a Claude caller reads when it stands in the recorded chair's workspace under another session id.
 *
 * @param callerSessionId the caller's own Claude Code session id
 * @param recordedSessionId the session the record names
 * @param workspaceRef the recorded workspace's addressable ref
 * @returns the line naming both sessions and the re-record command
 */
function notTheChairInItsWorkspaceLine({
  callerSessionId,
  recordedSessionId,
  workspaceRef,
}: {
  callerSessionId: string;
  recordedSessionId: string;
  workspaceRef: string;
}): string {
  return (
    `this session ${callerSessionId} runs in the recorded chair's workspace ${workspaceRef} but is not the session ` +
    `the supervisor pin record names (${recordedSessionId}), so it is not the chair — if it is the chair after a ` +
    `/clear or a forked resume, re-record it by running \`${RERECORD_CHAIR_COMMAND}\` from this workspace`
  );
}

/**
 * Decide off the strict recorded chair and the caller's own host whether the Claude gate applies.
 *
 * @param recorded the strict recorded chair (`readRecordedChair`)
 * @param caller the visible session running this verb
 * @param callerWorkspaceId this process's own `CMUX_WORKSPACE_ID`, or `undefined` outside cmux
 * @returns the Claude gate with its notes, or the evidence and stderr line to step aside with
 */
export function recordedChairDecision({
  recorded,
  caller,
  callerWorkspaceId,
}: {
  recorded: RecordedChair;
  caller: SupervisorSessionDetection;
  callerWorkspaceId?: string | undefined;
}): RecordedChairDecision {
  if (recorded.kind === "unresolved") {
    return {
      // The cadence line carries the record's own reason, so a damaged pin instant reads as an UNMEASURED floor with
      // its cause rather than a generic skip (Codex c1-02).
      evidence: { kind: "not-read", why: `${UNRESOLVED_CHAIR_RECORD}: ${recorded.why}` },
      kind: "hold",
      lines: unreadableRecordHoldLines({ why: recorded.why }),
    };
  }
  if (recorded.kind === "absent") {
    return {
      evidence: { kind: "not-read", why: UNMEASURED_CHAIR_HOST },
      kind: "step-aside",
      stderrLine: UNMEASURED_CHAIR_HOST,
    };
  }
  if (recorded.session.host === "codex") {
    return {
      stderrLine: "the recorded chair is a Codex thread, so no Claude tab in its workspace is the chair",
      evidence: {
        canonFloor: { kind: "measured", pinnedAtIso: recorded.pinnedAtIso },
        kind: "codex",
        threadId: recorded.session.id,
      },
      kind: "step-aside",
    };
  }
  if (caller.kind === "active" && caller.session.host === "codex") {
    return {
      stderrLine: CODEX_CALLER_DIAGNOSTIC,
      evidence: {
        kind: "not-read",
        why: `this Codex thread is not the chair the records name (Claude Code session ${recorded.session.id})`,
      },
      kind: "step-aside",
    };
  }
  return claudeGateDecision({ caller, callerWorkspaceId, recorded });
}

/**
 * The Claude gate over a recorded Claude chair, with the one note a different session standing in the chair's own
 * workspace reads.
 *
 * @param recorded the recorded chair, already known to name a session
 * @param caller the visible session running this verb
 * @param callerWorkspaceId this process's own `CMUX_WORKSPACE_ID`, or `undefined` outside cmux
 * @returns the Claude gate, with that note or none
 */
function claudeGateDecision({
  recorded,
  caller,
  callerWorkspaceId,
}: {
  recorded: Exclude<RecordedChair, { kind: "absent" } | { kind: "unresolved" }>;
  caller: SupervisorSessionDetection;
  callerWorkspaceId: string | undefined;
}): RecordedChairDecision {
  const workspace = recorded.workspace;
  const inChairWorkspace =
    workspace !== undefined && callerWorkspaceId !== undefined && callerWorkspaceId.trim() === workspace.workspaceId;
  if (
    !inChairWorkspace ||
    caller.kind !== "active" ||
    caller.session.host !== "claude-code" ||
    sameSupervisorSession({ left: caller.session, right: recorded.session })
  ) {
    return { kind: "claude-gate", notes: [] };
  }
  return {
    kind: "claude-gate",
    notes: [
      notTheChairInItsWorkspaceLine({
        callerSessionId: caller.session.id,
        recordedSessionId: recorded.session.id,
        workspaceRef: workspace.workspaceRef,
      }),
    ],
  };
}
