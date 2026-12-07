/**
 * What a Recovery press reads of the supervisor before deciding whether to restart it, pure: the pin record, the
 * sessions the desktop app runs, and — for a chair cmux hosted — whether cmux's STRICT inventory still lists it.
 *
 * **Live is what the host says, never how recently the chair spoke.** A pinned app session the app still runs, or a
 * pinned workspace the strict inventory still lists, is live however quiet it is; the owner retires one by pressing
 * Stop on it, then Recovery. A cmux chair is called gone only on a strict inventory that read whole, the same test
 * `cmux takeover` holds it to (`../supervisor/gonePredecessor.ts`). That inventory measures the WORKSPACE, not the
 * recorded session's id in it, so a listed workspace reads live even when another session now runs there: the
 * direction that never opens a second chair. The desktop app's timer runs outside cmux, which refuses it the socket,
 * so there the inventory is cmux's AppleScript one, which says gone only beside the recorded session measured not
 * running (`../cmux/appleScriptInventory.ts`).
 *
 * **The record decides, and a press never guesses past it.** No record opens a chair, whatever cmux shows pinned. A
 * record that will not read opens nothing and names the chair gate's own way back; one naming a Codex thread opens
 * nothing either, since no read a press makes measures whether that thread still runs.
 *
 * **Starting is a successor already running.** An app session running on a `fresh-supervisor-handoff-<n>` doc that
 * does not hold the pin is a chair on its way to taking it, so a second press opens no second one beside it.
 */
import type { Result } from "#lib/result.js";
import type { CmuxWorkspacePresence } from "../cmux/appleScriptInventory.js";
import type { CmuxWorkspaceSummary } from "../cmux/client.js";
import { type CmuxError, isCmuxNotRunning } from "../cmux/errors.js";
import type { AppSessionSnapshot } from "../sessionHarness/appProtocol.js";
import { type SupervisorPinTarget, supervisorPinTarget } from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { gonePredecessorLabel } from "../supervisor/gonePredecessor.js";
import { UNREADABLE_RECORD_REPAIR } from "../supervisor/recordedChairHost.js";
import { appSessionEnded, type RecoveryChairReading } from "./recoveryChair.js";
import { boundedReason } from "./recoveryCheck.js";
import { successorNumberOf } from "./recoverySuccessor.js";

/** Why a press opens nothing over a Codex holder: nothing it reads measures whether a Codex thread still runs. */
const CODEX_HOLDER_UNMEASURED =
  "no read a press makes can tell whether a Codex thread still runs, so no chair opens beside it";

/**
 * What cmux's inventory says of the workspace a cmux pin record names: its strict socket inventory, or its AppleScript
 * one when cmux refused that socket to a process it did not start (`../cmux/appleScriptInventory.ts`).
 */
export type CmuxChairPresence = CmuxWorkspacePresence;

/**
 * What a Recovery press reads of a cmux chair: a cmux PROVEN not running (`not-running`, `../cmux/errors.ts`) hosts
 * no workspace, so its chair is absent and a successor starts; every other read goes to `presence`. This reader alone
 * takes not-running as absence. A chair read as unknown here starts nothing, which is the outage a quit cmux would
 * otherwise cause. The cost is the proof's residue: a cmux crashed and not yet relaunched reads not-running too, and
 * its terminals, the chair's among them, died with it. Every other reader keeps not-running a failure
 * (`../sessionHarness/cmuxNotRunning.ts`).
 *
 * @param strict what cmux's strict inventory answered
 * @param presence the shared presence read, asked only when cmux is not proven not running
 * @returns `absent` for a cmux proven not running, else what `presence` answers
 */
export function recoveryCmuxChairPresence({
  strict,
  presence,
}: {
  strict: Result<readonly CmuxWorkspaceSummary[], CmuxError>;
  presence: () => CmuxChairPresence;
}): CmuxChairPresence {
  if (strict.isErr() && strict.error.code === "SOCKET_UNAVAILABLE" && isCmuxNotRunning({ error: strict.error })) {
    return { kind: "absent" };
  }
  return presence();
}

/** The press's verdict before the predecessor's run is read: a down one carries the chair it would replace. */
export type RecoveryChairVerdict =
  | Exclude<RecoveryChairReading, { kind: "down" }>
  | {
      readonly kind: "down";
      readonly why: string;
      readonly target?: SupervisorPinTarget;
      /** The predecessor as the app still lists it, ended, when it was an app chair the app remembers. */
      readonly listed?: AppSessionSnapshot;
    };

