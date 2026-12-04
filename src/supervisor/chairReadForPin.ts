/**
 * Read the chair wherever the supervisor-pin record says it is hosted, and call a recorded chair GONE only on a
 * positive answer.
 *
 * The record decides who the chair is (`./recordedChairTarget.ts`); no record, an unreadable one or a Codex holder reads
 * unresolved with no cmux or app call, so a pinned, titled cmux workspace with no record behind it is never judged. The
 * app arm goes through the desktop app: it vouches for the pinned session's origin, and only its answered whole list
 * can call the chair gone. A cmux record goes through the record-located walk in `./chairRead.ts`, and only cmux's
 * strict inventory can call the recorded workspace gone. Every judgement is in `./chairGate.ts`; why gone must be
 * positive is its header's "When the recorded chair is gone".
 */
import { readProcessStarts } from "../fleet/processStarts.js";
import { readAppLifecycle } from "../sessionHarness/appHarness.js";
import { verifyAppSessionOrigin } from "../sessionHarness/appSessionOrigin.js";
import { APP_SOCKET_ROOT, type AppTransport, socketAppTransport } from "../sessionHarness/appSocketTransport.js";
import { type CmuxHostSurface, withCmuxSessionHost } from "../sessionHarness/cmuxHost.js";
import {
  type AppSupervisorPinRecord,
  type ClaudeCmuxSupervisorPin,
  supervisorPinLabel,
} from "../sessions/supervisorPin.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import type { ChairRead } from "./chairGate.js";
import { readCallerChairSession, readChairThrough } from "./chairRead.js";
import type { ReadProcessStarts } from "./chairRecords.js";
import { goneCmuxConfirmation, gonePredecessorLabel } from "./gonePredecessor.js";
import { CODEX_PIN_HAS_NO_CLAUDE_CHAIR, recordedChairTarget } from "./recordedChairTarget.js";

/**
 * Read a chair the desktop app hosts: the app vouches that the pinned app session is live, is Claude's, and runs
 * exactly the vendor session the pin names (`session.origin`, the same binding `cmux pin` checks), and then that
 * session's own transcript is judged. One app session is one vendor session, so the cmux rule of judging every tab in
 * the workspace has nothing to apply to here.
 *
 * Every way this cannot see is `app-chair-unread` and refuses. It is never `cmux-unanswered`: that cause alone opens
 * the caller-only pass, and an app that does not answer must not open it.
 *
 * @param pin the app arm of the supervisor-pin record
 * @param claudeHome the resolved `~/.claude`
 * @param transport the app's control-plane channel: the socket in production, a plain fake in a test
 * @returns the one session and its verdict, or why the app chair could not be read
 */
export async function readAppChairThrough({
  pin,
  claudeHome,
  transport,
}: {
  pin: AppSupervisorPinRecord;
  claudeHome: string;
  transport: AppTransport;
}): Promise<ChairRead> {
  const label = supervisorPinLabel({ pin });
  if (pin.session.host !== "claude-code") {
    return { cause: "codex-chair", kind: "unresolved", why: `${label}: ${CODEX_PIN_HAS_NO_CLAUDE_CHAIR}` };
  }
  const vouched = await verifyAppSessionOrigin({
    claim: { appSessionId: pin.appSessionId, session: pin.session },
    transport,
  });
  if (vouched.isErr()) {
    const unvouched = `the desktop app did not vouch for the pinned chair ${label} (${vouched.error.message})`;
    if (vouched.error.code !== "APP_SESSION_ORIGIN_REFUSED") {
      return { cause: "app-chair-unread", kind: "unresolved", why: unvouched };
    }
    return readRefusedAppChair({ appSessionId: pin.appSessionId, label, transport, unvouched });
  }
  const caller = readCallerChairSession({
    claudeHome,
    disposition: { kind: "pin", record: pin },
    sessionId: pin.session.id,
  });
  if (caller.verdict.kind === "unreadable") {
    return {
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `the pinned chair ${label} is live, but ${caller.verdict.why}`,
    };
  }
  return {
    directory: vouched.value.session.directory,
    kind: "resolved",
    location: { appSessionId: pin.appSessionId, kind: "app" },
    sessions: [{ pid: undefined, sessionId: pin.session.id, verdict: caller.verdict }],
  };
}

/**
 * Tell a GONE app chair from a live one the app would not vouch for, once the app has refused the origin claim.
 *
 * `ORIGIN_REFUSED` alone is not absence: the app answers it for a session it no longer hosts, but also for a live one
 * whose vendor or vendor session does not match the claim, or one that failed (`desktop/src/sessionOrigin.ts`). So the
 * app's WHOLE list is read, every state (`readAppLifecycle`): only an answered list on which the session is `absent` —
 * never hosted by this run of the app, or `closed` — is gone. A session the list still carries in any other state, and
 * every way the list itself cannot be read, stays `app-chair-unread` and refuses.
 *
 * @param appSessionId the pinned app session
 * @param label the pinned chair as `app:<id>`
 * @param transport the app's control-plane channel
 * @param unvouched the origin refusal, as the unread line prints it
 * @returns the gone-chair read, or the unread one naming what the list answered
 */
