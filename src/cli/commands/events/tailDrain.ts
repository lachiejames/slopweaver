/**
 * How an `events tail` run reads the supervisor stream once it knows where to start — split from `tail.ts` (the flags
 * and the verb) so the drain, the cursor write-back and the follow loop sit together: read page by page to the end,
 * print what passes the filters, and move the named cursor only past what was consumed.
 */
import type { SupervisorEventStoreError } from "../../../events/errors.js";
import { meetsSeverity, renderSupervisorEventLine, type SupervisorEvent, severityOf } from "../../../events/event.js";
import type { SupervisorEventPort, SupervisorStreamEntry } from "../../../events/store.js";
import { deferred } from "../../../lib/deferred.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../exitCodes.js";
import type { EventsTailRequest } from "./tail.js";
import type { TailStart } from "./tailStart.js";

/** How often `--follow` re-reads the stream. Fast enough that a death reaches a watcher inside a second. */
const FOLLOW_POLL_MS = 750;

/** Lines read per store round trip; a drain pages until a page comes back shorter. */
const PAGE_LINES = 1000;

/**
 * Whether one event passes the request's filters.
 *
 * @param event the event to test
 * @param request the already-resolved request
 * @returns true when it should be printed
 */
export function passesFilters({
  event,
  request,
}: {
  event: SupervisorEvent;
  request: Pick<EventsTailRequest, "kinds" | "minSeverity" | "source">;
}): boolean {
  if (request.source !== undefined && event.source !== request.source) {
    return false;
  }
  if (request.kinds.length > 0 && !request.kinds.includes(event.kind)) {
    return false;
  }
  return meetsSeverity({ event, minimum: request.minSeverity });
}

/** What one pass over the stream printed, and where it left the cursor. */
interface PassResult {
  readonly afterSeq: number;
  readonly printed: number;
  readonly alerted: boolean;
  readonly gap: boolean;
}

/**
 * Print one batch, respecting a remaining print budget.
 *
 * The seq returned is the last event this pass actually CONSUMED — never the end of what it read when the
 * budget ran out first. A cursor that outran the work it is a cursor for is the measured defect `cmux events`
 * fixed in its own drain, and the skip it causes is silent.
 *
 * @param budget how many more events may print, or undefined for no limit
 * @param entries the decoded events read, in seq order
 * @param seqAfter where the read ended, unreadable lines included
 * @param request the already-resolved request
 * @param startSeq where the read started
 * @returns what printed, whether an alert did, and the seq consumed through
 */
function printBatch({
  budget,
  entries,
  seqAfter,
  request,
  startSeq,
}: {
  budget: number | undefined;
  entries: readonly SupervisorStreamEntry[];
  seqAfter: number;
  request: EventsTailRequest;
  startSeq: number;
}): { readonly printed: number; readonly alerted: boolean; readonly afterSeq: number; readonly exhausted: boolean } {
  let printed = 0;
  let alerted = false;
  let afterSeq = startSeq;
  for (const entry of entries) {
    if (budget !== undefined && printed >= budget) {
      return { afterSeq, alerted, exhausted: true, printed };
    }
    // Each consumed entry — printed or filtered out — advances the cursor past its own line, so a `--limit`
    // run resumes exactly at the first event it did not consume.
    afterSeq = entry.seq;
    if (!passesFilters({ event: entry.event, request })) {
      continue;
    }
    printed += 1;
    alerted = alerted || severityOf({ event: entry.event }) === "alert";
    logger.out({
      line: request.asJson ? JSON.stringify(entry.event) : renderSupervisorEventLine({ event: entry.event }),
    });
  }
  return { afterSeq: seqAfter, alerted, exhausted: false, printed };
}

/** Say on stderr what one page lost: a reset the reader restarts over, and lines that would not decode. */
function narratePage({ gap, unreadable }: { gap: boolean; unreadable: number }): void {
  if (gap) {
    logger.error({
      msg:
        "events tail: GAP — the recorded position is past the end of the stream, so the store was reset " +
        "under this reader and everything between is gone. Restarting from the beginning of the stream.",
    });
  }
  if (unreadable > 0) {
    logger.error({ msg: `events tail: dropped ${String(unreadable)} line(s) that would not decode` });
  }
}

/** How many more events a `--limit` lets this pass print, or `undefined` when none was asked for. */
function remainingBudget({ limit, printed }: { limit: number | undefined; printed: number }): number | undefined {
  return limit === undefined ? undefined : limit - printed;
}

