/**
 * Where a fresh-visible-session dispatch record LIVES — the `slack-dispatches` store register, one row per ask — and
 * the one binding every reader of it goes through.
 *
 * The record used to be `live/slack/dispatches/<askKey>.json`, written by an atomic rename so the fresh workspace's
 * `turn resume` could never read a half-written record. A row gives the same guarantee by construction: a reader sees
 * the old document or the new one, never a torn one. The retired file is imported once (`./turnRecordHomeImport.ts`)
 * and never read again.
 *
 * ## An outage refuses; a record that will not decode is no record
 *
 * A store that cannot be reached is `TURN_STORE_UNAVAILABLE`, and every caller refuses on it — a dispatch gate that read
 * an outage as "no dispatch" would dispatch twice. A row that will not decode (a stale schema version, a hand edit) is
 * still what it always was: no CURRENT record, with {@link noDispatchRecordReason} saying which.
 */
import { isDeepStrictEqual } from "node:util";

import { err, ok, type Result } from "#lib/result.js";

import { isRecord } from "../../lib/parsers.js";
import type { StoredKeyedDocument } from "../../store/keyedRegister.js";
import type { AskLedgerError } from "../ask/errors.js";
import type { AskIdentity } from "../ask/identity.js";
import { askLifecycleKey, type DispatchedEvent, foldAskLifecycle, parseAskLifecycleLog } from "../ask/lifecycle.js";
import type { SlackAskLedgers } from "../ask/ports.js";
import { FRESH_DISPATCH_READABLE_VERSIONS, type FreshDispatchRecord, parseFreshDispatchRecord } from "./dispatch.js";
import { askKeyOf, legacyUnparseableReason, overwriteKeyed, type TurnKeyedOps } from "./turnRecordStore.js";
import { type TurnRecordError, TurnRecordErrors, type TurnStoreError } from "./turnRecordErrors.js";

/** The dispatch records, one per ask. */
export interface DispatchRecordPort {
  /** The ask's record; absent is `undefined`, one that will not decode is `TURN_RECORD_INVALID`/`_STALE_VERSION`. */
  readonly read: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
  }) => Promise<Result<StoredKeyedDocument<FreshDispatchRecord> | undefined, TurnRecordError>>;
  /** Write the ask's record over whatever stands there — a re-dispatch replaces its own ask's record. */
  readonly write: (request: {
    readonly home: string;
    readonly record: FreshDispatchRecord;
  }) => Promise<Result<void, TurnRecordError>>;
}

/** The stores a turn reads a dispatch through: its own records and the ask lifecycle the lease is bound to. */
export interface DispatchStores {
  readonly turnRecords: { readonly dispatches: DispatchRecordPort };
  readonly askLedgers: SlackAskLedgers;
}

/**
 * Decode one stored dispatch record.
 *
 * @param key the ask key it is stored under
 * @param value the stored document
 * @returns the record, or why it is not one this build reads
 */
export function decodeDispatchRecord({ key, value }: { key: string; value: unknown }): Result<
  FreshDispatchRecord,
  TurnRecordError
> {
  const register = "slack-dispatches";
  const unparseable = legacyUnparseableReason({ value });
  if (unparseable !== undefined) {
    return err(TurnRecordErrors.invalid({ detail: unparseable, key, register }));
  }
  const version = isRecord(value) ? value["schemaVersion"] : undefined;
  if (typeof version === "number" && !FRESH_DISPATCH_READABLE_VERSIONS.includes(version)) {
    return err(TurnRecordErrors.staleVersion({ key, register, version }));
  }
  const parsed = parseFreshDispatchRecord({ value });
  if (parsed.isErr()) {
    return err(TurnRecordErrors.invalid({ detail: parsed.error.join("; "), key, register }));
  }
  return ok(parsed.value);
}

/**
 * The dispatch-record port over one per-key register.
 *
 * @param register the `slack-dispatches` register's operations
 * @returns the port
 */
