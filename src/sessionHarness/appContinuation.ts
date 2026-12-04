/**
 * Whether a spawn continues an app session it opened before, and on what — decided BEFORE a Codex seat is routed.
 *
 * Two facts the run journal cannot give. First, WHICH act: an open app ledger row for the slug is the strongest
 * continuity evidence there is, and it exists even when the run journal never reached `started` (a pickup delivered
 * whose `handover start` never ran), so the row selects `resume` whatever phase the journal reads
 * ({@link launchActForSpawn}); the pickup LINE stays journal-driven (`../cmux/pickupCommand.ts`), so such a seat is
 * resumed on its own transcript and still sent `handover start`. Second, ON WHAT: the app refuses a resume whose routed
 * login differs from the one the session opened on (`desktop/src/sessionResume.ts`), and the session ledger records no
 * `$CODEX_HOME`, so the spawn asks the app what its recovery journal recorded ({@link inspectRecordedLaunch}) and the
 * Codex seat decision keeps that home rather than routing the plan afresh (`../codex/seatDecision.ts`).
 */
import { err, ok, type Result } from "#lib/result.js";

import { foldSessions, type SessionItem } from "../sessions/session.js";
import { newestAppSessionForSlug, openAppSessionForSlug, recordedHarnessForSlug } from "../sessions/sessionRow.js";
import { readSessionLogTextChecked } from "../sessions/sessionStore.js";
import { slugLedgerEvents } from "../sessions/slugLedger.js";
import type { AppLaunchSpec, AppSessionSnapshot } from "./appProtocol.js";
import type { AppTransport } from "./appSocketTransport.js";
import {
  type HarnessLaunchOperation,
  type SessionHarnessError,
  SessionHarnessErrors,
  type SessionLaunchFailedError,
} from "./errors.js";
import type { HarnessName } from "./harnessChoice.js";
import { DEFAULT_HARNESS } from "./harnessName.js";

/** An inspection reads one journal: one bounded answer, no worker started. */
const INSPECT_TIMEOUT_MS = 60_000;

/**
 * What a spawn does about the app session its slug's open ledger row records.
 *
 * `none`: no open app row, so the journal's act decides and a new card opens. `resume`: continue `sessionId` on the
 * login it opened on. `fresh`: the row stands, but the plan it opened on cannot take the seat now, so a NEW session
 * opens on a newly routed plan — `previousSessionId`'s transcript does not continue, and its ledger row is left open,
 * because a plan being unavailable proves nothing about whether that session or transcript is gone.
 */
export type AppContinuationPlan =
  | { readonly kind: "none" }
  | { readonly kind: "resume"; readonly sessionId: string }
  | {
      readonly kind: "fresh";
      readonly previousSessionId: string;
      /** The `$CODEX_HOME` the previous session opened on. */
      readonly previousCodexHome: string;
      readonly reason: string;
    };

/**
 * The app session a spawn continues, from the ledger: the newest OPEN app row keyed by the slug
 * (`../sessions/sessionRow.ts`'s `openAppSessionForSlug`, whose rule this keeps: ledger order, newest first, and a
 * newest row with no id names nothing even when an older row behind it has one). An unreadable line is skipped unless it
 * carries the slug (`../sessions/slugLedger.ts`), and a ledger that exists and will not read is an error: read as empty it would
 * name no session, and the spawn would open a fresh card beside the transcript it should have continued.
 *
 * @param home the state home the ledger lives under, or undefined for the environment's own
 * @param slug the handover slug the spawn is for
 * @returns the app's own id for the session, undefined when the slug holds no open app row, or why the ledger did
 *   not read
 */
export function continuedAppSession({
  home,
  slug,
}: {
  home: string | undefined;
  slug: string;
}): Result<string | undefined> {
  return slugLedger({ home, question: `whether ${slug} has an app session to continue`, slug }).map((items) =>
    openAppSessionForSlug({ items, slug }),
  );
}

/**
 * The folded ledger for a decision about one slug: an unreadable ledger, or a torn line carrying the slug
 * (`../sessions/slugLedger.ts`), is an error naming `question`, never an empty ledger.
 *
 * @param home the state home the ledger lives under, or undefined for the environment's own
 * @param slug the handover slug the decision is about
 * @param question what the decision needs the ledger for, named in the refusal
 * @returns the folded rows, newest first, or why they cannot be trusted
 */
function slugLedger({
  home,
  question,
  slug,
}: {
  home: string | undefined;
  question: string;
  slug: string;
}): Result<readonly SessionItem[]> {
  return readSessionLogTextChecked(home === undefined ? {} : { home })
    .mapErr((why) => [`${why.join("; ")}, so ${question} is unknown`])
    .andThen((text) => slugLedgerEvents({ question, slug, text }))
    .map((events) => foldSessions({ events }));
}

