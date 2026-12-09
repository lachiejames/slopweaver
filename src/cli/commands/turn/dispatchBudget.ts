/**
 * The loop's budget warn, as effects — the thin shell over `../../../live/turn/budgetWarn.ts`.
 *
 * The loop session raises the warn on the sweep pass it already runs, zero new sessions.
 * So everything here is reached from a verb that already runs — `turn dispatch --sweep` for the evidence line,
 * the clock warn and the scoped witness note; `turn status`, `turn resume`, `turn watch` and `turn unblock` for
 * reading it back. It reads the ask lifecycle, the dispatch's progress log and its review record (store rows), and
 * it appends to the progress log. Nothing else: no provider, no screen, no spawn, no reviewer control, no
 * finalisation, so a warn can never end a turn or post a word into a thread.
 *
 * Scoped to `fresh-visible-session` dispatches, the one tier with a worker running beside the loop. An inline
 * turn IS the loop session, and has nobody to warn.
 */
import { err, ok, type Result } from "#lib/result.js";

import { acquireOperationLock } from "../../../admit/operationLock.js";
import { logger } from "../../../lib/logger.js";
import type { AskLedgerError } from "../../../live/ask/errors.js";
import { type AskIdentity, askIdentityOf } from "../../../live/ask/identity.js";
import { type DispatchedEvent, foldAskLifecycle, parseAskLifecycleLog } from "../../../live/ask/lifecycle.js";
import type { SlackAskLedgers } from "../../../live/ask/ports.js";
import {
  budgetEvidenceLine,
  budgetWorkerLines,
  clockWarnToAppend,
  effectiveBudgetWarn,
  witnessWarnToAppend,
} from "../../../live/turn/budgetWarn.js";
import { currentDispatchedEvent } from "../../../live/turn/dispatchStore.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import {
  appendProgressLogEvent,
  type ProgressLog,
  type ProgressWarnEvent,
  readProgressLog,
} from "../../../live/turn/progressLog.js";
import { readReviewRecord } from "../../../live/turn/reviewStore.js";
import { type TurnError, turnErrorLines } from "../../../live/turn/turnErrors.js";
import type { TurnStoreError } from "../../../live/turn/turnRecordErrors.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { refuse } from "./core.js";
import { type TurnCommandError, TurnCommandErrors, turnCommandErrorLines } from "./errors.js";
import { TURN_DISPATCH_USAGE } from "./usage.js";

/**
 * The ask's current dispatch when it is a fresh visible session — the only generation a budget is about.
 *
 * @param askIdentity the ask
 * @param home the resolved state home
 * @param askLedgers the ask ledgers the dispatch is read from
 * @returns the active dispatch, `undefined` for any other tier or no active dispatch, or the ask ledger's refusal
 */
async function freshDispatchOf({
  askIdentity,
  home,
  askLedgers,
}: {
  askIdentity: AskIdentity;
  home: string;
  askLedgers: SlackAskLedgers;
}): Promise<Result<DispatchedEvent | undefined, AskLedgerError>> {
  const dispatched = await currentDispatchedEvent({ askIdentity, askLedgers, home });
  return dispatched.map((event) => (event?.tier === "fresh-visible-session" ? event : undefined));
}

/** A `src/live/turn` refusal, carried into this verb's own union as the lines it prints. */
function fromLiveTurn({ error }: { error: TurnError }): TurnCommandError {
  return TurnCommandErrors.upstreamRefused({ reasons: turnErrorLines({ error }) });
}

/** A store refusal, carried into this verb's own union as the line it prints. */
function fromStore({ error }: { error: TurnStoreError }): TurnCommandError {
  return TurnCommandErrors.upstreamRefused({ reasons: [error.message] });
}

