/**
 * Write the supervisor pin record naming THIS session — the write half of `sessions/supervisorPin.ts`, shared by
 * `cmux pin` and `cmux takeover`.
 *
 * The record is what makes a session the supervisor (`../../../supervisor/authority.ts`); cmux's `pinned` flag is
 * display. So a write that fails is a FAILED PIN, never a logged aside: it returns an error, and the cmux arm of the
 * caller rolls its own flag back rather than leaving a pinned workspace the record does not name
 * (`./pinWorkspace.ts`, `./takeoverSteps.ts`). It only ever records the CALLER'S own session, located at the caller's
 * own workspace or vouched app session; `cmux pin --workspace <other>` is refused before it reaches here, because this
 * process cannot prove which vendor session runs in another workspace.
 *
 * Two records come out of one pin, for two different questions. `sessions/supervisor-pin.json` is REPLACED
 * atomically and answers "is this session the supervisor". `sessions/supervisor-chain.jsonl` is APPENDED and answers
 * "which sessions have been", which is what `supervisor intake` walks to audit a week
 * (`../../../supervisor/chain.ts` carries the measurement that forced it). A re-record's link names the session it
 * replaced (`rerecordedFrom`), so the chain shows the seat stayed put rather than moving by takeover.
 */
import { ok, type Result } from "#lib/result.js";
import { safeFs } from "#lib/safeBoundary.js";
import { logger } from "../../../lib/logger.js";
import {
  type AppSupervisorPinRecord,
  type CmuxSupervisorPinRecord,
  type SupervisorPinRecord,
  type SupervisorPinTarget,
} from "../../../sessions/supervisorPin.js";
import { forgetSupervisorPin, supervisorPinPath, writeSupervisorPin } from "../../../sessions/supervisorPinStore.js";
import { appendSupervisorLink } from "../../../supervisor/chainStore.js";
import type { SupervisorSessionDetection, VisibleSupervisorSession } from "../../../supervisor/session.js";
import { buildSupervisorLink } from "../../../supervisor/supervisorLink.js";

/** A detection that named exactly one visible session — the only kind a record is written for. */
export type ActiveSupervisorDetection = Extract<SupervisorSessionDetection, { kind: "active" }>;

/**
 * Write the supervisor pin record naming the caller's own session in the caller's own cmux workspace.
 *
 * @param workspaceId cmux's id for the caller's own workspace, which the record locates the session by
 * @param workspaceRef the workspace's addressable ref, for a human reading the file
 * @param detection the visible session this process runs in, detected once at the verb's boundary
 * @param nowIso the instant to stamp the record with
 * @param rerecordedFrom on a re-record, the session the record named at this workspace before
 * @param home the state home (defaults to the resolved home)
 * @returns ok once the record is durable, or why it would not write
 */
export function recordSupervisorPin({
  workspaceId,
  workspaceRef,
  detection,
  nowIso,
  rerecordedFrom,
  home,
}: {
  workspaceId: string;
  workspaceRef: string;
  detection: ActiveSupervisorDetection;
  nowIso: string;
  rerecordedFrom?: VisibleSupervisorSession;
  home?: string;
}): Result<void, string> {
  const { session } = detection;
  // A Codex holder's home rides on both records, so its rollout is read from the home it was written to.
  const codexHome = detection.codexHome === undefined ? {} : { codexHome: detection.codexHome };
  const record: CmuxSupervisorPinRecord = { pinnedAtIso: nowIso, session, workspaceId, workspaceRef, ...codexHome };
  const wrote = writeRecord({ home, record });
  if (wrote.isErr()) {
    return wrote;
  }
  appendChainLink({
    ...codexHome,
    home,
    nowIso,
    rerecordedFrom,
    session,
    target: { kind: "cmux", workspaceId, workspaceRef },
  });
  return ok(undefined);
}

/**
 * Write the supervisor-pin record naming the calling session the desktop app hosts.
 *
 * The caller must have verified the app session id is its own first (`verifyAppSessionOrigin`), because this
 * write is what the depth guard and the chair gate then read as the chair. It moves no cmux pin, launches
 * nothing and renames nothing: an app-hosted chair has no workspace to pin. It records no Codex home: its caller
 * holds the session, not the detection, so an app-hosted Codex chair's owner turns read as unrecorded until it does.
 *
 * @param appSessionId the desktop control plane's id for the caller's own hosted session, origin-verified
 * @param session the vendor session inside it, as detected at the verb's boundary
 * @param nowIso the instant to stamp the record with
 * @param rerecordedFrom on a re-record, the session the record named at this app session before
 * @param home the state home (defaults to the resolved home)
 * @returns ok once the record is durable, or why it would not write
 */
