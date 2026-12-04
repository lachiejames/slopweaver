/**
 * THE CHAIR GATE — a supervisor seat that is not running on the model its plans require cannot record a tick or
 * re-arm its sweep.
 *
 * `./chairModel.ts` says which model one transcript's seat is on, and `./chairPolicy.ts` which model it must be on:
 * Fable while more than one Claude plan stands, Opus once exactly one does. This judges the session the supervisor
 * pin record names (`./chairRead.ts`), located in the record's workspace, against that requirement, and renders the
 * refusal a chair reads when it is off it. The sections below were written about Fable, today's requirement; each
 * holds for either.
 *
 * ## Why the recorded session, not the workspace or the caller
 *
 * MEASURED: after a fallback to Opus, the owner opened a Fable tab in the SAME
 * workspace while the Opus tab was still live. A cmux workspace is not a session, so a gate judging whichever tab
 * asked, or every tab the workspace holds, judges sessions that are not the chair. The record names one session by
 * host and id; the workspace only locates it, so that session alone is judged, and another tab beside it is not the
 * chair whatever model it is on.
 *
 * ## A gate that cannot see refuses
 *
 * The sweep gate's precedent (`./outcomes/sweepGate.ts`): a recorded session not live in its workspace, a workspace
 * cmux does not list, or a transcript with no readable assistant turn is reported as what it is, and refused, because
 * a check that reports clean on an input it never saw is the silent-failure class this repository names everywhere.
 * The hatch is the way through when the reader itself is what is broken. Two record states are decided before this
 * judge runs (`../cli/commands/supervisor/chairGateRecorded.ts`): NO record names nobody, so there is no chair to hold
 * to a model and the gate steps aside; a record that will not read HOLDS the verb with no hatch, naming its repair.
 *
 * ## When cmux does not answer, the session asking is still readable
 *
 * MEASURED: cmux hung for about four hours, every call timing out at 15s,
 * and the Fable chair could neither record a tick nor re-arm its sweep for the whole outage, because the walk to
 * the recorded workspace is two cmux calls. That refused a chair that was on Fable the whole time, in exactly the
 * window it most needed to keep working. So when the read is unresolved BECAUSE cmux did not answer, the gate
 * judges the session running the verb instead — its own `CLAUDE_CODE_SESSION_ID`, its own transcript, no cmux
 * call. On Fable passes as `caller-only`, saying the other tabs went unseen; off Fable or unread still refuses.
 * That is the "confirmed on Fable another way" the hatch's own exception names, done by the gate rather than by
 * a hand. Being on Fable is not being the chair, though: any Fable worker could run the verb while the real chair
 * sits on Opus. So the caller passes only when the supervisor-pin record
 * (`../sessions/supervisorPin.ts`, written by `cmux pin` and `cmux takeover`, read with no cmux call) names its
 * session id; another holder, or no record, refuses. Every Slopweaver verb that moves the pin off a recorded
 * workspace removes the record. A pin moved BY HAND in cmux changes no record, so the recorded session stays the
 * chair. "Did not answer" is a timeout or a socket that will not open, nothing else: cmux replying with an
 * error frame or a malformed reply has answered, and refuses as before. With cmux up the caller is never asked:
 * the recorded session is the subject. Cmux answering without the recorded session live in its workspace still
 * refuses, because that is a fact about the chair, not a silent reader.
 *
 * ## When the recorded chair is gone, the session arming the sweep is judged
 *
 * MEASURED on a Recovery boot: the successor has to arm its sweep BEFORE `cmux takeover` moves the pin record to
 * it (takeover's gate (a) wants `ScheduleWakeup` already called, `../cmux/takeover.ts`), so at that moment the record
 * still names the predecessor — and after a Recovery the predecessor is dead. Judging it can never pass, so every
 * recovering chair needed the hatch to arm. The second entrance to a caller judgement is therefore a POSITIVE absence
 * (`gone-chair`): the desktop app answers that it hosts no such session, or cmux's strict inventory read whole and
 * lists no such workspace (`./chairReadForPin.ts`). Silence, a timeout, an unreachable socket or a malformed reply is never
 * gone, and refuses as before. The pin binding is not asked here — the record is expected to name the gone
 * predecessor — so the residue, stated: while a recorded chair is gone, any session on the required model can render
 * the sweep prompt or record a tick. Neither is irreversible, and `cmux takeover` still decides who holds the pin.
 *
 * The app's list alone is enough here, though `handover claim` wants a ledger close beside it for a Codex writer,
 * because an app restart ends every session it hosted: a quit signals each hosted process group, SIGTERM then SIGKILL
 * (`desktop/src/sessionHosting.ts` `endEverySession`), and on a crash each Claude worker reads its IPC
 * channel's `disconnect` as the app gone, closing its query and exiting
 * (`desktop/src/sessionWorker/claudeAgentWorker.ts`), the Agent SDK sending its native process SIGTERM as the worker
 * exits. The residue, stated: on a crash that SIGTERM has no SIGKILL behind it (the SDK's is a timer the exit cuts
 * off), so a native process trapping SIGTERM, or a worker whose event loop is wedged, outlives the app it ran in,
 * unlisted after the restart.
 *
 * Pure: a read in, a verdict and lines out.
 */