/**
 * Run one read, check and append of an ask's warns under this home's operation lock for that ask.
 *
 * The duplicate checks in `../../../live/turn/budgetWarn.ts` read the log and then append, and on their own
 * that is not atomic: Codex review of this change built the counterexample — two `--warn` processes on one
 * generation both read an empty log before either appends, and both succeed. The lock is the same mutex
 * `github stack push` and the recipe slot writers use, so a second writer waits for nothing and is told the
 * write is held, which the loop retries on its next due sweep.
 *
 * **The lock is aged by the WALL clock, never by the judged instant.** A sweep's `nowIso` is caller-controlled
 * (`--now` exists for replay), and the lock takes over a holder older than its stale threshold. Aged by that
 * instant, a sweep judged twenty minutes later stole a live writer's lock and both appended — the second
 * Codex review round's counterexample on this change. Two writers on one machine share one wall clock, so
 * that takeover can only fire for a holder that has genuinely sat fifteen real minutes on a millisecond write.
 *
 * @param askIdentity the ask whose warns are being written
 * @param body the read, check and append to run while holding the lock
 * @param home the resolved state home
 * @param lockNowIso the wall-clock instant the lock is taken at
 * @returns the body's result, or the reason the lock was held
 */
async function underWarnLock<T>({
  askIdentity,
  body,
  home,
  lockNowIso,
}: {
  askIdentity: AskIdentity;
  body: () => Promise<Result<T, TurnCommandError>>;
  home: string;
  lockNowIso: string;
}): Promise<Result<T, TurnCommandError>> {
  const lock = acquireOperationLock({
    home,
    key: `budget-warn:${askIdentity.channel}-${askIdentity.messageTs}`,
    nowIso: lockNowIso,
  });
  if (lock.isErr()) {
    return err(TurnCommandErrors.warnLocked({ cause: lock.error }));
  }
  try {
    return await body();
  } finally {
    lock.value.release();
  }
}

/**
 * Append one warn, turning a refused append into a stated reason rather than a throw.
 *
 * @param askIdentity the ask whose log this is
 * @param event the warn to append
 * @param home the resolved state home
 * @param stores the turn stores the progress log sits in
 * @returns the appended warn, or why it was not written
 */
async function appendWarn({
  askIdentity,
  event,
  home,
  stores,
}: {
  askIdentity: AskIdentity;
  event: ProgressWarnEvent;
  home: string;
  stores: TurnStores;
}): Promise<Result<ProgressWarnEvent, TurnCommandError>> {
  const appended = await appendProgressLogEvent({ askIdentity, event, home, turnRecords: stores.turnRecords });
  return appended.isErr() ? err(TurnCommandErrors.warnWriteFailed({ cause: appended.error.message })) : ok(event);
}

/**
 * Read the log under the lock and append the clock warn when the mark has just been crossed.
 *
 * @param askIdentity the ask being swept
 * @param dispatched its current fresh-visible-session dispatch
 * @param home the resolved state home
 * @param nowIso the sweep's judged instant
 * @param stores the turn stores
 * @returns the log as it stands after the pass and whether a warn was raised, or why nothing was recorded
 */
async function clockWarnPass({
  askIdentity,
  dispatched,
  home,
  nowIso,
  stores,
}: {
  askIdentity: AskIdentity;
  dispatched: DispatchedEvent;
  home: string;
  nowIso: string;
  stores: TurnStores;
}): Promise<Result<{ log: ProgressLog; raised: boolean }, TurnCommandError>> {
  const log = await readProgressLog({ askIdentity, home, turnRecords: stores.turnRecords });
  if (log.isErr()) {
    return err(fromStore({ error: log.error }));
  }
  const clock = clockWarnToAppend({ dispatched, log: log.value, nowIso });
  if (clock === undefined) {
    return ok({ log: log.value, raised: false });
  }
  const appended = await appendWarn({ askIdentity, event: clock, home, stores });
  return appended.map((event) => ({ log: { ...log.value, warns: [...log.value.warns, event] }, raised: true }));
}

/**
 * The sweep's budget pass over one still-working ask: record the clock warn when the mark has just been
 * crossed, then report the evidence line the loop judges from.
 *
 * Never throws and never touches the thread. A record it cannot read — the ask ledger, the progress log or the
 * review record, a store outage included — is reported as such on the line and appends nothing: an unreadable
 * record is not evidence that no warn stands.
 *
 * @param askIdentity the ask being swept
 * @param home the resolved state home
 * @param lockNowIso the wall-clock instant the warn lock is taken at — the real clock unless a test pins it
 * @param nowIso the sweep's judged instant, which a replay sets with `--now`
 * @param stores the turn stores
 * @returns the lines to write — empty for an ask with no fresh-visible-session dispatch
 */
