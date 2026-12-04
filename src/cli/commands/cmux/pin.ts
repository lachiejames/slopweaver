/**
 * `slopweaver cmux pin` / `slopweaver cmux unpin` — record THIS session as the supervisor, and show it in cmux's
 * sidebar, without the owner's own click.
 *
 * The record is what makes a session the supervisor (`../../../supervisor/authority.ts`); the sidebar pin is what
 * `workspace.action`'s own `pin`/`unpin` actions write, and it is display. A bare pin records the caller's own
 * session, in its own cmux workspace (`./pinWorkspace.ts`) or its own app session (`./pinApp.ts`); `--workspace` may
 * name only that same workspace. Every arm runs under the supervisor-pin lock (`../../../supervisor/pinLock.ts`).
 */
import { join } from "node:path";

import { err, type Result } from "#lib/result.js";

import { liveSeatsFromScan } from "../../../fleet/liveSeat.js";
import { readProcessStarts } from "../../../fleet/processStarts.js";
import { slopweaverHome } from "../../../homeDir.js";
import { logger } from "../../../lib/logger.js";
import { readProcessTableWhole } from "../../../live/standing/inspect.js";
import { type AppSessionClaim, appSessionClaim } from "../../../sessionHarness/appSessionOrigin.js";
import { APP_SOCKET_ROOT, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { listCmuxWorkspacesThrough, withCmuxSessionHost } from "../../../sessionHarness/cmuxHost.js";
import { scanSessions } from "../../../sessions/liveSessionStore.js";
import type { SessionRecord } from "../../../sessions/liveSessions.js";
import { readSupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { claudeHomeDir } from "../../../supervisor/chairRead.js";
import { acquireSupervisorPinLock, type HoldSupervisorPinLock } from "../../../supervisor/pinLock.js";
import type { PinPlan } from "../../../supervisor/pinPlan.js";
import {
  ancestorPids,
  type RecordedSessionLiveness,
  recordedSessionLivenessOf,
  reRecordLine,
} from "../../../supervisor/reRecord.js";
import { detectSupervisorSession, type VisibleSupervisorSession } from "../../../supervisor/session.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { parseCmuxVerb, stringFlag } from "./core.js";
import { pinAppSession } from "./pinApp.js";
import { pinCmuxWorkspace } from "./pinWorkspace.js";
import { forgetUnpinnedSupervisor, recordAppSupervisorPin, recordSupervisorPin } from "./recordPin.js";
import { targetWorkspaceId } from "./run.js";
import { keptRecordLine, keptUnreadRecordLine, unpinCmuxWorkspace } from "./unpinWorkspace.js";

/** The production supervisor-pin lock: the resolved home's, stamped now. */
const holdPinLock: HoldSupervisorPinLock = () =>
  acquireSupervisorPinLock({ home: slopweaverHome(), nowIso: new Date().toISOString() });

/**
 * `cmux pin` — record this session as the supervisor at its own location, refusing a record naming another session
 * elsewhere (that move is `cmux takeover`).
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export async function runCmuxPin(argv: readonly string[]): Promise<number> {
  const parsed = parseCmuxVerb({ argv, verb: "pin" });
  if (typeof parsed === "number") {
    return parsed;
  }
  const workspaceRef = stringFlag({ name: "workspace", parsed });
  // A bare pin from inside an app-hosted session records that session; `--workspace` always names a cmux workspace.
  if (workspaceRef === undefined) {
    const claim = appSessionClaim({ detection: detectSupervisorSession({ env: process.env }), env: process.env });
    if (claim.isErr()) {
      logger.error({ msg: `cmux pin: ${claim.error.message}` });
      return EXIT_ERROR;
    }
    if (claim.value !== undefined) {
      return runAppPin({ claim: claim.value });
    }
  }
  return runCmuxWorkspacePin({ workspaceRef });
}

/**
 * The line a pin prints for what it recorded: a re-record names both sessions; anything else names the location.
 *
 * @param plan what the pin performed
 * @param where the recorded location: a workspace ref or `app:<id>`
 * @param session the caller's session, which the record names now
 * @returns the one line
 */
function recordedLine({
  plan,
  where,
  session,
}: {
  plan: PinPlan;
  where: string;
  session: VisibleSupervisorSession;
}): string {
  if (plan.kind === "re-record") {
    return `cmux pin: ${reRecordLine({ from: plan.from, to: session, where })}`;
  }
  if (plan.kind === "already-recorded") {
    return `cmux pin: the record already names this session as the supervisor at ${where}; its record is unchanged`;
  }
  if (plan.kind === "relocate") {
    return `cmux pin: moved this session's supervisor record to ${where}`;
  }
  return `cmux pin: recorded this session as the supervisor at ${where}`;
}

/**
 * The cmux arm of `cmux pin`: pin this process's own workspace and record its session, refusing `--workspace` naming
 * any other.
 *
 * @param workspaceRef the `--workspace` value, or `undefined` for this process's own workspace
 * @returns the process exit code
 */
async function runCmuxWorkspacePin({ workspaceRef }: { workspaceRef: string | undefined }): Promise<number> {
  const pinned = await withCmuxSessionHost({
    // Every failure stays its own typed value until the one line below that prints it. The inventory, the record
    // check, the pin and the record write are one critical section under the supervisor-pin lock.
    body: ({ harness, host }) =>
      pinCmuxWorkspace({
        deps: {
          detection: detectSupervisorSession({ env: process.env }),
          holdPinLock,
          listWorkspaces: () => listCmuxWorkspacesThrough({ harness }),
          nowIso: () => new Date().toISOString(),
          pinWorkspace: (options) => host.pinWorkspace(options),
          readDisposition: () => readSupervisorPinDisposition(),
          recordPin: ({ detection, nowIso, rerecordedFrom, workspaceId, workspaceRef: ref }) =>
            recordSupervisorPin({
              detection,
              nowIso,
              workspaceId,
              workspaceRef: ref,
              ...(rerecordedFrom === undefined ? {} : { rerecordedFrom }),
            }),
          recordedSessionLiveness: readRecordedSessionLiveness,
          targetWorkspaceId: ({ workspaceRef: named }) =>
            targetWorkspaceId({ env: process.env, harness, workspaceRef: named }),
          unpinWorkspace: (options) => host.unpinWorkspace(options),
        },
        workspaceRef,
      }),
  });
  if (pinned.isErr()) {
    logger.error({ msg: `cmux pin: ${pinned.error.message}` });
    return EXIT_ERROR;
  }
  const { cleared, plan, ref, session, uncleared } = pinned.value;
  logger.out({ line: `cmux pin: pinned ${ref}` });
  logger.out({ line: recordedLine({ plan, session, where: ref }) });
  for (const stale of cleared) {
    logger.out({ line: `cmux pin: took down the stale pin on ${stale}, which the record does not name` });
  }
  for (const stale of uncleared) {
    logger.error({
      msg: `cmux pin: the stale pin on ${stale.ref} would not come down (${stale.why}); it names nobody`,
    });
  }
  return EXIT_OK;
}

/**
 * The app arm of `cmux pin`, over the production seams: the app's socket and the strict pin record. No cmux call.
 *
 * @param claim the app session this process claims
 * @returns the process exit code
 */
async function runAppPin({ claim }: { claim: AppSessionClaim }): Promise<number> {
  const pinned = await pinAppSession({
    claim,
    deps: {
      holdPinLock,
      nowIso: () => new Date().toISOString(),
      readDisposition: () => readSupervisorPinDisposition(),
      record: ({ appSessionId, session, nowIso, rerecordedFrom }) =>
        recordAppSupervisorPin({
          appSessionId,
          nowIso,
          session,
          ...(rerecordedFrom === undefined ? {} : { rerecordedFrom }),
        }),
      recordedSessionLiveness: readRecordedSessionLiveness,
      transport: socketAppTransport({ root: APP_SOCKET_ROOT }),
    },
  });
  if (pinned.isErr()) {
    logger.error({ msg: `cmux pin: ${pinned.error.message}` });
    return EXIT_ERROR;
  }
  if (!pinned.value.wrote) {
    logger.out({ line: `cmux pin: ${pinned.value.label} is already recorded as the supervisor` });
    return EXIT_OK;
  }
  logger.out({ line: recordedLine({ plan: pinned.value.plan, session: claim.session, where: pinned.value.label }) });
  return EXIT_OK;
}

/**
 * `cmux unpin` — unpin a workspace. Idempotent: unpinning an already-unpinned workspace is a no-op success,
 * since a caller (a handoff's successor, unpinning its predecessor before pinning itself) cannot know which
 * state it is in without a read it has no other reason to make. The record it names is forgotten only from its own
 * session or once that session is measured gone (`./unpinWorkspace.ts`); otherwise — or when the record will not
 * read — the flag comes down and the record stays, said on stdout.
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export async function runCmuxUnpin(argv: readonly string[]): Promise<number> {
  const parsed = parseCmuxVerb({ argv, verb: "unpin" });
  if (typeof parsed === "number") {
    return parsed;
  }
  const detection = detectSupervisorSession({ env: process.env });
  const unpinned = await withCmuxSessionHost({
    body: ({ harness, host }) =>
      unpinCmuxWorkspace({
        deps: {
          caller: detection.kind === "active" ? detection.session : undefined,
          forgetRecord: ({ decided }) => forgetUnpinnedSupervisor({ decided }),
          holdPinLock,
          label: async ({ workspaceId }) => {
            const resolved = await harness.resolve({ handle: workspaceId });
            return resolved.isOk() ? resolved.value.session.handle : workspaceId;
          },
          readDisposition: () => readSupervisorPinDisposition(),
          recordedSessionLiveness: readRecordedSessionLiveness,
          targetWorkspaceId: ({ workspaceRef }) => targetWorkspaceId({ env: process.env, harness, workspaceRef }),
          unpinWorkspace: (options) => host.unpinWorkspace(options),
        },
        workspaceRef: stringFlag({ name: "workspace", parsed }),
      }),
  });
  if (unpinned.isErr()) {
    logger.error({ msg: `cmux unpin: ${unpinned.error.message}` });
    return EXIT_ERROR;
  }
  const { label, record } = unpinned.value;
  logger.out({ line: `cmux unpin: unpinned ${label}` });
  if (record.kind === "kept") {
    logger.out({ line: keptRecordLine({ recorded: record.recorded, why: record.why }) });
    return EXIT_OK;
  }
  if (record.kind === "kept-unread") {
    logger.out({ line: keptUnreadRecordLine({ why: record.why }) });
    return EXIT_OK;
  }
  return record.stale === "failed" ? EXIT_ERROR : EXIT_OK;
}

/**
 * Whether the recorded session still runs anywhere but this process's own tree, read from this machine now — the
 * effectful read a re-record's liveness check takes (`../../../supervisor/reRecord.ts`): Claude Code's session
 * registry joined to the running processes, exactly as `../../../fleet/liveSeat.ts` reads a live seat, and the
 * caller's own ancestry, so the caller's own process — which may still carry the old id after a `/clear` — never
 * counts as the recorded session running elsewhere. Every read that will not answer makes the liveness unmeasured,
 * which refuses the re-record.
 *
 * @param session the session the record names
 * @returns gone, alive with its pid, or unmeasured with why
 */
function readRecordedSessionLiveness({ session }: { session: VisibleSupervisorSession }): RecordedSessionLiveness {
  const table = readProcessTableWhole();
  if (table.isErr()) {
    return { kind: "unmeasured", why: table.error.message };
  }
  const read = readProcessStarts();
  const live: Result<readonly SessionRecord[], string> =
    "why" in read
      ? err(read.why)
      : liveSeatsFromScan({
          scan: scanSessions({ sessionsDir: join(claudeHomeDir(), "sessions") }),
          starts: read.starts,
        });
  return recordedSessionLivenessOf({
    live,
    ownPids: ancestorPids({ pid: process.pid, rows: table.value }),
    session,
  });
}

export const cmuxPinCommand = defineCommand({ run: runCmuxPin });

export const cmuxUnpinCommand = defineCommand({ run: runCmuxUnpin });
