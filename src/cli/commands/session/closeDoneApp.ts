/**
 * `session close-done`'s act on the rows the desktop app hosts: read each session's lifecycle, close the ledger row of
 * one the app no longer runs, and close a done run's session only once two looks both read it idle. The judgement is
 * `../../../sessions/appCloseDone.ts`; this file is the app reads, the guarded close and the ledger writes around it.
 *
 * The close goes through the guarded harness (`../../../sessionHarness/openPullRequestGuard.ts`), so a done run whose
 * pull request is still open, with nothing waking on its checks, is held exactly as every other close is.
 */
import { err, type Result } from "#lib/result.js";
import { readAppLifecycle, withAppSessionHarness } from "../../../sessionHarness/appHarness.js";
import {
  type AppLifecycle,
  pauseBetweenLooks,
  twoIdleLooks,
  twoLooksDetail,
} from "../../../sessionHarness/appLifecycle.js";
import { APP_SESSION_HANDLE_PREFIX } from "../../../sessionHarness/appProtocol.js";
import { APP_SOCKET_ROOT, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import type { SessionHarnessError } from "../../../sessionHarness/errors.js";
import { guardedSessionHarness } from "../../../sessionHarness/openPullRequestGuard.js";
import type { HarnessCloseOutcome } from "../../../sessionHarness/sessionHarness.js";
import { type AppCloseDoneOutcome, decideAppRow } from "../../../sessions/appCloseDone.js";
import { isAppRow } from "../../../sessions/closeDone.js";
import type { DoneEvidence } from "../../../sessions/dispatchDoneEvidence.js";
import type { SessionItem } from "../../../sessions/session.js";
import { appendSessionEvent } from "../../../sessions/sessionStore.js";

/** The app effects the pass runs through — a plain fake in every test. */
export interface AppCloseDoneDeps {
  /** One look at one session's lifecycle. */
  readonly look: (args: { sessionId: string }) => Promise<Result<AppLifecycle, SessionHarnessError>>;
  /** The wait between a candidate's two looks. */
  readonly pause: () => Promise<void>;
  /** Close one session through the guarded harness. */
  readonly close: (args: { handle: string }) => Promise<Result<HarnessCloseOutcome, SessionHarnessError>>;
}

/**
 * The handle a row is closed by: always the session id the looks read, never the row's recorded ref, so a row whose
 * ref names another session can never prove one session idle and close a different one.
 */
function handleOf({ sessionId }: { sessionId: string }): string {
  return `${APP_SESSION_HANDLE_PREFIX}${sessionId}`;
}

/** Close a candidate once two looks read it idle, then its ledger row; or say what held it. */
async function closeCandidate({
  deps,
  dryRun,
  handle,
  home,
  nowIso,
  row,
  sessionId,
}: {
  deps: AppCloseDoneDeps;
  dryRun: boolean;
  handle: string;
  home: string;
  nowIso: string;
  row: SessionItem;
  sessionId: string;
}): Promise<AppCloseDoneOutcome> {
  const looks = await twoIdleLooks({ look: async () => deps.look({ sessionId }), pause: deps.pause });
  if (looks.kind !== "idle") {
    return { detail: twoLooksDetail({ handle, looks }), handle, kind: "held", row };
  }
  if (dryRun) {
    return { handle, kind: "closed", row };
  }
  const closed = await deps.close({ handle });
  if (closed.isErr()) {
    return { handle, kind: "close-failed", reason: closed.error.message, row };
  }
  if (closed.value.kind === "held") {
    if (closed.value.detail !== undefined) {
      return { detail: closed.value.detail, handle, kind: "held", row };
    }
    return { detail: closed.value.reason, handle, kind: "held", row };
  }
  appendSessionEvent({
    event: { kind: "closed", sessionId, sessionKey: row.sessionKey, tsIso: nowIso, workspaceRef: row.workspaceRef },
    home,
  });
  return { handle, kind: "closed", row };
}

/** Sweep one open app row. */
async function sweepAppRow({
  deps,
  dryRun,
  evidenceFor,
  home,
  nowIso,
  row,
}: {
  deps: AppCloseDoneDeps;
  dryRun: boolean;
  evidenceFor: (args: { readonly slug: string }) => DoneEvidence | undefined;
  home: string;
  nowIso: string;
  row: SessionItem;
}): Promise<AppCloseDoneOutcome> {
  const sessionId = row.sessionId;
  if (sessionId === undefined || sessionId === "") {
    return { kind: "kept", reason: "no-session-id", row };
  }
  const handle = handleOf({ sessionId });
  const first = await deps.look({ sessionId });
  if (first.isErr()) {
    return { detail: first.error.message, kind: "kept", reason: "unreadable", row };
  }
  const decision = decideAppRow({ evidenceFor, lifecycle: first.value, row });
  switch (decision.kind) {
    case "drift":
      if (!dryRun) {
        appendSessionEvent({
          event: {
            kind: "closed",
            sessionId,
            sessionKey: row.sessionKey,
            tsIso: nowIso,
            workspaceRef: row.workspaceRef,
          },
          home,
        });
      }
      return { handle, kind: "drift-closed", lifecycle: decision.lifecycle, row };
    case "kept":
      return { kind: "kept", reason: decision.reason, row };
    case "candidate":
      return closeCandidate({ deps, dryRun, handle, home, nowIso, row, sessionId });
    default: {
      const exhaustive: never = decision;
      return exhaustive;
    }
  }
}

/**
 * Sweep every open row the app hosts, in ledger order.
 *
 * @param deps the app's reads and the guarded close
 * @param dryRun whether to report only, closing nothing and writing nothing
 * @param evidenceFor reads one slug's done evidence
 * @param home the state home the ledger lives under
 * @param nowIso the instant a written close carries
 * @param rows the folded session ledger, every status
 * @returns every open app row's outcome
 */
export async function sweepAppRows({
  deps,
  dryRun,
  evidenceFor,
  home,
  nowIso,
  rows,
}: {
  deps: AppCloseDoneDeps;
  dryRun: boolean;
  evidenceFor: (args: { readonly slug: string }) => DoneEvidence | undefined;
  home: string;
  nowIso: string;
  rows: readonly SessionItem[];
}): Promise<readonly AppCloseDoneOutcome[]> {
  const outcomes: AppCloseDoneOutcome[] = [];
  for (const row of rows.filter((candidate) => candidate.status === "open" && isAppRow({ row: candidate }))) {
    outcomes.push(await sweepAppRow({ deps, dryRun, evidenceFor, home, nowIso, row }));
  }
  return outcomes;
}

/**
 * The production app effects: the installed app's socket, read per look, and a close through the guarded harness.
 *
 * @param home the state home the guard's reads look in
 * @returns the deps
 */
export function productionAppCloseDoneDeps({ home }: { home: string }): AppCloseDoneDeps {
  const transport = socketAppTransport({ root: APP_SOCKET_ROOT });
  return {
    close: async ({ handle }) =>
      withAppSessionHarness({
        body: async ({ harness }) => {
          const guarded = guardedSessionHarness({ harness, home });
          const target = await guarded.resolve({ handle });
          if (target.isErr()) {
            return err(target.error);
          }
          return guarded.close({ target: target.value });
        },
      }),
    look: async ({ sessionId }) => readAppLifecycle({ sessionId, transport }),
    pause: pauseBetweenLooks,
  };
}
