/**
 * The keyed document three small registers share — the owner's snoozes, note mutes and escalation holds — and the pure
 * folding over it. Each was one record file per key in a home directory, and each keeps the property that directory
 * had: a key that is PRESENT holds its step or note down whether or not its record reads, so a torn record never
 * brings back a note the owner put away. A keyed document therefore carries two kinds of entry, a record value the
 * domain decodes on every read and an `unreadable` entry naming why an imported file would not read; both stand.
 *
 * Generic plumbing with no failure type of its own: every refusal is built by the factory the domain hands in, and
 * each domain keeps its own port and error union (`.claude/rules/error-handling.md`).
 */
import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

/** One key's entry: the record as written, or why the file it was imported from would not read. */
type KeyedRegisterEntry = { readonly value: unknown } | { readonly unreadable: string };

/** Every key the register holds, each with its entry. */
export interface KeyedRegisterDocument {
  readonly entries: Readonly<Record<string, KeyedRegisterEntry>>;
}

/** Every record that decoded, the key of every entry that did not, and why each did not, in key order. */
export interface KeyedRegisterRead<T, Problem> {
  readonly records: readonly T[];
  readonly unreadable: readonly string[];
  readonly problems: readonly Problem[];
}

/**
 * The canonical empty document — what an absent retired directory imports, creating the row at revision 1.
 *
 * @returns a document holding no key
 */
export function emptyKeyedRegisterDocument(): KeyedRegisterDocument {
  return { entries: {} };
}

/**
 * Decode one stored entry's envelope. The record value inside is the domain's to decode, on every read.
 *
 * @param value the stored entry
 * @returns the entry, or undefined when it is neither shape
 */
function entryOf({ value }: { value: unknown }): KeyedRegisterEntry | undefined {
  if (!isRecord(value)) {
    return undefined;
  }
  if (Object.hasOwn(value, "value") && !Object.hasOwn(value, "unreadable")) {
    return { value: value["value"] };
  }
  const unreadable = value["unreadable"];
  if (typeof unreadable === "string" && !Object.hasOwn(value, "value")) {
    return { unreadable };
  }
  return undefined;
}

/**
 * Decode a stored keyed document's envelope whole: an object whose `entries` maps each key to one entry shape. A
 * record inside that will not decode is NOT this refusal — it stays present, and suppressive, as an unreadable key.
 *
 * @param value the stored `jsonb` document
 * @param invalid the domain's factory for a document that is not this shape
 * @returns the document, or the domain's refusal
 */
export function decodeKeyedRegisterDocument<Failure>({
  value,
  invalid,
}: {
  value: unknown;
  invalid: (request: { readonly why: string }) => Failure;
}): Result<KeyedRegisterDocument, Failure> {
  if (!isRecord(value) || !isRecord(value["entries"])) {
    return err(invalid({ why: "the document is not an object carrying an `entries` object" }));
  }
  // Built by `fromEntries`, never by assignment, so no key — `__proto__` included — can reach a prototype.
  const entries: [string, KeyedRegisterEntry][] = [];
  for (const [key, stored] of Object.entries(value["entries"])) {
    const entry = entryOf({ value: stored });
    if (entry === undefined) {
      return err(invalid({ why: `the entry under "${key}" carries neither a record value nor an unreadable reason` }));
    }
    entries.push([key, entry]);
  }
  return ok({ entries: Object.fromEntries(entries) });
}

/**
 * Whether a key stands — read or not, the question every suppression asks.
 *
 * @param document the register as read
 * @param key the key asked about
 * @returns true while the document carries an entry under it
 */
export function keyedEntryStands({ document, key }: { document: KeyedRegisterDocument; key: string }): boolean {
  return Object.hasOwn(document.entries, key);
}

/**
 * The document with one key's entry written, replacing any earlier one.
 *
 * @param document the register as read
 * @param key the key written
 * @param value the record kept under it
 * @returns the new document
 */
export function withKeyedRecord({
  document,
  key,
  value,
}: {
  document: KeyedRegisterDocument;
  key: string;
  value: unknown;
}): KeyedRegisterDocument {
  return { entries: { ...document.entries, [key]: { value } } };
}

/**
 * The document with one key's entry removed, whatever it held.
 *
 * @param document the register as read
 * @param key the key removed
 * @returns the new document
 */