import type { ChairVerdict } from "./chairModel.js";
import {
  type ChairModelFamily,
  type ChairRequirement,
  chairModelAlias,
  chairModelLabel,
  verdictAgainst,
} from "./chairPolicy.js";

/** The Claude session the supervisor pin record names, found live, and what its transcript says. */
export interface ChairSessionReading {
  readonly sessionId: string;
  /**
   * Its process, as the cmux walk joined it through Claude Code's registry; `undefined` for an app-hosted chair,
   * which the app names by session id and never by a pid this process could read.
   */
  readonly pid: number | undefined;
  readonly verdict: ChairVerdict;
}

/**
 * How a line names one chair session: by its pid when the cmux walk found one, else as app-hosted, never a made-up pid.
 *
 * @param sessionId the Claude Code session
 * @param pid its process, or `undefined` for an app-hosted chair
 * @returns `session <id> (pid <n>)` or `session <id> (app-hosted)`
 */
export function chairSessionName({ sessionId, pid }: { sessionId: string; pid: number | undefined }): string {
  return pid === undefined ? `session ${sessionId} (app-hosted)` : `session ${sessionId} (pid ${String(pid)})`;
}

/** Where a resolved chair was read: the cmux workspace the record locates it in, or the desktop app's session. */
export type ChairLocation =
  | {
      readonly kind: "cmux";
      /** The recorded workspace's own cmux id — what `./chairRestore.ts` compares this process's own against. */
      readonly workspaceId: string;
    }
  | { readonly kind: "app"; readonly appSessionId: string };

/**
 * Why a chair read is unresolved: cmux did not answer one of the two calls the walk needs (a timeout, or no
 * socket), cmux answered one with an error, no supervisor pin record names a chair (`no-chair`: nobody holds it), the
 * process table that binds a registry record to its running process could not be read, or the Claude session registry
 * could not say which sessions sit on the chair's pids, or the supervisor pin names a Codex thread, so no Claude
 * session is the chair, or the pin record is there and will not read (`chair-record-unread`), or the recorded
 * session could not be located — cmux does not list its workspace, or it is not live there
 * (`chair-host-unmeasured`) — or the pin names a session the desktop app hosts and the app could not vouch for it as a
 * live Claude session with a readable transcript. Of these, only the first lets the gate judge the caller instead: an
 * app that does not answer is `app-chair-unread`, never `cmux-unanswered`, so a silent app opens no caller-only pass.
 * The other entrance is the separate `gone-chair` arm of {@link ChairRead}, which only a positive absence produces.
 */
export type ChairUnresolvedCause =
  | "cmux-unanswered"
  | "cmux-error"
  | "no-chair"
  | "process-table-unread"
  | "registry-unread"
  | "codex-chair"
  | "chair-record-unread"
  | "chair-host-unmeasured"
  | "app-chair-unread";