export async function sweepBudgetLines({
  askIdentity,
  home,
  lockNowIso = new Date().toISOString(),
  nowIso,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  lockNowIso?: string;
  nowIso: string;
  stores: TurnStores;
}): Promise<readonly string[]> {
  const ask = `${askIdentity.channel}/${askIdentity.messageTs}`;
  const dispatched = await freshDispatchOf({ askIdentity, askLedgers: stores.askLedgers, home });
  if (dispatched.isErr()) {
    return [`budget: ${ask} — no warn recorded this pass: ${dispatched.error.message}`];
  }
  if (dispatched.value === undefined) {
    return [];
  }
  const fresh = dispatched.value;
  const pass = await underWarnLock({
    askIdentity,
    body: () => clockWarnPass({ askIdentity, dispatched: fresh, home, nowIso, stores }),
    home,
    lockNowIso,
  });
  if (pass.isErr()) {
    return [`budget: ${ask} — no warn recorded this pass: ${turnCommandErrorLines({ error: pass.error }).join("; ")}`];
  }
  const review = await readReviewRecord({ askIdentity, home, turnRecords: stores.turnRecords });
  if (review.isErr()) {
    return [`budget: ${ask} — the review record could not be read: ${review.error.message}`];
  }
  const evidence = budgetEvidenceLine({
    askIdentity,
    dispatched: fresh,
    log: pass.value.log,
    nowIso,
    review: review.value,
  });
  return pass.value.raised ? [`budget warn raised (clock): ${ask} — the warn mark was crossed`, evidence] : [evidence];
}

/**
 * The instant a witness warn is recorded at: the `--now` a replay pins, else the wall clock of a live run.
 *
 * @param nowIso the `--now` instant, or `undefined` for the real clock
 * @returns an ISO instant
 */
function warnedAt({ nowIso }: { nowIso: string | undefined }): string {
  if (nowIso === undefined) {
    return new Date().toISOString();
  }
  return nowIso;
}

/**
 * The scoped `--sweep --ask … --warn` form of `turn dispatch`: record the loop's one witness note and return,
 * before any screen read, card edit, reviewer reconciliation or finalisation the ordinary sweep would run.
 * Lives here rather than in `./dispatch.ts` because that verb file is at its size ratchet, and every effect
 * this form may have is this module's already.
 *
 * @param expectedDispatchedIso the `--warn-dispatched` instant
 * @param home the resolved state home
 * @param note the `--warn` observation
 * @param nowIso the `--now` instant, or `undefined` for the real clock
 * @param only the `--ask` target
 * @param stores the turn stores
 * @returns the process exit code
 */
export async function runWitnessWarn({
  expectedDispatchedIso,
  home,
  note,
  nowIso,
  only,
  stores,
}: {
  expectedDispatchedIso: string | undefined;
  home: string;
  note: string | undefined;
  nowIso: string | undefined;
  only: { readonly channel: string; readonly messageTs: string } | undefined;
  stores: TurnStores;
}): Promise<number> {
  if (note === undefined || expectedDispatchedIso === undefined || only === undefined) {
    return refuse({
      code: EXIT_USAGE,
      errors: ["--warn needs --ask <channel>/<messageTs> and --warn-dispatched <iso> together", TURN_DISPATCH_USAGE],
    });
  }
  const text = await stores.askLedgers.asks.readAll({ home });
  if (text.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: [text.error.message] });
  }
  const folded = foldAskLifecycle({ events: parseAskLifecycleLog({ text: text.value }).events });
  const entry = [...folded.values()].find((ask) => ask.channel === only.channel && ask.messageTs === only.messageTs);
  if (entry === undefined) {
    return refuse({ code: EXIT_USAGE, errors: [`--ask: no ask ${only.channel}/${only.messageTs} in this home`] });
  }
  const recorded = await recordWitnessWarn({
    askIdentity: askIdentityOf({ source: entry }),
    expectedDispatchedIso,
    home,
    note,
    nowIso: warnedAt({ nowIso }),
    stores,
  });
  if (recorded.isErr()) {
    return refuse({ code: EXIT_ERROR, errors: turnCommandErrorLines({ error: recorded.error }) });
  }
  logger.out({
    line: `budget warn recorded (witness): ${only.channel}/${only.messageTs} — dispatched ${expectedDispatchedIso}`,
  });
  return EXIT_OK;
}