/**
 * The command that closes an open seat, naming its workspace when its row recorded one and a placeholder when not.
 *
 * @param workspaceRef the handle the open row recorded, absent on a row no spawn wrote one for
 * @param harness the harness that hosts the seat
 * @returns the `cmux close` invocation that closes the seat and its row
 */
function closeCommand({ workspaceRef, harness }: { workspaceRef: string | undefined; harness: HarnessName }): string {
  if (workspaceRef === undefined) {
    return `slopweaver cmux close <workspace> --harness ${harness}`;
  }
  return `slopweaver cmux close ${workspaceRef} --harness ${harness}`;
}

/**
 * Where a `cmux spawn` opens, read off the slug's newest ledger row in every case. With no `--harness`: the row's
 * harness (a run already seated on cmux stays there, as a wake's reseat does), else {@link DEFAULT_HARNESS} for a slug
 * no row names — only a brand-new run follows the default. With one named: that harness, when no row names the slug,
 * the newest row is closed, or it records that same harness. A named harness that differs from an OPEN row's is
 * refused, because it would put a second live seat on one run — on the supervisor's own slug, a second chair. Moving a
 * run stays possible in two steps: close the seat, which closes its row, then spawn on the new harness. A ledger that
 * will not read refuses rather than guessing either way.
 *
 * @param named the harness `--harness` named, `undefined` when it was omitted
 * @param home the state home the ledger lives under, or undefined for the environment's own
 * @param slug the handover slug the spawn is for
 * @returns the harness to open on, or why the slug's ledger did not read or the named harness would seat the run twice
 */
export function recordedSpawnHarness({
  named,
  home,
  slug,
}: {
  named: HarnessName | undefined;
  home: string | undefined;
  slug: string;
}): Result<HarnessName> {
  return slugLedger({ home, question: `which harness ${slug} was seated on`, slug }).andThen((items) => {
    const newest = items.find((row) => row.slug === slug && row.sessionKey === slug);
    if (newest === undefined) {
      if (named === undefined) {
        return ok(DEFAULT_HARNESS);
      }
      return ok(named);
    }
    const recorded = recordedHarnessForSlug({ items, slug });
    if (named === undefined) {
      return ok(recorded);
    }
    if (named === recorded || newest.status !== "open") {
      return ok(named);
    }
    return err([
      `${slug}'s newest session row is open on ${recorded}, so --harness ${named} would seat the run a second time ` +
        `beside it. Close that seat first (\`${closeCommand({ harness: recorded, workspaceRef: newest.workspaceRef })}\`), ` +
        `then spawn on ${named}. There is no override: moving a run is those two steps`,
    ]);
  });
}

/**
 * The app session the slug's newest row records, open or closed (`newestAppSessionForSlug`): the session a spawn
 * opening fresh must first see is no longer running. A ledger that exists and will not read is an error, never an
 * empty ledger: read as empty, it would name no session and let a spawn open beside one still running.
 *
 * @param home the state home the ledger lives under, or undefined for the environment's own
 * @param slug the handover slug the spawn is for
 * @returns the app's own id for the session, undefined when the newest row is no app row with an id, or why the
 *   ledger did not read
 */
export function lastAppSession({ home, slug }: { home: string | undefined; slug: string }): Result<string | undefined> {
  return slugLedger({ home, question: `whether ${slug}'s last app session still runs`, slug }).map((items) =>
    newestAppSessionForSlug({ items, slug }),
  );
}

/**
 * Which launch act a spawn calls: `resume` for an app spawn continuing an exact open app session, whatever phase the
 * run journal reads; otherwise the journal's own act. A cmux spawn never reads an app row.
 *
 * @param harness where the session opens
 * @param journalOperation the act the run journal's phase picks (`../cmux/pickupCommand.ts`'s `launchOperationForRun`)
 * @param continuingSessionId the app session this spawn continues, when the continuation plan resumes one
 * @returns the act to call on the launcher
 */
export function launchActForSpawn({
  harness,
  journalOperation,
  continuingSessionId,
}: {
  harness: HarnessName;
  journalOperation: HarnessLaunchOperation;
  continuingSessionId: string | undefined;
}): HarnessLaunchOperation {
  if (harness === "app" && continuingSessionId !== undefined) {
    return "resume";
  }
  return journalOperation;
}

/**
 * The session a continuation plan resumes, or undefined when it opens a new one.
 *
 * @param continuation the spawn's continuation plan
 * @returns the app session id a `launch.resume` names
 */
export function continuingSessionOf({ continuation }: { continuation: AppContinuationPlan }): string | undefined {
  if (continuation.kind === "resume") {
    return continuation.sessionId;
  }
  return undefined;
}

