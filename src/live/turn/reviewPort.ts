/**
 * The review half of the turn records as store rows: the record (`slack-review-records`, one per ask), the packet
 * (`slack-review-packets`), every verdict a round produced (`slack-review-verdicts`, keyed `<askKey>/<file name>` — the
 * names the files had, so `./checkpoint.ts`'s pure round ordering over entry names is unchanged) and every reviewed
 * answer snapshot (`slack-reviewed-answers`, keyed the same way).
 *
 * The port is deliberately LOW: rows in, rows out, one statement each. What a verdict MEANS — whose it is, whether it
 * is superseded, when it is archived — is `./reviewStore.ts`'s, over this port.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { StoredKeyedDocument } from "../../store/keyedRegister.js";
import type { AskIdentity } from "../ask/identity.js";
import { parseReviewRecord, type ReviewRecord } from "./review.js";
import { type TurnRecordError, TurnRecordErrors } from "./turnRecordErrors.js";
import {
  askKeyOf,
  keyedRowsWithPrefix,
  overwriteKeyed,
  type TurnKeyedOps,
  unparseableImportReason,
} from "./turnRecordStore.js";

/** One stored verdict (or reviewed answer) row, named as its file was. */
interface StoredReviewFile<Document> {
  readonly askKey: string;
  readonly fileName: string;
  readonly document: Document;
  readonly revision: number;
  readonly updatedAt: Date;
}

/** The review rows of every ask. */
export interface ReviewPort {
  /** The ask's review record; absent is `undefined`, one that will not decode is `TURN_RECORD_INVALID`. */
  readonly readRecord: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
  }) => Promise<Result<StoredKeyedDocument<ReviewRecord> | undefined, TurnRecordError>>;
  /** Write the ask's record over whatever stands there. */
  readonly writeRecord: (request: {
    readonly home: string;
    readonly record: ReviewRecord;
  }) => Promise<Result<void, TurnRecordError>>;
  /** Replace the ask's record iff it is still at `expectedRevision`. */
  readonly replaceRecord: (request: {
    readonly home: string;
    readonly record: ReviewRecord;
    readonly expectedRevision: number;
  }) => Promise<Result<void, TurnRecordError>>;
  /** Write the ask's packet over whatever stands there. */
  readonly writePacket: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
    readonly markdown: string;
  }) => Promise<Result<void, TurnRecordError>>;
  /** The ask's packet, or `undefined` when none was written. */
  readonly readPacket: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
  }) => Promise<Result<string | undefined, TurnRecordError>>;
  /** One verdict row by file name, or `undefined`. */
  readonly readVerdict: (request: {
    readonly home: string;
    readonly askKey: string;
    readonly fileName: string;
  }) => Promise<Result<StoredReviewFile<string> | undefined, TurnRecordError>>;
  /** Write a verdict row over whatever stands under that name — the ingest of a reviewer's (re)written file. */
  readonly putVerdict: (request: {
    readonly home: string;
    readonly askKey: string;
    readonly fileName: string;
    readonly text: string;
  }) => Promise<Result<void, TurnRecordError>>;
  /** Create a verdict row; a name already taken is `TURN_RECORD_ALREADY_EXISTS`. */
  readonly insertVerdict: (request: {
    readonly home: string;
    readonly askKey: string;
    readonly fileName: string;
    readonly text: string;
  }) => Promise<Result<void, TurnRecordError>>;
  /** Delete a verdict row iff it is still at `expectedRevision`. */
  readonly deleteVerdict: (request: {
    readonly home: string;
    readonly askKey: string;
    readonly fileName: string;
    readonly expectedRevision: number;
  }) => Promise<Result<void, TurnRecordError>>;
  /**
   * In ONE transaction, move a verdict row iff it is still at `expectedRevision` to the first free of `toFileNames`,
   * answering that name: a moved or missing row is `TURN_RECORD_REVISION_CONFLICT`, every name taken is
   * `TURN_RECORD_ALREADY_EXISTS`, and either way the row still stands where it was — never in neither place.
   */
  readonly moveVerdict: (request: {
    readonly home: string;
    readonly askKey: string;
    readonly fileName: string;
    readonly expectedRevision: number;
    readonly toFileNames: readonly string[];
  }) => Promise<Result<string, TurnRecordError>>;
  /** Every verdict row of one ask, or of every ask when `askKey` is undefined, in key order. */
  readonly verdicts: (request: {
    readonly home: string;
    readonly askKey: string | undefined;
  }) => Promise<Result<readonly StoredReviewFile<string>[], TurnRecordError>>;
  /** Snapshot a reviewed answer under its file name; the same answer rewrites the same row. */
  readonly writeReviewedAnswer: (request: {
    readonly home: string;
    readonly askKey: string;
    readonly fileName: string;
    readonly snapshot: unknown;
  }) => Promise<Result<void, TurnRecordError>>;
  /** A reviewed-answer snapshot by file name, or `undefined`. */
  readonly readReviewedAnswer: (request: {
    readonly home: string;
    readonly askKey: string;
    readonly fileName: string;
  }) => Promise<Result<unknown, TurnRecordError>>;
  /** Every reviewed-answer snapshot of one ask, in key order. */
  readonly reviewedAnswers: (request: {
    readonly home: string;
    readonly askKey: string;
  }) => Promise<Result<readonly StoredReviewFile<unknown>[], TurnRecordError>>;
}

