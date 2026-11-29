/**
 * The envelope `reading last --producer <x> --json` prints: the ledger row's fields flat beside a
 * `document`. Every page that reads the supervisor tick's own recording rather than running a verb itself
 * — `now`, `workstreams` — narrows its document through `readingOf`, so the live path and the recorded one
 * can never disagree about a shape.
 */
import { isBag, str } from "../../lib/bag";
import type { LiveState } from "../../lib/liveState";

/** One recorded reading of a verb, with who took it and when it was true. */
export interface Reading<T> {
  /** Who appended it — a tick label such as `tick-248`, a session, `fixture-capture`. */
  readonly by: string;
  readonly readingId: string;
  /** When the document was true of the machine — the ledger's own stamp, which the tile ages. */
  readonly observedAtIso: string;
  readonly recordedAtIso: string;
  readonly value: T;
}

/**
 * Read the object `reading last --producer <x> --json` prints, narrowing its `document` with `read`.
 *
 * @param read the document reader for one producer
 * @returns the reading, or `undefined` when the payload is not one or its document will not read
 */
export function readingOf<T>({
  payload,
  read,
}: {
  payload: unknown;
  read: (document: unknown) => T | undefined;
}): Reading<T> | undefined {
  if (!isBag(payload)) {
    return undefined;
  }
  const by = str({ bag: payload, key: "by" });
  const readingId = str({ bag: payload, key: "readingId" });
  const observedAtIso = str({ bag: payload, key: "observedAtIso" });
  const recordedAtIso = str({ bag: payload, key: "recordedAtIso" });
  const value = read(payload.document);
  if (
    by === undefined ||
    readingId === undefined ||
    observedAtIso === undefined ||
    recordedAtIso === undefined ||
    value === undefined
  ) {
    return undefined;
  }
  return { by, observedAtIso, readingId, recordedAtIso, value };
}

/** The refusal code `reading last` exits 3 with when the producer has recorded nothing yet. */
export const NO_READING = "NO_READING";

/** The keys of the runner's `LiveExpectedEmpty` envelope (`../../lib/liveVerbs.ts`), and no others. */
const ENVELOPE_KEYS: ReadonlySet<string> = new Set(["code", "kind", "why"]);

/** No reading recorded for the producer yet: an answer, so a page draws its empty state rather than a failure. */
export interface ReadingNotRecorded {
  readonly kind: "not-recorded";
  /** The verb's own sentence. */
  readonly why: string;
}

/** A producer's last reading as a page takes it: the recorded one, or the answer that there is none yet. */
export type RecordedReading<T> = Reading<T> | ReadingNotRecorded;

/**
 * Whether a reading is the not-recorded answer.
 *
 * @param reading the reading as it read
 * @returns true for the not-recorded arm
 */
export function isReadingNotRecorded<T>(reading: RecordedReading<T>): reading is ReadingNotRecorded {
  // Keyed on the field every recorded reading carries, never on `kind`, so no document can pass itself off as absent.
  return !("readingId" in reading);
}

/**
 * Whether a value a generic frame holds is exactly the not-recorded answer, for a frame such as a tile that cannot
 * know its reading's type. Narrow on purpose: the two keys {@link ReadingNotRecorded} carries and no others, so no
 * document that happens to say `kind: "not-recorded"` passes for an absent reading.
 *
 * @param value whatever the frame's ready state holds
 * @returns true only for the not-recorded answer
 */
export function isNotRecordedValue(value: unknown): value is ReadingNotRecorded {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const keys = Object.keys(value);
  return (
    keys.length === 2 &&
    "kind" in value &&
    value.kind === "not-recorded" &&
    "why" in value &&
    typeof value.why === "string"
  );
}

/**
 * The readings a frame may take an age from: every source but one whose producer has recorded nothing, since an
 * answer that there is no reading has no instant of its own and its route stamp would read as a fresh one.
 *
 * @param sources the channels a frame's figures are drawn from, each with what it is
 * @returns those that hold an age
 */
export function agedSourcesOf<S extends { readonly state: LiveState<unknown> }>({
  sources,
}: {
  sources: readonly S[];
}): readonly S[] {
  return sources.filter((source) => !(source.state.phase === "ready" && isNotRecordedValue(source.state.value)));
}

/**
 * Read a `reading last` payload whose row declares `NO_READING` as its expected-empty exit: the runner's envelope for
 * that code as {@link ReadingNotRecorded}, anything else through {@link readingOf}.
 *
 * @param payload the live reading's payload, untrusted
 * @param read the document reader for one producer
 * @returns the reading, or `undefined` when it reads as neither — another refusal code included
 */
export function readingOrNotRecordedOf<T>({
  payload,
  read,
}: {
  payload: unknown;
  read: (document: unknown) => T | undefined;
}): RecordedReading<T> | undefined {
  const envelope = notRecordedEnvelopeOf({ payload });
  if (envelope !== "not-an-envelope") {
    return envelope;
  }
  return readingOf({ payload, read });
}

/**
 * The runner's expected-empty envelope for {@link NO_READING}, read: the not-recorded answer, `undefined` for an envelope
 * that is not exactly that one, or `"not-an-envelope"` for a payload that is the verb's own document.
 *
 * @returns the answer, the refusal, or the word that the payload is a document
 */
function notRecordedEnvelopeOf({ payload }: { payload: unknown }): ReadingNotRecorded | undefined | "not-an-envelope" {
  if (!isBag(payload) || payload["kind"] !== "expected-empty") {
    return "not-an-envelope";
  }
  const why = payload["why"];
  // Exactly the runner's three keys: the envelope travels in-band, so anything beyond them is the verb's own stdout.
  const onlyEnvelopeKeys = Object.keys(payload).every((key) => ENVELOPE_KEYS.has(key));
  if (payload["code"] !== NO_READING || typeof why !== "string" || !onlyEnvelopeKeys) {
    return undefined;
  }
  return { kind: "not-recorded", why };
}

/**
 * A whole-envelope reader, such as `readWakeReading`, lifted to take the not-recorded answer too: the runner's
 * {@link NO_READING} envelope reads as {@link ReadingNotRecorded}, and every other payload goes to `read` unchanged.
 * Built once at module scope, so a page's channel keeps one reader across renders.
 *
 * @param read the reader for a recorded reading's envelope
 * @returns the lifted reader
 */
export function recordedReaderOf<T>({
  read,
}: {
  read: (payload: unknown) => Reading<T> | undefined;
}): (payload: unknown) => RecordedReading<T> | undefined {
  return (payload) => {
    const envelope = notRecordedEnvelopeOf({ payload });
    if (envelope !== "not-an-envelope") {
      return envelope;
    }
    return read(payload);
  };
}

/**
 * A channel's recorded reading, for a judgement that joins its value to others and says the gap itself: `undefined`
 * while it loads, when it failed with nothing kept, and when the producer has recorded nothing yet.
 *
 * @returns the reading, or `undefined`
 */
export function recordedValueOf<T>({ state }: { state: LiveState<RecordedReading<T>> }): Reading<T> | undefined {
  if (state.phase !== "ready" || isReadingNotRecorded(state.value)) {
    return undefined;
  }
  return state.value;
}

/**
 * Whether a channel holds the answer that its producer has recorded nothing yet — drawn as an empty state with who
 * records it, never as a failed read. One kept over a failed re-read still holds it; its stale mark says the rest.
 *
 * @returns true for the not-recorded answer
 */
export function holdsNotRecorded<T>({ state }: { state: LiveState<RecordedReading<T>> }): boolean {
  return state.phase === "ready" && isReadingNotRecorded(state.value);
}
