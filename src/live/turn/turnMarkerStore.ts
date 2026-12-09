/**
 * The durable, TUI-independent half of a fresh-visible-session dispatch's completion signal.
 *
 * `turn resume`'s finish step prints `SLOPWEAVER_TURN_READY {...}`/`SLOPWEAVER_TURN_FAILED {...}` to stdout,
 * then stops — `freshScreenTruth` (`./dispatch.ts`) is the read side of that, scraping a fresh workspace's
 * live terminal screen for the marker. That scrape depends on the host's own rendering: Claude Code's TUI
 * collapses a successful bash tool call's stdout into a one-line `Ran N shell command(s)` summary it does not
 * expand by default, so a marker that was genuinely printed can be genuinely invisible on the scraped screen —
 * `freshScreenTruth` then reports `working` forever, even though the turn finished and the answer is on disk.
 *
 * This module gives `turn resume` a SECOND, durable place to record that exact same marker — a `slack-turn-markers` store row, checked
 * by the poller BEFORE it ever scrapes a screen. It deliberately does not live inside `dispatchStore.ts`'s own
 * record: that module's header states the dispatch record must never carry a cached completion state, because
 * an earlier design review (P3) found that pattern trustable-but-stale and the owner rejected it outright.
 * This file is not that pattern — it is not a belief about whether something is STILL true, it is the live
 * session's own one-time completion event, persisted in addition to being printed. What keeps it from
 * reintroducing P3's staleness is generation-binding: `dispatchId` alone cannot tell two dispatch generations
 * of a re-dispatched ask apart (it is a pure encoding of the ask identity, `dispatchIdOf` in `./dispatch.ts`),
 * so a marker is only ever honoured when its own `leaseExpiresAt` still matches
 * {@link currentGenerationDispatchRecord}'s CURRENT record for the same ask — the exact same binding that
 * function already uses to keep a stale dispatch record from being read as current.
 */
import { err, ok, type Result } from "#lib/result.js";

import { isRecord } from "../../lib/parsers.js";
import type { StoredKeyedDocument } from "../../store/keyedRegister.js";
import type { AskIdentity } from "../ask/identity.js";
import type { FreshScreenTruth } from "./dispatch.js";
import { currentGenerationDispatchRecord, type DispatchStores } from "./dispatchStore.js";
import { type TurnRecordError, TurnRecordErrors, type TurnStoreError } from "./turnRecordErrors.js";
import { askKeyOf, overwriteKeyed, type TurnKeyedOps, unparseableImportReason } from "./turnRecordStore.js";

/**
 * The durable completion signal for one `fresh-visible-session` dispatch — the same payload `turn resume`
 * prints as its stdout marker, plus the generation-binding token that keeps a stale one from being trusted.
 */
export type DurableTurnMarker =
  | {
      readonly kind: "ready";
      readonly dispatchId: string;
      readonly answerPath: string;
      readonly leaseExpiresAt: string;
      /**
       * When the session recorded this completion.
       *
       * A completion nobody carries through the door is the same green-light stall as a dispatch nobody is
       * running, seen from the other end — measured, when a turn reported ready and the
       * dispatching loop, having last polled a minute earlier, escalated that that nothing existed. Without
       * a time on the marker, a sweep can report `ready` but cannot say `ready for 40 minutes`, and only the
       * second of those reads as something to act on. Optional because markers written before this field
       * existed carry no time; an absent one means "unknown", never "just now".
       */
      readonly recordedAtIso?: string | undefined;
    }
  | { readonly kind: "failed"; readonly dispatchId: string; readonly reason: string; readonly leaseExpiresAt: string };

/** The turn markers, one per ask; the latest write wins. */
export interface TurnMarkerPort {
  /** The ask's marker, any generation; absent is `undefined`, one that will not decode is `TURN_RECORD_INVALID`. */
  readonly read: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
  }) => Promise<Result<StoredKeyedDocument<DurableTurnMarker> | undefined, TurnRecordError>>;
  /** Record the ask's marker over whatever stands there. */
  readonly write: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
    readonly marker: DurableTurnMarker;
  }) => Promise<Result<void, TurnRecordError>>;
}

/** Whether a value carries every field a {@link DurableTurnMarker} declares, of either kind. */
function isDurableTurnMarker(value: unknown): value is DurableTurnMarker {
  if (!isRecord(value) || typeof value["dispatchId"] !== "string" || typeof value["leaseExpiresAt"] !== "string") {
    return false;
  }
  if (value["recordedAtIso"] !== undefined && typeof value["recordedAtIso"] !== "string") {
    return false;
  }
  return (
    (value["kind"] === "ready" && typeof value["answerPath"] === "string") ||
    (value["kind"] === "failed" && typeof value["reason"] === "string")
  );
}

/**
 * The turn-marker port over one per-key register.
 *
 * @param register the `slack-turn-markers` register's operations
 * @returns the port
 */