/** The four registers the review port sits over. */
export interface ReviewRegisters {
  readonly records: TurnKeyedOps;
  readonly packets: TurnKeyedOps;
  readonly verdicts: TurnKeyedOps;
  readonly reviewedAnswers: TurnKeyedOps;
}

/**
 * A stored verdict document's text, or why it is not one.
 *
 * @param key the row's key
 * @param value the stored document
 * @returns the verdict text
 */
function verdictText({ key, value }: { key: string; value: unknown }): Result<string, TurnRecordError> {
  const text: unknown = typeof value === "object" && value !== null ? Reflect.get(value, "text") : undefined;
  return typeof text === "string"
    ? ok(text)
    : err(TurnRecordErrors.invalid({ detail: "a verdict row holds no text", key, register: "slack-review-verdicts" }));
}

/**
 * A stored row as the file it was: the ask key and the file name split off its key.
 *
 * @param row the stored row
 * @param document its decoded document
 * @returns the named row
 */
function namedFile<Document>({
  row,
  document,
}: {
  row: StoredKeyedDocument<unknown>;
  document: Document;
}): StoredReviewFile<Document> {
  const slash = row.key.indexOf("/");
  return {
    askKey: row.key.slice(0, slash),
    document,
    fileName: row.key.slice(slash + 1),
    revision: row.revision,
    updatedAt: row.updatedAt,
  };
}

/**
 * The record and packet operations.
 *
 * @param registers the review registers
 * @returns the record and packet half of the port
 */