/** What the chair read found: the chair's sessions and where it was read, or why there was no chair to read. */
export type ChairRead =
  | {
      readonly kind: "resolved";
      readonly location: ChairLocation;
      /** The directory the chair runs in: the recorded workspace's cwd, or the app session's directory. */
      readonly directory: string;
      readonly sessions: readonly ChairSessionReading[];
    }
  | { readonly kind: "unresolved"; readonly cause: ChairUnresolvedCause; readonly why: string }
  | {
      readonly kind: "unresolved";
      /**
       * The chair the supervisor-pin record names is POSITIVELY gone: the desktop app answered that it hosts no such
       * session, or cmux's strict inventory read whole and lists no such workspace. Never silence — a timeout, an
       * unreachable socket or a malformed reply stays its own cause and refuses.
       */
      readonly cause: "gone-chair";
      /** The gone chair as its record names it: `workspace:<n>` or `app:<id>`. */
      readonly chairLabel: string;
      readonly why: string;
    };

/**
 * Whether the supervisor-pin record (`../sessions/supervisorPin.ts`) names the caller — the one fact outside cmux
 * that binds a session to the chair. It names this session, another one, nothing (no record), or cannot be told (a
 * record that is there and will not read, which is never "nothing": it could name anyone, this session included).
 */
export type CallerPinBinding =
  | { readonly kind: "holder" }
  | {
      readonly kind: "other";
      readonly holderSessionId: string;
      /** Where the recorded holder sits: its workspace ref, or `app:<id>` for an app-hosted one. */
      readonly seatLabel: string;
    }
  | { readonly kind: "unrecorded" }
  | { readonly kind: "unresolved"; readonly why: string };

/** The session RUNNING the gated verb, read by its own id with no cmux call — what the gate judges when cmux is silent. */
export interface CallerChairReading {
  readonly sessionId: string;
  readonly verdict: ChairVerdict;
  readonly pin: CallerPinBinding;
}

/**
 * Whether the chair may tick, or the one-clause detail and the per-session lines of why not.
 *
 * `caller-only` is a pass on a narrower read than `clean`: cmux did not answer, so only the session asking was
 * judged, and `note` says so for the gate to print.
 */
export type ChairGateVerdict =
  | { readonly kind: "clean" }
  | { readonly kind: "caller-only"; readonly note: string }
  | { readonly kind: "refused"; readonly detail: string; readonly lines: readonly string[] };

/**
 * What one verdict says, after the name of the session it is about.
 *
 * @param verdict the session's model verdict
 * @param required the family the chair must be on
 * @returns the model, since when, and the safeguard fallback when one switched it
 */
function verdictClause({ verdict, required }: { verdict: ChairVerdict; required: ChairModelFamily }): string {
  if (verdict.kind === "unreadable") {
    return `model UNREAD — ${verdict.why}`;
  }
  if (verdictAgainst({ model: required, verdict }) === "meets") {
    return `on ${verdict.model} as of ${verdict.atIso}`;
  }
  let fallback = "";
  if (verdict.kind === "off-fable" && verdict.fallback !== undefined) {
    const category = verdict.fallback.category === "" ? "unnamed" : verdict.fallback.category;
    fallback = `; a safeguard fallback switched it from ${verdict.fallback.originalModel} to ${verdict.fallback.fallbackModel} at ${verdict.fallback.atIso} (category ${category})`;
  }
  const label = chairModelLabel({ model: required }).toUpperCase();
  return `OFF ${label} — on ${verdict.model} as of ${verdict.atIso}${fallback}`;
}

/**
 * One session's line, as a refusal and `session standing` both print it.
 *
 * @param reading the session and its verdict
 * @param required the family the chair must be on
 * @returns the line, naming the model, since when, and the safeguard fallback when one switched it
 */
export function chairSessionLine({
  reading,
  required,
}: {
  reading: ChairSessionReading;
  required: ChairModelFamily;
}): string {
  return `${chairSessionName({ pid: reading.pid, sessionId: reading.sessionId })}: ${verdictClause({ required, verdict: reading.verdict })}`;
}