export function turnMarkerPortOver({ register }: { register: TurnKeyedOps }): TurnMarkerPort {
  return {
    read: async ({ home, identity }) => {
      const stored = await register.get({ home, key: askKeyOf({ identity }) });
      if (stored.isErr()) {
        return err(stored.error);
      }
      const row = stored.value;
      if (row === undefined) {
        return ok(undefined);
      }
      if (!isDurableTurnMarker(row.document)) {
        const unparseable = unparseableImportReason({ value: row.document });
        let detail = "not a turn marker";
        if (unparseable !== undefined) {
          detail = unparseable;
        }
        return err(TurnRecordErrors.invalid({ detail, key: row.key, register: "slack-turn-markers" }));
      }
      return ok({ ...row, document: row.document });
    },
    write: async ({ home, identity, marker }) => {
      const written = await overwriteKeyed({ document: marker, home, key: askKeyOf({ identity }), register });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
  };
}

/**
 * Write a durable turn marker for one ask.
 *
 * @param askIdentity the exact ask this marker is for
 * @param home the resolved state home
 * @param marker the marker to persist
 * @param turnRecords the turn records the marker port sits in
 * @returns nothing, or the store's refusal
 */
export async function writeTurnMarker({
  askIdentity,
  home,
  marker,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  marker: DurableTurnMarker;
  turnRecords: { readonly markers: TurnMarkerPort };
}): Promise<Result<void, TurnRecordError>> {
  return turnRecords.markers.write({ home, identity: askIdentity, marker });
}

/**
 * Read one ask's durable turn marker back, but ONLY when it belongs to the ask's CURRENT dispatch generation — never a
 * marker left over from an earlier attempt at the same ask. Absent, a marker that will not decode, or one whose
 * `leaseExpiresAt` no longer matches the current generation's dispatch record all read as `undefined`, exactly like a
 * stale dispatch record does in {@link currentGenerationDispatchRecord}; a store that cannot be reached refuses.
 *
 * @param askIdentity the exact ask to read the marker for
 * @param home the resolved state home
 * @param stores the turn records and the ask ledgers
 * @returns the current-generation marker, `undefined`, or the outage
 */
export async function readCurrentGenerationTurnMarker({
  askIdentity,
  home,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  stores: DispatchStores & { readonly turnRecords: { readonly markers: TurnMarkerPort } };
}): Promise<Result<DurableTurnMarker | undefined, TurnStoreError>> {
  const marker = await stores.turnRecords.markers.read({ home, identity: askIdentity });
  if (marker.isErr()) {
    return marker.error.code === "TURN_RECORD_INVALID" ? ok(undefined) : err(marker.error);
  }
  if (marker.value === undefined) {
    return ok(undefined);
  }
  const record = await currentGenerationDispatchRecord({ askIdentity, home, stores });
  if (record.isErr()) {
    return err(record.error);
  }
  const current = record.value !== undefined && record.value.leaseExpiresAt === marker.value.document.leaseExpiresAt;
  return ok(current ? marker.value.document : undefined);
}

/**
 * Whether a current-generation marker still says something true once this dispatch's FIRST answer has been
 * posted — a ready marker recorded before that post is the plan's own completion, not the build's.
 *
 * A first answer (`../ask/lifecycleEvents.ts`'s `first-answered`) keeps the dispatch and its lease token, so
 * the marker the plan's `turn resume` wrote stays generation-bound and would read `ready` on every sweep
 * after it. Measured: a ready marker recorded five minutes before a plan posted, and
 * every later sweep reported `ready` over a workspace that was gone — so `phantom` could never fire. A
 * genuine post-plan completion always writes a newer marker in the same step, so ignoring an older one loses
 * nothing real. A `failed` marker is always honoured: the session's own failure report outranks the plan.
 *
 * @param marker the current-generation marker
 * @param notBeforeIso when the dispatch's first answer was posted, or `undefined` when none has been
 * @returns whether the marker may be read as this dispatch's truth
 */
export function markerOutlivesFirstAnswer({
  marker,
  notBeforeIso,
}: {
  marker: DurableTurnMarker;
  notBeforeIso: string | undefined;
}): boolean {
  if (notBeforeIso === undefined || marker.kind === "failed") {
    return true;
  }
  if (marker.recordedAtIso === undefined) {
    return false;
  }
  const recorded = Date.parse(marker.recordedAtIso);
  const notBefore = Date.parse(notBeforeIso);
  if (Number.isNaN(notBefore)) {
    return true;
  }
  return !Number.isNaN(recorded) && recorded >= notBefore;
}

/**
 * A durable turn marker, read as the {@link FreshScreenTruth} shape `freshScreenTruth` itself would have
 * produced — the caller-side conversion that lets `liveScreenRead` treat both sources identically.
 *
 * @param dispatchId the dispatch being polled
 * @param marker the current-generation marker to convert
 * @returns the equivalent `ready`/`failed` truth
 */
export function turnMarkerTruth({
  dispatchId,
  marker,
}: {
  dispatchId: string;
  marker: DurableTurnMarker;
}): FreshScreenTruth {
  return marker.kind === "ready"
    ? { answerPath: marker.answerPath, dispatchId, kind: "ready" }
    : { dispatchId, kind: "failed", reason: marker.reason };
}