export function dispatchRecordPortOver({ register }: { register: TurnKeyedOps }): DispatchRecordPort {
  return {
    read: async ({ home, identity }) => {
      const stored = await register.get({ home, key: askKeyOf({ identity }) });
      if (stored.isErr()) {
        return err(stored.error);
      }
      if (stored.value === undefined) {
        return ok(undefined);
      }
      const row = stored.value;
      return decodeDispatchRecord({ key: row.key, value: row.document }).map((document) => ({ ...row, document }));
    },
    write: async ({ home, record }) => {
      const written = await overwriteKeyed({
        document: record,
        home,
        key: askKeyOf({ identity: record }),
        register,
      });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
  };
}

/**
 * Read one ask's dispatch record back, validated. Absent, or a record that will not decode, is `undefined` — no
 * dispatch record is the ordinary state for an ask that never reached the fresh-session tier — but a store that cannot
 * be reached refuses.
 *
 * @param askIdentity the exact ask to read the record for
 * @param home the resolved state home
 * @param turnRecords the turn records the dispatch port sits in
 * @returns the validated record, `undefined`, or the outage
 */
export async function readDispatchRecord({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: DispatchStores["turnRecords"];
}): Promise<Result<FreshDispatchRecord | undefined, TurnRecordError>> {
  const read = await turnRecords.dispatches.read({ home, identity: askIdentity });
  if (read.isOk()) {
    return ok(read.value?.document);
  }
  if (read.error.code === "TURN_RECORD_INVALID" || read.error.code === "TURN_RECORD_STALE_VERSION") {
    return ok(undefined);
  }
  return err(read.error);
}

/**
 * The reason clause to report when {@link currentGenerationDispatchRecord} returns `undefined` for an ask — a
 * version-specific "re-dispatch this ask" when a stale-schema record actually exists, never the generic "no dispatch
 * record found" that collapses that case away. Shared by `turn dispatch --poll`/`--sweep` and `turn resume`, so the
 * wording never drifts between them.
 *
 * @param askIdentity the exact ask a caller found no CURRENT record for
 * @param home the resolved state home
 * @param turnRecords the turn records the dispatch port sits in
 * @returns the reason clause, or the outage
 */
export async function noDispatchRecordReason({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: DispatchStores["turnRecords"];
}): Promise<Result<string, TurnRecordError>> {
  const read = await turnRecords.dispatches.read({ home, identity: askIdentity });
  if (read.isOk()) {
    return ok("no dispatch record found");
  }
  if (read.error.code === "TURN_RECORD_STALE_VERSION") {
    return ok(
      `dispatch record is schema v${String(read.error.version)}, which this build no longer understands — re-dispatch this ask`,
    );
  }
  if (read.error.code === "TURN_RECORD_INVALID") {
    return ok("no dispatch record found");
  }
  return err(read.error);
}

/**
 * The ask-lifecycle log's CURRENT `dispatched` event for one ask, or `undefined` when the ask has no unresolved
 * dispatch (never dispatched, or a later event superseded it).
 *
 * @param askIdentity the ask to look up
 * @param home the resolved state home
 * @param askLedgers the ledgers whose lifecycle stream holds the ask's `dispatched` events
 * @returns the current dispatched event, `undefined`, or the ask ledger's refusal
 */
export async function currentDispatchedEvent({
  askIdentity,
  home,
  askLedgers,
}: {
  askIdentity: AskIdentity;
  home: string;
  askLedgers: SlackAskLedgers;
}): Promise<Result<DispatchedEvent | undefined, AskLedgerError>> {
  const text = await askLedgers.asks.readAsk({ home, identity: askIdentity });
  if (text.isErr()) {
    return err(text.error);
  }
  const folded = foldAskLifecycle({ events: parseAskLifecycleLog({ text: text.value }).events });
  // The fold's own `activeDispatch`, never `state === "dispatched"` — an observation appended over a live
  // dispatch (a recovery re-capture's `captured`/`checklist-posted`) moves `state` without ending anything,
  // and reading `state` here made a live worker's own record unreadable to it. See
  // `../ask/lifecycle.ts#AskLifecycle.activeDispatch`.
  return ok(folded.get(askLifecycleKey({ askIdentity }))?.activeDispatch);
}

/**
 * The durable dispatch record for an ask, but ONLY when its own lease AND its own `decision` both match the
 * ask-lifecycle log's CURRENT `dispatched` event — never a record left over from a PRIOR generation, and never one
 * whose `decision` field has drifted from what the log says was actually dispatched.
 *
 * `dispatchId` alone cannot tell two dispatch GENERATIONS of a re-dispatched ask apart — it is derived from the ask
 * identity alone, on purpose, so `--poll`/`--dispatch`/`turn resume` share one token. A re-dispatch reuses that same
 * id, so a record — or a decision — left over from the OLD generation would still "match" by id alone. This is the
 * ONE function every reader of a dispatch record goes through, so that binding is never re-derived at a second site.
 *
 * The lease and decision live in TWO stores — the ask ledger and this register — kept in lockstep only by
 * `recordFreshDispatch` writing both, sequentially and unlocked (the same residue the two files had). Checking the
 * decision too stops a record whose `decision` alone drifted from being trusted because its lease still matches.
 *
 * A residual named rather than hidden: `leaseExpiresAt` is derived from `new Date().toISOString()`, so two dispatches
 * of the SAME ask landing in the SAME millisecond would compute the identical lease. The single-visible-session-
 * drives-one-ask premise rules that out in real operation.
 *
 * @param askIdentity the ask to read the record for
 * @param home the resolved state home
 * @param stores the turn records and the ask ledgers
 * @returns the record, `undefined` when none is current, or the first store's refusal
 */
export async function currentGenerationDispatchRecord({
  askIdentity,
  home,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  stores: DispatchStores;
}): Promise<Result<FreshDispatchRecord | undefined, TurnStoreError>> {
  const record = await readDispatchRecord({ askIdentity, home, turnRecords: stores.turnRecords });
  if (record.isErr()) {
    return err(record.error);
  }
  const dispatched = await currentDispatchedEvent({ askIdentity, askLedgers: stores.askLedgers, home });
  if (dispatched.isErr()) {
    return err(dispatched.error);
  }
  if (record.value === undefined || record.value.leaseExpiresAt !== dispatched.value?.leaseExpiresAt) {
    return ok(undefined);
  }
  return ok(isDeepStrictEqual(record.value.decision, dispatched.value.decision) ? record.value : undefined);
}
