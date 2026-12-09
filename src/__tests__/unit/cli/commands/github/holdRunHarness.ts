/**
 * The shared fixture of `github hold`'s and `github release`'s shell tests (`./holdRun.test.ts`,
 * `./releaseRun.test.ts`): the REAL hold register, hold journal and supervisor stream ports on in-memory stores
 * (`../../../../mergeHoldFake.ts`), and the reads a test asserts on. Every helper takes the home it addresses, so
 * each test file binds its own.
 */
import type { MergeHoldDeps } from "../../../../../cli/commands/github/holdDeps.js";
import type { SupervisorEvent } from "../../../../../events/event.js";
import { err, unwrap } from "../../../../../lib/result.js";
import { type Measured, measured } from "../../../../../measurement/status.js";
import type { HoldLedgerRow } from "../../../../../outbound/github/holdLedger.js";
import { DEFAULT_HOLD_STALE_MINUTES, type MergeHold } from "../../../../../outbound/github/mergeHold.js";
import { MergeHoldStoreErrors } from "../../../../../outbound/github/mergeHoldErrors.js";
import { type MemoryMergeHoldDeps, memoryMergeHoldDeps } from "../../../../mergeHoldFake.js";

/** The clock every edge reads unless a case names another: an hour after the fixture hold was placed. */
export const NOW = "2026-08-28T02:00:00.000Z";

/** A clock at which the fixture hold is still fresh, so a placement test sees no incidental stale warning. */
export const FRESH = "2026-08-28T01:05:00.000Z";

/**
 * One standing hold; a case overrides only the field it is about.
 *
 * @param over the fields this case is about
 * @returns the hold
 */
export function fixtureHold({ over }: { over: Partial<MergeHold> }): MergeHold {
  return {
    atIso: "2026-08-28T01:00:00.000Z",
    holder: "a-session",
    pr: 32,
    repo: "owner/name",
    staleMinutes: DEFAULT_HOLD_STALE_MINUTES,
    staleWarnedAtIso: undefined,
    why: "rebase hell",
    ...over,
  };
}

/**
 * The edges over in-memory stores seeded with a starting set of holds, defaulting the clock and the session id.
 *
 * @param home the home every operation addresses
 * @param holds the holds standing before any operation
 * @param nowIso the clock the edges read
 * @param holderLive the liveness verdict every holder reads as
 * @returns the edges and the stores under them
 */
export function holdHarness({
  home,
  holds,
  nowIso,
  holderLive = measured({ value: true }),
}: {
  home: string;
  holds: readonly MergeHold[];
  nowIso: string;
  holderLive?: Measured<boolean>;
}): MemoryMergeHoldDeps {
  return memoryMergeHoldDeps({ holderLive, holds, home, nowIso, sessionId: "this-session" });
}

/**
 * The holds the register now stands at.
 *
 * @param h the harness whose register is read
 * @param home the home the register row belongs to
 * @returns the standing holds
 */
export async function storedHolds({
  h,
  home,
}: {
  h: MemoryMergeHoldDeps;
  home: string;
}): Promise<readonly MergeHold[]> {
  return unwrap(await h.deps.holds.read({ home })).holds;
}

/**
 * Every event the supervisor stream now holds, oldest first.
 *
 * @param h the harness whose stream is read
 * @param home the home the stream belongs to
 * @returns the published events
 */
export async function publishedEvents({
  h,
  home,
}: {
  h: MemoryMergeHoldDeps;
  home: string;
}): Promise<readonly SupervisorEvent[]> {
  return unwrap(await h.events.port.readAfter({ afterSeq: 0, home, limit: 100 })).entries.map((entry) => entry.event);
}

/**
 * Every row the hold journal now holds, oldest first.
 *
 * @param h the harness whose journal is read
 * @param home the home the journal belongs to
 * @returns the journalled rows
 */
export async function journalledRows({
  h,
  home,
}: {
  h: MemoryMergeHoldDeps;
  home: string;
}): Promise<readonly HoldLedgerRow[]> {
  return unwrap(await h.deps.holdLedger.recent({ home, limit: 100 }));
}

/**
 * The same edges, with every write to the hold register refused as an outage.
 *
 * @param deps the edges whose register writes are refused
 * @returns the edges
 */
export function writeRefusedDeps({ deps }: { deps: MergeHoldDeps }): MergeHoldDeps {
  return {
    ...deps,
    holds: {
      read: deps.holds.read,
      replace: () =>
        Promise.resolve(
          err(
            MergeHoldStoreErrors.storeUnavailable({ doing: "write the github-merge-holds register", reason: "down" }),
          ),
        ),
    },
  };
}

/**
 * The same edges, with another writer moving the register right after this run's read.
 *
 * @param deps the edges whose register read is raced
 * @param h the harness whose store the racing writer moves
 * @param home the home whose row moves
 * @returns the edges
 */
export function racedAfterReadDeps({
  deps,
  h,
  home,
}: {
  deps: MergeHoldDeps;
  h: MemoryMergeHoldDeps;
  home: string;
}): MergeHoldDeps {
  return {
    ...deps,
    holds: {
      read: async (request) => {
        const read = await deps.holds.read(request);
        const row = h.holds.store.rows.get(home)!;
        h.holds.store.rows.set(home, { document: row.document, revision: row.revision + 1 });
        return read;
      },
      replace: deps.holds.replace,
    },
  };
}