/**
 * Whether any session in a resolved chair read is off the model the chair must be on — the one fact `session
 * standing` refuses to call clear. A requirement that admits no Claude chair at all counts every resolved read.
 *
 * @param read the chair read
 * @param requirement what the chair must be on
 * @returns true when the recorded chair session's newest turn is not on the required model
 */
export function chairViolatesRequirement({
  read,
  requirement,
}: {
  read: ChairRead;
  requirement: ChairRequirement;
}): boolean {
  if (read.kind !== "resolved") {
    return false;
  }
  if (requirement.kind === "claude-unavailable") {
    return read.sessions.length > 0;
  }
  return read.sessions.some(
    (reading) => verdictAgainst({ model: requirement.model, verdict: reading.verdict }) === "violates",
  );
}

/**
 * Judge the session asking, when cmux did not answer and the recorded workspace could not be walked.
 *
 * @param read the unresolved chair read, for its reason
 * @param caller the session running the gated verb, read by its own id
 * @param required the family the chair must be on
 * @returns caller-only when the pin record names it and it is on the required model, else the refusal naming why
 */
function judgeCallerOnly({
  read,
  caller,
  required,
}: {
  read: Extract<ChairRead, { kind: "unresolved" }>;
  caller: CallerChairReading;
  required: ChairModelFamily;
}): ChairGateVerdict {
  const clause = verdictClause({ required, verdict: caller.verdict });
  if (caller.pin.kind === "unresolved") {
    return {
      detail:
        `cmux did not answer (${read.why}), and the supervisor-pin record will not read (${caller.pin.why}), so ` +
        "whether this session is the chair cannot be told — repair or remove the record",
      kind: "refused",
      lines: [`  this session ${caller.sessionId}: ${clause}`],
    };
  }
  if (caller.pin.kind !== "holder") {
    const record =
      caller.pin.kind === "other"
        ? `the supervisor-pin record names session ${caller.pin.holderSessionId} (${caller.pin.seatLabel})`
        : "no supervisor pin is recorded";
    return {
      detail: `cmux did not answer (${read.why}), and nothing outside cmux binds this session to the chair: ${record}`,
      kind: "refused",
      lines: [`  this session ${caller.sessionId}: ${clause}`],
    };
  }
  if (verdictAgainst({ model: required, verdict: caller.verdict }) === "meets") {
    return {
      kind: "caller-only",
      note:
        `chair gate: cmux did not answer (${read.why}), so only this session was judged — session ` +
        `${caller.sessionId}: ${clause}. Any other process of the recorded supervisor session went unseen this tick.`,
    };
  }
  return {
    detail: `cmux did not answer (${read.why}), and this session, the one read without it, is not on ${chairModelLabel({ model: required })}`,
    kind: "refused",
    lines: [`  this session ${caller.sessionId}: ${clause}`],
  };
}

/**
 * Judge the session asking, when the chair the pin record names is positively gone — the successor arming its first
 * sweep before `cmux takeover` has moved the record to it.
 *
 * The pin binding `judgeCallerOnly` requires is deliberately NOT asked: at that moment the record is expected to name
 * the gone predecessor, so no successor could ever be its holder. What stands in for it is the positive absence
 * itself — there is no chair left for the caller to be impersonating — and the caller still has to be on the required
 * model by its own transcript.
 *
 * @param read the gone-chair read, for the gone chair's label
 * @param caller the session running the gated verb, read by its own id; absent outside Claude Code
 * @param required the family the chair must be on
 * @returns caller-only when the caller is on the required model, else the refusal naming why
 */