/**
 * Record the loop's one witness note for one ask's current dispatch — the whole of the scoped
 * `turn dispatch --sweep --ask … --warn` form, with no screen read, card edit or finalisation around it.
 *
 * @param askIdentity the ask the note is about
 * @param expectedDispatchedIso the dispatch instant the evidence line the loop judged named
 * @param home the resolved state home
 * @param note the one-sentence observation
 * @param nowIso the instant it is recorded at
 * @param stores the turn stores
 * @returns the recorded warn, or every reason it was not recorded
 */
async function recordWitnessWarn({
  askIdentity,
  expectedDispatchedIso,
  home,
  note,
  nowIso,
  stores,
}: {
  askIdentity: AskIdentity;
  expectedDispatchedIso: string;
  home: string;
  note: string;
  nowIso: string;
  stores: TurnStores;
}): Promise<Result<ProgressWarnEvent, TurnCommandError>> {
  const dispatched = await freshDispatchOf({ askIdentity, askLedgers: stores.askLedgers, home });
  if (dispatched.isErr()) {
    return err(fromStore({ error: dispatched.error }));
  }
  const fresh = dispatched.value;
  if (fresh === undefined) {
    return err(TurnCommandErrors.warnTargetMissing());
  }
  return underWarnLock({
    askIdentity,
    body: async () => {
      const log = await readProgressLog({ askIdentity, home, turnRecords: stores.turnRecords });
      if (log.isErr()) {
        return err(fromStore({ error: log.error }));
      }
      const event = witnessWarnToAppend({ dispatched: fresh, expectedDispatchedIso, log: log.value, note, nowIso });
      if (event.isErr()) {
        return err(fromLiveTurn({ error: event.error }));
      }
      return appendWarn({ askIdentity, event: event.value, home, stores });
    },
    home,
    lockNowIso: new Date().toISOString(),
  });
}

/**
 * The current fresh dispatch and its progress log, read together — the two facts every warn readback needs.
 *
 * @param askIdentity the ask
 * @param home the resolved state home
 * @param stores the turn stores
 * @returns both, `undefined` for an ask with no fresh-visible-session dispatch, or the store's refusal
 */
async function dispatchAndLog({
  askIdentity,
  home,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  stores: TurnStores;
}): Promise<Result<{ dispatched: DispatchedEvent; log: ProgressLog } | undefined, TurnStoreError>> {
  const dispatched = await freshDispatchOf({ askIdentity, askLedgers: stores.askLedgers, home });
  if (dispatched.isErr()) {
    return err(dispatched.error);
  }
  const fresh = dispatched.value;
  if (fresh === undefined) {
    return ok(undefined);
  }
  const log = await readProgressLog({ askIdentity, home, turnRecords: stores.turnRecords });
  return log.map((value) => ({ dispatched: fresh, log: value }));
}

/**
 * What the worker is shown about its own budget, read fresh — the readback `turn status` and `turn resume`
 * print before anything that needs Slack, so a failed card edit can never hide a warn.
 *
 * @param askIdentity the worker's ask
 * @param home the resolved state home
 * @param nowIso the instant the reading is taken at
 * @param stores the turn stores
 * @returns the lines to print, empty for an ask with no fresh-visible-session dispatch, or the store's refusal
 */
export async function workerBudgetLines({
  askIdentity,
  home,
  nowIso,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  nowIso: string;
  stores: TurnStores;
}): Promise<Result<readonly string[], TurnStoreError>> {
  const read = await dispatchAndLog({ askIdentity, home, stores });
  return read.map((both) =>
    both === undefined ? [] : budgetWorkerLines({ dispatched: both.dispatched, log: both.log, nowIso }),
  );
}

/**
 * Whether the card should show that a warn stands — every running-card writer asks this on every write, so
 * no two writers alternate a warned and an unwarned card.
 *
 * @param askIdentity the ask whose card is being written
 * @param home the resolved state home
 * @param nowIso the instant of the write
 * @param stores the turn stores
 * @returns whether the current generation carries a warn, or the store's refusal
 */
export async function budgetWarned({
  askIdentity,
  home,
  nowIso,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  nowIso: string;
  stores: TurnStores;
}): Promise<Result<boolean, TurnStoreError>> {
  const read = await dispatchAndLog({ askIdentity, home, stores });
  return read.map(
    (both) =>
      both !== undefined && effectiveBudgetWarn({ dispatched: both.dispatched, log: both.log, nowIso }) !== undefined,
  );
}