async function readRefusedAppChair({
  appSessionId,
  label,
  transport,
  unvouched,
}: {
  appSessionId: string;
  label: string;
  transport: AppTransport;
  unvouched: string;
}): Promise<ChairRead> {
  const lifecycle = await readAppLifecycle({ sessionId: appSessionId, transport });
  if (lifecycle.isErr()) {
    return {
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `${unvouched}; whether ${label} is gone could not be read (${lifecycle.error.message})`,
    };
  }
  if (lifecycle.value !== "absent") {
    return {
      cause: "app-chair-unread",
      kind: "unresolved",
      why: `${unvouched}; the app still lists ${label} as ${lifecycle.value}, so it is not gone`,
    };
  }
  return {
    cause: "gone-chair",
    chairLabel: label,
    kind: "unresolved",
    why: `the desktop app answered that it hosts no live session ${label}`,
  };
}

/**
 * Read the chair wherever the supervisor-pin record says it is hosted: the app arm through the desktop app, a cmux
 * record through its own workspace and session id. No record, an unreadable one, or a Codex holder reads unresolved
 * with no cmux or app call.
 *
 * @param claudeHome the resolved `~/.claude`
 * @param disposition the strict pin read
 * @returns the chair read
 */
export async function readChairForPin({
  claudeHome,
  disposition,
}: {
  claudeHome: string;
  disposition: SupervisorPinDisposition;
}): Promise<ChairRead> {
  const target = recordedChairTarget({ disposition });
  if (target.kind === "unresolved") {
    return target;
  }
  if (target.kind === "app") {
    return readAppChairThrough({
      claudeHome,
      pin: target.pin,
      transport: socketAppTransport({ root: APP_SOCKET_ROOT }),
    });
  }
  return readRecordedCmuxChair({ claudeHome, pin: target.pin });
}

/**
 * Read the recorded cmux chair, and call it GONE only on cmux's strict word.
 *
 * The record-located walk runs first (`readChairThrough`). Only when it answers `chair-host-unmeasured` — the recorded
 * workspace unlisted, or the recorded session not live in it — is the STRICT inventory asked (`goneCmuxConfirmation`,
 * the same confirmation `cmux takeover` reads for a gone predecessor): the everyday list drops a malformed row, so its
 * silence about a workspace is never absence. A strict inventory that lists the workspace, or that cannot be read,
 * leaves the read as it was, its reason appended; a recorded session not live in a workspace cmux still lists is
 * therefore never gone.
 *
 * @param claudeHome the resolved `~/.claude`
 * @param client the cmux workspace listings and workspace-top call
 * @param pin the cmux record naming the chair's session and the workspace that locates it
 * @param readStarts the process table's start stamp per pid
 * @returns the chair read, `gone-chair` when the strict inventory confirms the recorded workspace absent
 */
export async function readCmuxChairForPinThrough({
  claudeHome,
  client,
  pin,
  readStarts,
}: {
  claudeHome: string;
  client: Pick<CmuxHostSurface, "listWorkspaces" | "listWorkspacesStrict" | "workspaceTop">;
  pin: ClaudeCmuxSupervisorPin;
  readStarts: ReadProcessStarts;
}): Promise<ChairRead> {
  const read = await readChairThrough({ claudeHome, client, pin, readStarts });
  if (read.kind !== "unresolved" || read.cause !== "chair-host-unmeasured") {
    return read;
  }
  const target = { kind: "cmux" as const, workspaceId: pin.workspaceId, workspaceRef: pin.workspaceRef };
  const confirmed = goneCmuxConfirmation({ inventory: await client.listWorkspacesStrict(), target });
  if (confirmed.isErr()) {
    return { ...read, why: `${read.why}; not called gone (${confirmed.error.message})` };
  }
  return {
    cause: "gone-chair",
    chairLabel: gonePredecessorLabel({ target }),
    kind: "unresolved",
    why: `cmux's strict inventory lists no workspace ${pin.workspaceRef}`,
  };
}

/**
 * Read the recorded cmux chair over one cmux connection.
 *
 * @param claudeHome the resolved `~/.claude`
 * @param pin the cmux record naming the chair's session and the workspace that locates it
 * @returns the recorded session and its verdict, or why it could not be read
 */
async function readRecordedCmuxChair({
  claudeHome,
  pin,
}: {
  claudeHome: string;
  pin: ClaudeCmuxSupervisorPin;
}): Promise<ChairRead> {
  try {
    return await withCmuxSessionHost<ChairRead>({
      body: ({ host }) => readCmuxChairForPinThrough({ claudeHome, client: host, pin, readStarts: readProcessStarts }),
    });
  } catch (error: unknown) {
    // A socket that will not open comes back as a typed SOCKET_UNAVAILABLE above; a throw is a fault, not silence.
    return { cause: "cmux-error", kind: "unresolved", why: `cmux could not be reached (${String(error)})` };
  }
}