function judgeGoneChairCaller({
  read,
  caller,
  required,
}: {
  read: Extract<ChairRead, { cause: "gone-chair" }>;
  caller: CallerChairReading | undefined;
  required: ChairModelFamily;
}): ChairGateVerdict {
  const gone = `the pinned chair ${read.chairLabel} is gone (${read.why})`;
  if (caller === undefined) {
    return {
      detail: `${gone}, and no Claude Code session is running this verb to judge in its place`,
      kind: "refused",
      lines: [],
    };
  }
  const clause = verdictClause({ required, verdict: caller.verdict });
  if (verdictAgainst({ model: required, verdict: caller.verdict }) === "meets") {
    return {
      kind: "caller-only",
      note:
        `chair gate: pinned chair ${read.chairLabel} is gone (${read.why}); judged the session running this verb ` +
        `in its place — session ${caller.sessionId}: ${clause}.`,
    };
  }
  return {
    detail: `${gone}, and this session, judged in its place, is not on ${chairModelLabel({ model: required })}`,
    kind: "refused",
    lines: [`  this session ${caller.sessionId}: ${clause}`],
  };
}

/**
 * Judge the chair against the model the plan lanes require of it (`./chairPolicy.ts`).
 *
 * @param read what the chair read found
 * @param caller the session running the gated verb, judged only when cmux did not answer or the pinned chair is
 *   positively gone; absent outside Claude Code
 * @param requirement what the chair must be on — Fable while more than one Claude plan stands, Opus on one
 * @returns clean, caller-only, or the refusal's detail and one line per session that is off the model or unread
 */
export function judgeChair({
  read,
  caller,
  requirement,
}: {
  read: ChairRead;
  caller?: CallerChairReading | undefined;
  requirement: ChairRequirement;
}): ChairGateVerdict {
  if (requirement.kind === "claude-unavailable") {
    return {
      detail: `${requirement.why} — write the handoff and leave the chair to a host whose plan stands`,
      kind: "refused",
      lines: [],
    };
  }
  const required = requirement.model;
  if (read.kind === "unresolved") {
    if (read.cause === "gone-chair") {
      return judgeGoneChairCaller({ caller, read, required });
    }
    if (read.cause === "cmux-unanswered" && caller !== undefined) {
      return judgeCallerOnly({ caller, read, required });
    }
    return {
      detail: `the chair could not be read: ${read.why}`,
      kind: "refused",
      lines: [],
    };
  }
  if (read.sessions.length === 0) {
    return {
      detail: `the recorded supervisor session was not found live in its workspace (${read.directory}), so which model is in the chair is unknown`,
      kind: "refused",
      lines: [],
    };
  }
  const flagged = read.sessions.filter(
    (reading) => verdictAgainst({ model: required, verdict: reading.verdict }) !== "meets",
  );
  if (flagged.length === 0) {
    return { kind: "clean" };
  }
  const off = flagged.filter(
    (reading) => verdictAgainst({ model: required, verdict: reading.verdict }) === "violates",
  ).length;
  return {
    detail: `${String(off)} of ${String(read.sessions.length)} process(es) of the recorded supervisor session are off ${chairModelLabel({ model: required })}, ${String(flagged.length - off)} unread`,
    kind: "refused",
    lines: flagged.map((reading) => `  ${chairSessionLine({ reading, required })}`),
  };
}

/**
 * The HANDOFF remedy — the expensive recovery, and no longer the first thing a refused chair reads.
 *
 * `./chairRestore.ts` runs ahead of this and types the seat back onto the required model itself (an owner ruling);
 * these two lines are what is left when that could not be done or did not take. They remain the WHOLE remedy when
 * the off-model seat is a second tab running the recorded session, because cmux addresses a workspace rather than a session and nothing here
 * can pick that tab out.
 *
 * @param required the family the chair must be on, which the fresh chair is spawned with
 * @returns the handoff remedy lines
 */
export function chairHandoffRemedyLines({ required }: { required: ChairModelFamily }): readonly string[] {
  const label = chairModelLabel({ model: required });
  return [
    "If THIS session is one of those and the restore above did not take, it takes no further rulings: write the " +
      `handoff now and \`slopweaver cmux spawn <handoff slug> --model ${chairModelAlias({ model: required })}\` a fresh chair this same tick, ` +
      "relaying every owner turn it took verbatim.",
    `If it is ANOTHER tab running the recorded supervisor session, close that tab and re-run — a chair with an off-${label} ` +
      `process is not a ${label} chair, whichever tab asks.`,
  ];
}