export function withoutKeyedEntry({
  document,
  key,
}: {
  document: KeyedRegisterDocument;
  key: string;
}): KeyedRegisterDocument {
  return { entries: Object.fromEntries(Object.entries(document.entries).filter(([held]) => held !== key)) };
}

/**
 * Every entry decoded through the domain's own record check, in key order. An entry that will not decode, or was
 * imported unreadable, is named by its key and its problem — never dropped, so a reader can hold it down.
 *
 * @param document the register as read
 * @param parse the domain's record check for one key's value
 * @param unreadableProblem the domain's problem for an entry imported unreadable
 * @returns the records, the unreadable keys and each one's problem
 */
export function foldKeyedRegister<T, Problem>({
  document,
  parse,
  unreadableProblem,
}: {
  document: KeyedRegisterDocument;
  parse: (request: { readonly key: string; readonly value: unknown }) => Result<T, Problem>;
  unreadableProblem: (request: { readonly key: string; readonly why: string }) => Problem;
}): KeyedRegisterRead<T, Problem> {
  const records: T[] = [];
  const unreadable: string[] = [];
  const problems: Problem[] = [];
  for (const key of Object.keys(document.entries).toSorted()) {
    const entry = document.entries[key]!;
    const read =
      "value" in entry ? parse({ key, value: entry.value }) : err(unreadableProblem({ key, why: entry.unreadable }));
    if (read.isErr()) {
      unreadable.push(key);
      problems.push(read.error);
      continue;
    }
    records.push(read.value);
  }
  return { problems, records, unreadable };
}

/**
 * The keyed document a retired record directory imports into: every record that read under its key, and every file
 * that would not under ITS key with why, so the import keeps holding it down. The directory read pairs each unreadable
 * key with its problem in order; a problem with no key is the directory itself failing to list, and that refuses the
 * import rather than importing an empty register.
 *
 * @param read the retired directory, read by the domain's own file reader
 * @param keyOf the key a decoded record sits under
 * @param whyOf what an unreadable file's problem says, stored on its entry
 * @returns the document to import, or the directory's own failure
 */
export function keyedRegisterImportOf<T, Problem>({
  read,
  keyOf,
  whyOf,
}: {
  read: KeyedRegisterRead<T, Problem>;
  keyOf: (record: T) => string;
  whyOf: (problem: Problem) => string;
}): Result<KeyedRegisterDocument, Problem> {
  if (read.problems.length !== read.unreadable.length) {
    return err(read.problems[read.unreadable.length]!);
  }
  const byKey = new Map<string, KeyedRegisterEntry[]>();
  const file = ({ key, entry }: { key: string; entry: KeyedRegisterEntry }): void => {
    const held = byKey.get(key);
    if (held === undefined) {
      byKey.set(key, [entry]);
      return;
    }
    held.push(entry);
  };
  for (const record of read.records) {
    file({ entry: { value: record }, key: keyOf(record) });
  }
  for (const [index, key] of read.unreadable.entries()) {
    file({ entry: { unreadable: whyOf(read.problems[index]!) }, key });
  }
  return ok({
    entries: Object.fromEntries(
      [...byKey].map(([key, held]): [string, KeyedRegisterEntry] => [key, mergedImportEntry({ held, key })]),
    ),
  });
}

/**
 * One key's imported entry. Two retired files can name one key — on a case-sensitive volume, two spellings of one
 * file name — and neither may be dropped or silently chosen: the key stands as UNREADABLE, naming every one, so it
 * still holds its step or note down and the conflict is shown rather than resolved by whichever was listed last.
 *
 * @param key the key every entry was filed under
 * @param held every entry the retired files gave it, in listing order
 * @returns the one entry, or an unreadable entry naming them all
 */
function mergedImportEntry({ key, held }: { key: string; held: readonly KeyedRegisterEntry[] }): KeyedRegisterEntry {
  const [only] = held;
  if (held.length === 1 && only !== undefined) {
    return only;
  }
  const each = held.map((entry) =>
    "value" in entry ? `a record ${JSON.stringify(entry.value)}` : `an unreadable file (${entry.unreadable})`,
  );
  return {
    unreadable: `${String(held.length)} retired files name the key ${key}, so none was chosen: ${each.join("; ")}`,
  };
}
