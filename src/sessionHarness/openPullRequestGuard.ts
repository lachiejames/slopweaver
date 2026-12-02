/**
 * The first lifetime tripwire: a session cannot close with its run's own pull request open and nothing waking on its
 * checks. Waiting on CI, a rebase, a red-CI fix and the landing are the seat's work, so a close that would drop them
 * is HELD — on every harness, by every caller, cmux or the app — rather than trusted to each verb remembering.
 *
 * It decorates a harness's `close`, `park` and card-Stop `pressStop` (a press ends the session whatever the close verb
 * the card calls answers) and passes every other operation straight through. It sits OUTSIDE the
 * recording decorator (`./recordingHarness.ts`), so a held close never reaches the ledger: composed, it reads
 * `guard → recorder → implementation`.
 *
 * The judgement, in order, each step stopping at the first answer:
 *
 * 1. A session holding no open ledger row spawned for a board row is not this tripwire's: nothing names its pull
 *    request. A row keyed by a slug the board holds no doc for — a Recovery session, a dispatched worker — is a label.
 * 2. A run PARKED NOW has already had its own pull request judged by the verb that parked it — `handover park` refuses
 *    a park on an open one bar its `park-own-landing` hatch, and `session close-done` keeps such a seat — so its seat
 *    closes. That park is the journalled wake.
 * 3. Otherwise every pull request on the run's branches is read, and close-done's own keep (`../sessions/parkSeat.ts`'s
 *    `ownPullRequestKeep`) decides: none open closes, an open one holds, and a read that did not answer holds too,
 *    since a pull request left unseen is the destructive direction.
 *
 * A HOLD, never a hatch: the fix is always available (land it, or park with a wake), and the owner's own click on the
 * card Stop in the desktop app stops the session whatever this answers (`desktop/src/sessionStopRequests.ts`); a
 * `cmux close --via-card` press made for the owner is judged first. Residue: a session the
 * ledger never recorded a run for — one opened by hand — closes unjudged.
 */
import { err, ok, type Result } from "#lib/result.js";
import { githubToken } from "../config.js";
import type { RowPullRequests } from "../hand/rowPullRequest.js";
import { activeParkedCheckpoint } from "../handover/parked.js";
import { readRowPullRequests } from "../handover/rowPullRequestsRead.js";
import { readRunJournal } from "../handover/runStore.js";
import { lookupDocBySlug } from "../handover/store.js";
import { githubReadGraphql } from "../live/github/read.js";
import { ownPullRequestKeep } from "../sessions/parkSeat.js";
import { foldSessions, parseSessionLog } from "../sessions/session.js";
import { openRowForSession } from "../sessions/sessionRow.js";
import { readSessionLogTextStrict } from "../sessions/sessionStore.js";
import { stateHomePaths } from "../stateHome.js";
import { type SessionHarnessError, SessionHarnessErrors } from "./errors.js";
import { messageArrowGuardedHarness, productionMessageArrowGuardDeps } from "./messageArrowGuard.js";
import type { HarnessCloseOutcome, HarnessParkOutcome, HarnessSession, SessionHarness } from "./sessionHarness.js";

/** What the tripwire found for one session about to close. */
export type OpenPullRequestVerdict = { readonly kind: "clear" } | { readonly kind: "held"; readonly detail: string };

/** The reads the guard makes, injectable so a test drives every verdict with no ledger, journal or GitHub. */
export interface OpenPullRequestGuardDeps {
  /**
   * The board row the session's open ledger row was spawned for, `undefined` for none or a slug the board holds no doc
   * for; throws when the ledger will not read.
   */
  readonly runOf: (options: { session: HarnessSession }) => string | undefined;
  /** Whether a seat on the run is parked now; throws when its journal will not read. */
  readonly parkedNow: (options: { slug: string }) => boolean;
  /** Every pull request on the run's branches, or why they did not read. */
  readonly readPullRequests: (options: { slug: string }) => Promise<RowPullRequests>;
}

/**
 * The verdict once the run's pull requests have been read: close-done's keep, worded for a close.
 *
 * @param slug the run the session holds
 * @param answer every pull request on its branches, or why they did not read
 * @returns clear when the read was whole and found none open, else the hold naming them and the way out
 */
export function openPullRequestVerdict({
  slug,
  answer,
}: {
  slug: string;
  answer: RowPullRequests;
}): OpenPullRequestVerdict {
  const keep = ownPullRequestKeep({ answer });
  if (keep === undefined) {
    return { kind: "clear" };
  }
  return {
    detail:
      `${slug}: ${keep.why}, and nothing wakes on its checks — the session stays open until it merges or closes, ` +
      `or \`slopweaver handover park ${slug}\` journals a wake for it`,
    kind: "held",
  };
}

/**
 * Judge one session about to close, by the three steps the file header gives. A ledger or journal that will not read
 * holds, naming what failed: either may be hiding the run, or the park that would have let it close.
 *
 * @param deps the reads
 * @param session the session about to close
 * @returns clear, or the hold with its one line
 */
