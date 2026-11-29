/**
 * What the change stream (`app/api/live-changes`) sends the page, and the strict reader the page decodes each message
 * with. Pure; it imports only the register list, which itself imports nothing, and the store listener's failure
 * codes, which import only types.
 *
 * The page acts on what it reads: a register named here is re-read, and a signal reported down puts every register
 * it feeds back on its old poll. So a message the reader cannot vouch for is dropped whole, never half-read — a
 * `changed` naming one unknown register would otherwise re-read the known ones and silently skip a typo, and a `ready`
 * whose store reason is malformed is dropped with its two booleans rather than read without it.
 *
 * A `ready`'s store reason is optional on the wire: a page opened during a console restart can still hear the old
 * server, which sends none, and absent means "no reason given", never "the store is up".
 */
import { isQueueLiveSlug, QUEUE_LIVE_SLUGS, type QueueLiveSlug } from "./queueLiveChanges";
import {
  isPublicStoreListenerFailure,
  isStoreListenerFailureCode,
  type StoreListenerFailure,
} from "./storeQueueFailure";

/** One message on the change stream. */
export type LiveChangeEvent =
  /**
   * Sent first on every connection, and again whenever a signal goes up or down or the store listener's reason
   * changes: which signals are up now, and why the store listener is down when the server knows.
   */
  | {
      readonly kind: "ready";
      readonly files: boolean;
      readonly store: boolean;
      readonly storeFailure?: StoreListenerFailure;
    }
  /** These registers changed: re-read them. */
  | { readonly kind: "changed"; readonly slugs: readonly QueueLiveSlug[] }
  /** Nothing changed, and the stream is alive. */
  | { readonly kind: "heartbeat"; readonly atIso: string };

/** The event names the stream uses, one per kind, so a page listens for exactly these. */
export const LIVE_CHANGE_EVENT_KINDS = ["ready", "changed", "heartbeat"] as const;

/**
 * Whether a value is a plain object, so its fields can be read by name.
 *
 * @param value anything parsed off the wire
 * @returns true for a non-null, non-array object
 */
function isBag(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * The registers a `changed` message names, in declared order, once each, or `undefined` when any entry is not one.
 *
 * @param value the message's `slugs` field
 * @returns the registers, or `undefined` for a list the reader cannot vouch for
 */
function changedSlugsOf({ value }: { value: unknown }): readonly QueueLiveSlug[] | undefined {
  if (!Array.isArray(value) || value.length === 0) {
    return undefined;
  }
  const named = new Set<QueueLiveSlug>();
  for (const entry of value) {
    if (typeof entry !== "string" || !isQueueLiveSlug(entry)) {
      return undefined;
    }
    named.add(entry);
  }
  return QUEUE_LIVE_SLUGS.filter((slug) => named.has(slug));
}

/**
 * A `ready` message's store reason, `undefined` when it carries none, or `false` when it carries one the reader cannot
 * vouch for: not a plain object of exactly a known code and that code's own fixed sentence. Checking the words, not only
 * their type, is what keeps anything but those sentences off the page and out of a relaying tab.
 */
function storeFailureOf({ value }: { value: unknown }): StoreListenerFailure | undefined | false {
  if (value === undefined) {
    return undefined;
  }
  if (!isBag(value) || Object.keys(value).length !== 2) {
    return false;
  }
  const { code, message } = value;
  if (!isStoreListenerFailureCode(code) || typeof message !== "string") {
    return false;
  }
  if (!isPublicStoreListenerFailure({ code, message })) {
    return false;
  }
  return { code, message };
}

/**
 * A `ready` message, or `undefined` for one the reader cannot vouch for — a store reason beside a store that is up
 * included, since the two cannot both be true.
 */
function readyOf({ value }: { value: Record<string, unknown> }): LiveChangeEvent | undefined {
  const { files, store } = value;
  if (typeof files !== "boolean" || typeof store !== "boolean") {
    return undefined;
  }
  const storeFailure = storeFailureOf({ value: value["storeFailure"] });
  if (storeFailure === false || (store && storeFailure !== undefined)) {
    return undefined;
  }
  return readyOfView({ files, store, storeFailure });
}

/**
 * Read one message off the stream.
 *
 * @param value the message's parsed JSON
 * @returns the message, or `undefined` when it is not exactly one of the three shapes
 */
export function liveChangeEventOf({ value }: { value: unknown }): LiveChangeEvent | undefined {
  if (!isBag(value)) {
    return undefined;
  }
  if (value["kind"] === "ready") {
    return readyOf({ value });
  }
  if (value["kind"] === "changed") {
    const slugs = changedSlugsOf({ value: value["slugs"] });
    return slugs === undefined ? undefined : { kind: "changed", slugs };
  }
  if (value["kind"] === "heartbeat") {
    const atIso = value["atIso"];
    if (typeof atIso !== "string" || Number.isNaN(Date.parse(atIso))) {
      return undefined;
    }
    return { atIso, kind: "heartbeat" };
  }
  return undefined;
}

/**
 * The `ready` message for a set of signals: the store reason rides it only while the store is down, and is omitted
 * rather than sent empty, so the strict reader above always accepts what this builds.
 *
 * @param files whether the file watch is up
 * @param store whether the store listener is up
 * @param storeFailure why the store listener is down, `undefined` when that is not known
 * @returns the message the server sends and a holding tab relays
 */
export function readyOfView({
  files,
  store,
  storeFailure,
}: {
  files: boolean;
  store: boolean;
  storeFailure: StoreListenerFailure | undefined;
}): LiveChangeEvent {
  if (store || storeFailure === undefined) {
    return { files, kind: "ready", store };
  }
  return { files, kind: "ready", store, storeFailure };
}

/**
 * One message as server-sent-event text: its kind as the event name, its JSON as the data.
 *
 * @param event the message
 * @returns the frame, ending in the blank line that closes it
 */
export function liveChangeFrame({ event }: { event: LiveChangeEvent }): string {
  return `event: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`;
}