/**
 * Read from a seq to the end of the stream, page by page, print what passes, and report where to resume.
 *
 * @param events the supervisor stream
 * @param fromSeq the last seq already consumed
 * @param request the already-resolved request
 * @returns what the pass printed and where it stopped, or the store's refusal
 */
export async function onePass({
  events,
  fromSeq,
  request,
}: {
  events: SupervisorEventPort;
  fromSeq: number;
  request: EventsTailRequest;
}): Promise<Result<PassResult, SupervisorEventStoreError>> {
  let afterSeq = fromSeq;
  let printed = 0;
  let alerted = false;
  let gap = false;
  for (;;) {
    const read = await events.readAfter({ afterSeq, home: request.home, limit: PAGE_LINES });
    if (read.isErr()) {
      return err(read.error);
    }
    narratePage({ gap: read.value.gap, unreadable: 0 });
    gap = gap || read.value.gap;
    const batch = printBatch({
      budget: remainingBudget({ limit: request.limit, printed }),
      entries: read.value.entries,
      request,
      seqAfter: read.value.lastSeq,
      startSeq: read.value.gap ? 0 : afterSeq,
    });
    narratePage({ gap: false, unreadable: read.value.unreadable });
    afterSeq = batch.afterSeq;
    printed += batch.printed;
    alerted = alerted || batch.alerted;
    if (batch.exhausted || read.value.entries.length + read.value.unreadable < PAGE_LINES) {
      return ok({ afterSeq, alerted, gap, printed });
    }
  }
}

/**
 * Record the cursor, narrating a failure rather than pretending the read did not happen.
 *
 * @param events the supervisor stream
 * @param afterSeq the seq consumed through
 * @param revision the cursor revision the write pins to
 * @param request the already-resolved request
 * @returns the revision now stored, or the one pinned when the write was refused
 */
export async function recordCursor({
  events,
  afterSeq,
  revision,
  request,
}: {
  events: SupervisorEventPort;
  afterSeq: number;
  revision: number | undefined;
  request: EventsTailRequest;
}): Promise<number | undefined> {
  if (request.cursorName === undefined) {
    return revision;
  }
  const written = await events.advanceCursor({
    afterSeq,
    expectedRevision: revision,
    home: request.home,
    name: request.cursorName,
  });
  if (written.isErr()) {
    logger.error({ msg: `events tail: ${written.error.message}` });
    return revision;
  }
  return written.value.revision;
}

/**
 * Follow the stream until the deadline elapses or the process is interrupted.
 *
 * The interrupt is RACED against the poll interval rather than polled as a flag, so a Ctrl-C ends the run at
 * once instead of after the rest of the current sleep — and the loop has no condition that a signal handler
 * mutates behind the reader's back.
 *
 * @param events the supervisor stream
 * @param start where the run starts, and the named cursor's revision
 * @param request the already-resolved request
 * @returns the process exit code
 */
export async function follow({
  events,
  start,
  request,
}: {
  events: SupervisorEventPort;
  start: TailStart;
  request: EventsTailRequest;
}): Promise<number> {
  const startedMs = Date.now();
  const stopped = deferred<"stopped">();
  const onInterrupt = (): void => {
    stopped.settle({ value: "stopped" });
  };
  process.once("SIGINT", onInterrupt);
  process.once("SIGTERM", onInterrupt);
  let afterSeq = start.afterSeq;
  let revision = start.cursorRevision;
  let alerted = false;
  try {
    for (;;) {
      const pass = await onePass({ events, fromSeq: afterSeq, request });
      if (pass.isErr()) {
        logger.error({ msg: `events tail: ${pass.error.message}` });
        return EXIT_ERROR;
      }
      afterSeq = pass.value.afterSeq;
      alerted = alerted || pass.value.alerted;
      revision = await recordCursor({ afterSeq, events, request, revision });
      if (request.deadlineMs !== undefined && Date.now() - startedMs >= request.deadlineMs) {
        break;
      }
      const woke = await Promise.race([stopped.promise, sleep({ ms: FOLLOW_POLL_MS })]);
      if (woke === "stopped") {
        break;
      }
    }
  } finally {
    process.off("SIGINT", onInterrupt);
    process.off("SIGTERM", onInterrupt);
  }
  return alerted ? EXIT_EXPECTED_EMPTY : EXIT_OK;
}

/** One poll interval, as a promise that resolves with what it is — so a race can say which side won. */
async function sleep({ ms }: { ms: number }): Promise<"ticked"> {
  return new Promise((resolve) =>
    setTimeout(() => {
      resolve("ticked");
    }, ms),
  );
}