export async function judgeSessionClose({
  deps,
  session,
}: {
  deps: OpenPullRequestGuardDeps;
  session: HarnessSession;
}): Promise<OpenPullRequestVerdict> {
  let slug: string | undefined;
  try {
    slug = deps.runOf({ session });
  } catch (error: unknown) {
    return {
      detail: `the session ledger did not read (${messageOf({ error })}), so whether ${session.handle}'s run has an open pull request is unknown`,
      kind: "held",
    };
  }
  if (slug === undefined) {
    return { kind: "clear" };
  }
  let parked: boolean;
  try {
    parked = deps.parkedNow({ slug });
  } catch (error: unknown) {
    return {
      detail: `${slug}'s run journal did not read (${messageOf({ error })}), so whether a wake stands for its pull request is unknown`,
      kind: "held",
    };
  }
  if (parked) {
    return { kind: "clear" };
  }
  // `.then` turns a synchronous throw from the seam into a rejection, so both reach the `.catch`.
  const answer: RowPullRequests = await Promise.resolve()
    .then(() => deps.readPullRequests({ slug }))
    .catch((error: unknown): RowPullRequests => ({
      kind: "unread",
      why: `the own pull request read threw: ${messageOf({ error })}`,
    }));
  return openPullRequestVerdict({ answer, slug });
}

/**
 * Wrap a harness so every close and park first asks {@link judgeSessionClose}, and a hold answers in place of the act.
 *
 * @param harness the harness to guard, the recorder over the implementation in production
 * @param deps the reads the judgement makes
 * @returns the guarded harness
 */
export function openPullRequestGuardedHarness({
  harness,
  deps,
}: {
  harness: SessionHarness;
  deps: OpenPullRequestGuardDeps;
}): SessionHarness {
  return {
    ...harness,
    close: async ({ target }) => {
      const verdict = await judgeSessionClose({ deps, session: target.session });
      if (verdict.kind === "held") {
        return okHeld({ detail: verdict.detail });
      }
      return harness.close({ target });
    },
    park: async ({ target, mode }) => {
      const verdict = await judgeSessionClose({ deps, session: target.session });
      if (verdict.kind === "held") {
        return okHeldPark({ detail: verdict.detail, session: target.session });
      }
      return harness.park({ mode, target });
    },
    // A press of the card's Stop ends the session whatever its own close verb answers, so it is judged here, first.
    pressStop: async ({ target }) => {
      const verdict = await judgeSessionClose({ deps, session: target.session });
      if (verdict.kind === "held") {
        return err(SessionHarnessErrors.stopPressHeld({ detail: verdict.detail }));
      }
      return harness.pressStop({ target });
    },
  };
}

/**
 * The production reads under one state home: the real session ledger, the real run journal, and the row's pull
 * requests through the door's GraphQL read. The token resolves only when a close reaches that read.
 *
 * @param home the state home whose ledger, journals and GitHub token the guard reads
 * @returns the reads
 */
export function productionOpenPullRequestGuardDeps({ home }: { home: string }): OpenPullRequestGuardDeps {
  return {
    parkedNow: ({ slug }) => {
      const journal = readRunJournal({ runsDir: stateHomePaths({ home }).runs, slug });
      if (journal.isErr()) {
        throw new Error(journal.error.message);
      }
      return activeParkedCheckpoint({ events: journal.value.events }) !== undefined;
    },
    readPullRequests: ({ slug }) =>
      readRowPullRequests({ graphql: githubReadGraphql({ token: githubToken({ home }) }), home, row: slug }),
    runOf: ({ session }) => {
      const { events } = parseSessionLog({ text: readSessionLogTextStrict({ home }) });
      const row = openRowForSession({ handle: session.handle, items: foldSessions({ events }), sessionId: session.id });
      if (row?.slug === undefined) {
        return undefined;
      }
      // A slug the board holds no doc for is a label, not a run: a Recovery session or a dispatched worker keys its
      // row by its own coordinates, and no pull request is that row's to land.
      const doc = lookupDocBySlug({ handoverDir: stateHomePaths({ home }).handovers, slug: row.slug });
      if (doc === undefined) {
        return undefined;
      }
      return row.slug;
    },
  };
}

/**
 * Guard a harness with both lifetime tripwires and the production reads under one state home — what every production
 * close, park and message goes through: this file's open-pull-request hold on a close or park, and
 * `./messageArrowGuard.ts`'s arrow hold on a message.
 *
 * @param harness the harness to guard
 * @param home the state home the reads look in
 * @returns the guarded harness
 */
export function guardedSessionHarness({ harness, home }: { harness: SessionHarness; home: string }): SessionHarness {
  return messageArrowGuardedHarness({
    deps: productionMessageArrowGuardDeps({ home }),
    harness: openPullRequestGuardedHarness({ deps: productionOpenPullRequestGuardDeps({ home }), harness }),
  });
}

/** A held close, as the harness's own `Result` carries one. */
function okHeld({ detail }: { detail: string }): Result<HarnessCloseOutcome, SessionHarnessError> {
  return ok({ detail, kind: "held", reason: "open-pull-request" });
}

/** A held park, carrying the session as the caller handed it: nothing re-resolved it. */
function okHeldPark({
  detail,
  session,
}: {
  detail: string;
  session: HarnessSession;
}): Result<HarnessParkOutcome, SessionHarnessError> {
  return ok({ detail, kind: "held", reason: "open-pull-request", session });
}

/** A thrown value's message, never converting a non-`Error`, whose conversion may itself throw. */
function messageOf({ error }: { error: unknown }): string {
  if (error instanceof Error) {
    return error.message;
  }
  return "a value that is not an Error";
}