function recordOperations({
  registers,
}: {
  registers: ReviewRegisters;
}): Pick<ReviewPort, "readPacket" | "readRecord" | "replaceRecord" | "writePacket" | "writeRecord"> {
  return {
    readPacket: async ({ home, identity }) => {
      const row = await registers.packets.get({ home, key: askKeyOf({ identity }) });
      if (row.isErr()) {
        return err(row.error);
      }
      const document = row.value?.document;
      const markdown: unknown =
        typeof document === "object" && document !== null ? Reflect.get(document, "markdown") : undefined;
      return ok(typeof markdown === "string" ? markdown : undefined);
    },
    readRecord: async ({ home, identity }) => {
      const row = await registers.records.get({ home, key: askKeyOf({ identity }) });
      if (row.isErr() || row.value === undefined) {
        return row.map(() => undefined);
      }
      const stored = row.value;
      const register = "slack-review-records";
      const unparseable = unparseableImportReason({ value: stored.document });
      if (unparseable !== undefined) {
        return err(TurnRecordErrors.invalid({ detail: unparseable, key: stored.key, register }));
      }
      const parsed = parseReviewRecord({ value: stored.document });
      if (parsed.isErr()) {
        const detail = `not a review record: ${parsed.error.join("; ")}`;
        return err(TurnRecordErrors.invalid({ detail, key: stored.key, register }));
      }
      return ok({ ...stored, document: parsed.value });
    },
    replaceRecord: async ({ home, record, expectedRevision }) => {
      const written = await registers.records.compareAndSet({
        document: record,
        expectedRevision,
        home,
        key: askKeyOf({ identity: record }),
      });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
    writePacket: async ({ home, identity, markdown }) => {
      const written = await overwriteKeyed({
        document: { markdown },
        home,
        key: askKeyOf({ identity }),
        register: registers.packets,
      });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
    writeRecord: async ({ home, record }) => {
      const key = askKeyOf({ identity: record });
      const written = await overwriteKeyed({ document: record, home, key, register: registers.records });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
  };
}

/**
 * The verdict operations.
 *
 * @param registers the review registers
 * @returns the verdict half of the port
 */
function verdictOperations({
  registers,
}: {
  registers: ReviewRegisters;
}): Pick<ReviewPort, "deleteVerdict" | "insertVerdict" | "moveVerdict" | "putVerdict" | "readVerdict" | "verdicts"> {
  const register = registers.verdicts;
  return {
    moveVerdict: async ({ home, askKey, fileName, expectedRevision, toFileNames }) => {
      const moved = await register.compareAndMove({
        expectedRevision,
        fromKey: `${askKey}/${fileName}`,
        home,
        toKeys: toFileNames.map((name) => `${askKey}/${name}`),
      });
      return moved.map((key) => key.slice(askKey.length + 1));
    },
    deleteVerdict: ({ home, askKey, fileName, expectedRevision }) =>
      register.compareAndDelete({ expectedRevision, home, key: `${askKey}/${fileName}` }),
    insertVerdict: async ({ home, askKey, fileName, text }) => {
      const written = await register.insertIfAbsent({ document: { text }, home, key: `${askKey}/${fileName}` });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
    putVerdict: async ({ home, askKey, fileName, text }) => {
      const written = await overwriteKeyed({ document: { text }, home, key: `${askKey}/${fileName}`, register });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
    readVerdict: async ({ home, askKey, fileName }) => {
      const row = await register.get({ home, key: `${askKey}/${fileName}` });
      if (row.isErr() || row.value === undefined) {
        return row.map(() => undefined);
      }
      const stored = row.value;
      return verdictText({ key: stored.key, value: stored.document }).map((text) =>
        namedFile({ document: text, row: stored }),
      );
    },
    verdicts: async ({ home, askKey }) => {
      const rows = await keyedRowsWithPrefix({
        home,
        keyPrefix: askKey === undefined ? undefined : `${askKey}/`,
        register,
      });
      if (rows.isErr()) {
        return err(rows.error);
      }
      const files: StoredReviewFile<string>[] = [];
      for (const row of rows.value) {
        const text = verdictText({ key: row.key, value: row.document });
        if (text.isErr()) {
          return err(text.error);
        }
        files.push(namedFile({ document: text.value, row }));
      }
      return ok(files);
    },
  };
}

/**
 * The reviewed-answer operations.
 *
 * @param registers the review registers
 * @returns the reviewed-answer half of the port
 */
function reviewedAnswerOperations({
  registers,
}: {
  registers: ReviewRegisters;
}): Pick<ReviewPort, "readReviewedAnswer" | "reviewedAnswers" | "writeReviewedAnswer"> {
  const register = registers.reviewedAnswers;
  return {
    readReviewedAnswer: async ({ home, askKey, fileName }) => {
      const row = await register.get({ home, key: `${askKey}/${fileName}` });
      return row.map((stored) => stored?.document);
    },
    reviewedAnswers: async ({ home, askKey }) => {
      const rows = await keyedRowsWithPrefix({ home, keyPrefix: `${askKey}/`, register });
      return rows.map((stored) => stored.map((row) => namedFile({ document: row.document, row })));
    },
    writeReviewedAnswer: async ({ home, askKey, fileName, snapshot }) => {
      const written = await overwriteKeyed({ document: snapshot, home, key: `${askKey}/${fileName}`, register });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
  };
}

/**
 * The review port over its four registers.
 *
 * @param registers the record, packet, verdict and reviewed-answer registers
 * @returns the port
 */
export function reviewPortOver({ registers }: { registers: ReviewRegisters }): ReviewPort {
  return {
    ...recordOperations({ registers }),
    ...verdictOperations({ registers }),
    ...reviewedAnswerOperations({ registers }),
  };
}