/**
 * What the app's recovery journal holds for an exact session: the launch it was opened with, or nothing to resume —
 * the app's own `SESSION_NOT_FOUND`, which it answers for a session the journal records stopped from its card or a
 * close, or never recorded coming up (`desktop/src/sessionRecordedSpec.ts`). A resume of either would be refused
 * for the same reason, every time.
 */
export type RecordedLaunchInspection =
  { readonly kind: "found"; readonly spec: AppLaunchSpec } | { readonly kind: "not-found"; readonly why: string };

/**
 * The launch the app's recovery journal recorded for an exact session, asked BEFORE routing. Only the app's exact
 * `SESSION_NOT_FOUND` refusal reads as nothing to resume. Every other failure — the app unreachable, any other
 * refusal (a session it still hosts, a torn journal), or an answer of the wrong shape — is a launch failure the spawn
 * stops on, never a reason to open fresh.
 *
 * @param transport the request channel to the app
 * @param sessionId the app's own id for the session the open ledger row records
 * @returns the recorded launch spec or nothing to resume, or the launch failure naming why it could not be read
 */
export async function inspectRecordedLaunch({
  transport,
  sessionId,
}: {
  transport: AppTransport;
  sessionId: string;
}): Promise<Result<RecordedLaunchInspection, SessionLaunchFailedError>> {
  const failed = ({ why }: { why: string }): SessionLaunchFailedError =>
    SessionHarnessErrors.launchFailed({
      message: `app harness: could not read the launch app session ${sessionId} was opened with, so it is not resumed — ${why}`,
      opened: undefined,
      operation: "resume",
    });
  const answered = await transport({ request: { kind: "launch.inspect", sessionId }, timeoutMs: INSPECT_TIMEOUT_MS });
  if (answered.isErr()) {
    const { error } = answered;
    if (error.kind === "refused" && error.code === "SESSION_NOT_FOUND") {
      return ok({ kind: "not-found", why: error.message });
    }
    return err(failed({ why: error.message }));
  }
  const response = answered.value;
  if (response.kind !== "launch-spec") {
    return err(failed({ why: `the app answered launch.inspect with ${response.kind}` }));
  }
  if (response.sessionId !== sessionId) {
    return err(failed({ why: `the app answered launch.inspect with session ${response.sessionId}` }));
  }
  return ok({ kind: "found", spec: response.spec });
}

/**
 * What a spawn does about one recorded app session, read off the app's whole list. `fresh`: the app lists it
 * `closed` or `failed`, and it refuses to resume ANY session it still hosts (`desktop/src/sessionResumeShell.ts`'s
 * `readyToResume`), so nothing can continue it and a new session opens. `inspect`: this run of the app does not list
 * it, so only its recovery journal can say whether the transcript resumes. `refused`: the spawn stops, `why` naming
 * the reason. A policy verdict rather than a failure to read, so it is a value, never an `err`.
 */
export type AppReseatDisposition =
  { readonly kind: "fresh" } | { readonly kind: "inspect" } | { readonly kind: "refused"; readonly why: string };

/**
 * Whether a spawn may go past one recorded app session, and how. A session the app lists `starting`, `idle`,
 * `running` or `stopping` is still the seat, or still ending, and a second launch beside it would put two sessions on
 * one row, so it is refused; an app whose list could not be read refuses too, since nothing then says the session is
 * gone. Read off the raw states rather than `./appLifecycle.ts`'s `AppLifecycle`, which folds `closed` into `absent`
 * and `stopping` into `running` — the very difference this decision turns on.
 *
 * @param listed the app's whole list, every state, or why it could not be read
 * @param sessionId the app's own id for the session a ledger row records
 * @param slug the handover slug the spawn is for
 * @returns the disposition, a refusal naming why when the spawn must stop
 */
export function appReseatDisposition({
  listed,
  sessionId,
  slug,
}: {
  listed: Result<readonly AppSessionSnapshot[], SessionHarnessError>;
  sessionId: string;
  slug: string;
}): AppReseatDisposition {
  if (listed.isErr()) {
    return {
      kind: "refused",
      why: `could not read whether app session ${sessionId} for ${slug} is still running (${listed.error.message}), so it is not reseated`,
    };
  }
  const snapshot = listed.value.find((candidate) => candidate.sessionId === sessionId);
  if (snapshot === undefined) {
    return { kind: "inspect" };
  }
  switch (snapshot.state) {
    case "closed":
    case "failed":
      return { kind: "fresh" };
    case "starting":
    case "idle":
    case "running":
    case "stopping":
      return {
        kind: "refused",
        why:
          `app session ${sessionId} for ${slug} is ${snapshot.state}, so it is still the seat and is not reseated — ` +
          `message it (slopweaver cmux send app:${sessionId} --harness app), or park it before a reseat`,
      };
    default: {
      const exhaustive: never = snapshot.state;
      return exhaustive;
    }
  }
}