export function recordAppSupervisorPin({
  appSessionId,
  session,
  nowIso,
  rerecordedFrom,
  home,
}: {
  appSessionId: string;
  session: VisibleSupervisorSession;
  nowIso: string;
  rerecordedFrom?: VisibleSupervisorSession;
  home?: string;
}): Result<void, string> {
  const record: AppSupervisorPinRecord = { appSessionId, pinnedAtIso: nowIso, session };
  const wrote = writeRecord({ home, record });
  if (wrote.isErr()) {
    return wrote;
  }
  appendChainLink({ home, nowIso, rerecordedFrom, session, target: { appSessionId, kind: "app" } });
  return ok(undefined);
}

/** Replace the pin record atomically, turning a throw into the error the caller rolls back on. */
function writeRecord({
  home,
  record,
}: {
  home: string | undefined;
  record: SupervisorPinRecord;
}): Result<void, string> {
  const at = home === undefined ? {} : { home };
  // The boundary authors the message (operation, path, cause), so this module forwards it rather than minting a shape.
  return safeFs({
    execute: () => {
      writeSupervisorPin({ record, ...at });
    },
    operation: "write the supervisor pin record",
    path: supervisorPinPath(at),
  }).mapErr((error) => error.message);
}

/** What removing a stale supervisor-pin record came to. */
export type StaleRecordOutcome = "removed" | "absent" | "failed";

/**
 * After a successful unpin, remove the supervisor-pin record the unpin's own strict read, under the lock, decided to
 * forget (`./unpinWorkspace.ts`), saying so on stderr when it would not go. It judges nothing itself: a file no longer
 * holding exactly that record is left alone. `cmux unpin` turns `failed` into its exit code, because a stale record
 * is what lets a former chair pass the chair gate.
 *
 * @param decided the record the unpin decided to forget
 * @param home the state home (defaults to the resolved home)
 * @returns removed, absent when the file no longer holds that record, or failed when it does and would not go
 */
export function forgetUnpinnedSupervisor({
  decided,
  home,
}: {
  decided: SupervisorPinRecord;
  home?: string;
}): StaleRecordOutcome {
  try {
    return forgetSupervisorPin({ decided, ...(home === undefined ? {} : { home }) }) ? "removed" : "absent";
  } catch (error: unknown) {
    logger.error({
      msg:
        `cmux unpin: the supervisor-pin record the unpin left stale could not be removed — ` +
        `${String(error)}; remove ${supervisorPinPath(home === undefined ? {} : { home })} by hand`,
    });
    return "failed";
  }
}

/**
 * Append this pin to the supervisor-chain journal, so a later audit can read the session after it has been
 * replaced in the pin record.
 *
 * Separate from the pin write and never able to fail it: the record is already durable, and the chain is history,
 * never a holder. A missed link shows up as a chain gap, which `../../../supervisor/chain.ts`'s coverage states out
 * loud — and `slopweaver supervisor chain --rescan` recovers it from the transcript.
 *
 * @param session the visible session that just took the pin
 * @param target where it is hosted: its cmux workspace or its desktop-app session
 * @param nowIso the instant the pin moved
 * @param home the state home (defaults to the resolved home)
 * @param codexHome a Codex holder's absolute `CODEX_HOME`, when its process named one
 * @param rerecordedFrom on a re-record, the session the record named at this location before
 */
function appendChainLink({
  session,
  target,
  nowIso,
  home,
  codexHome,
  rerecordedFrom,
}: {
  session: VisibleSupervisorSession;
  target: SupervisorPinTarget;
  nowIso: string;
  home: string | undefined;
  codexHome?: string;
  rerecordedFrom: VisibleSupervisorSession | undefined;
}): void {
  const built = buildSupervisorLink({
    pinnedAtIso: nowIso,
    session,
    source: "pin",
    target,
    ...(codexHome === undefined ? {} : { codexHome }),
    ...(rerecordedFrom === undefined ? {} : { rerecordedFrom }),
  });
  if (built.isErr()) {
    logger.error({ msg: `cmux pin: the supervisor chain was not extended — ${built.error.message}` });
    return;
  }
  try {
    appendSupervisorLink({ link: built.value, ...(home === undefined ? {} : { home }) });
  } catch (error: unknown) {
    logger.error({
      msg: `cmux pin: the record was written, but extending the supervisor chain failed — ${String(error)}`,
    });
  }
}