/** The successor already running beside a down chair, when there is one. */
function bootingSuccessor({ sessions }: { sessions: readonly AppSessionSnapshot[] }): AppSessionSnapshot | undefined {
  return sessions.find(
    (session) =>
      !appSessionEnded({ state: session.state }) && successorNumberOf({ slug: session.ledgerKey }) !== undefined,
  );
}

/** A down chair, unless a successor is already starting. */
function downOrBooting({
  sessions,
  down,
}: {
  sessions: readonly AppSessionSnapshot[];
  down: Extract<RecoveryChairVerdict, { kind: "down" }>;
}): RecoveryChairVerdict {
  const booting = bootingSuccessor({ sessions });
  if (booting !== undefined) {
    return { kind: "booting", label: booting.handle, slug: booting.ledgerKey };
  }
  return down;
}

/** The verdict for an app pin record. */
function appVerdict({
  target,
  sessions,
}: {
  target: Extract<SupervisorPinTarget, { kind: "app" }>;
  sessions: readonly AppSessionSnapshot[];
}): RecoveryChairVerdict {
  const label = gonePredecessorLabel({ target });
  const listed = sessions.find((session) => session.sessionId === target.appSessionId);
  if (listed === undefined) {
    return downOrBooting({
      down: { kind: "down", target, why: `the desktop app no longer runs the supervisor on ${label}` },
      sessions,
    });
  }
  if (!appSessionEnded({ state: listed.state })) {
    return { kind: "live", label };
  }
  return downOrBooting({
    down: { kind: "down", listed, target, why: `the supervisor on ${label} was ${listed.state}` },
    sessions,
  });
}

/** The verdict for a cmux pin record. */
function cmuxVerdict({
  target,
  sessions,
  cmux,
}: {
  target: Extract<SupervisorPinTarget, { kind: "cmux" }>;
  sessions: readonly AppSessionSnapshot[];
  cmux: CmuxChairPresence;
}): RecoveryChairVerdict {
  const label = gonePredecessorLabel({ target });
  if (cmux.kind === "listed") {
    return { kind: "live", label };
  }
  if (cmux.kind === "unreadable") {
    return {
      kind: "unknown",
      why: boundedReason({
        text: `cmux could not confirm whether the supervisor's workspace ${label} still runs: ${cmux.why}`,
      }),
    };
  }
  return downOrBooting({
    down: { kind: "down", target, why: `cmux no longer lists the supervisor's workspace ${label}` },
    sessions,
  });
}

/**
 * Read the supervisor from the pin record and its hosts.
 *
 * @param disposition the supervisor pin record, read strictly
 * @param sessions every session the desktop app runs, ended ones included
 * @param cmux what cmux's strict inventory says of the workspace a cmux record names; read only for one
 * @returns live, starting, down with the chair it would replace, or why it cannot be told
 */
export function recoveryChairVerdictOf({
  disposition,
  sessions,
  cmux,
}: {
  disposition: SupervisorPinDisposition;
  sessions: readonly AppSessionSnapshot[];
  cmux: CmuxChairPresence | undefined;
}): RecoveryChairVerdict {
  if (disposition.kind === "unreadable") {
    return {
      kind: "unknown",
      why: boundedReason({
        text: `the supervisor pin record would not read, so no chair opens; the way back: ${UNREADABLE_RECORD_REPAIR} (${disposition.why})`,
      }),
    };
  }
  if (disposition.kind === "absent") {
    return downOrBooting({ down: { kind: "down", why: "no supervisor is pinned" }, sessions });
  }
  const target = supervisorPinTarget({ pin: disposition.record });
  if (disposition.record.session.host === "codex") {
    return {
      kind: "unknown",
      why: boundedReason({
        text: `the supervisor pin record names a Codex thread on ${gonePredecessorLabel({ target })}; ${CODEX_HOLDER_UNMEASURED}`,
      }),
    };
  }
  if (target.kind === "app") {
    return appVerdict({ sessions, target });
  }
  if (cmux === undefined) {
    return {
      kind: "unknown",
      why: `cmux was not asked whether the supervisor's workspace ${target.workspaceRef} still runs`,
    };
  }
  return cmuxVerdict({ cmux, sessions, target });
}
