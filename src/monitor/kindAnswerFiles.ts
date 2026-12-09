/**
 * The RETIRED file half both kind answers once lived in (`./noteMutes.ts`, `./escalationHolds.ts`): one JSON record per
 * key in one directory under `hand-steps/`. The answers now live in their registers (`./kindAnswerStore.ts`); this
 * module only READS a retired directory, for each register's one-time import, and nothing writes one any more.
 *
 * Every failure is named, and every record that would not read is listed by key, so the import carries it as an
 * unreadable entry that still keeps its note down.
 */
import { accessSync, constants as fsConstants, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

import { isHandStepId } from "../hand/step.js";
import { errorMessage } from "../lib/errorMessage.js";
import { isRecord } from "../lib/parsers.js";
import { err, ok, type Result } from "../lib/result.js";
import { safeJsonParse } from "../lib/safeJson.js";

import { type KindAnswerFileError, MonitorErrors } from "./errors.js";

const SUFFIX = ".json";

/**
 * Every record one kind answer read whole, the keys whose records would not, and why each would not — a record's own
 * failure, whether it sat in a retired file or in a register's entry (`./kindAnswerStore.ts`).
 */
export interface KindAnswerRead<T> {
  readonly records: readonly T[];
  /** The key of every record that would not read — a reader holds each one down, unknown. */
  readonly unreadable: readonly string[];
  readonly problems: readonly KindAnswerFileError[];
}

/** One kind answer's record parser: the object a record held, checked into that answer's own shape. */
type KindAnswerParse<T> = (options: {
  object: Record<string, unknown>;
  key: string;
  path: string;
}) => Result<T, KindAnswerFileError>;

/**
 * Every record in one retired directory, sorted by key. An absent directory is none; one that will not list (or
 * cannot be searched) is one problem naming it.
 *
 * @param dir the retired directory
 * @param label what a record is, named in a parse failure
 * @param parse the answer's own record check, refusing a malformed object with its path
 * @returns the records, the unreadable keys and each one's problem
 */
export function readRetiredKindAnswers<T>({
  dir,
  label,
  parse,
}: {
  dir: string;
  label: string;
  parse: KindAnswerParse<T>;
}): KindAnswerRead<T> {
  let names: string[];
  try {
    names = readdirSync(dir);
    // A directory that lists but cannot be SEARCHED reads empty here while every record in it stays unread, so a
    // suppression would vanish in the import: the missing search right is a failure, named like any other.
    accessSync(dir, fsConstants.X_OK);
  } catch (error: unknown) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      return { problems: [], records: [], unreadable: [] };
    }
    return {
      problems: [MonitorErrors.kindAnswerStore({ cause: errorMessage({ error }), path: dir })],
      records: [],
      unreadable: [],
    };
  }
  const records: T[] = [];
  const problems: KindAnswerFileError[] = [];
  const unreadable: string[] = [];
  // Case-insensitively, as macOS's own volume answered the retired lookups: a `<key>.JSON` kept its note down there.
  for (const name of names.filter((entry) => entry.toLowerCase().endsWith(SUFFIX)).toSorted()) {
    // Lower-cased too: every key a verb accepts is lower-case, and on that volume it named this same entry.
    const key = name.slice(0, -SUFFIX.length).toLowerCase();
    // A key no verb accepts is no record's: every lookup goes by a valid kind or subject, so it keeps nothing down.
    if (!isHandStepId({ id: key })) {
      continue;
    }
    const path = join(dir, name);
    const read = readObject({ label, path }).andThen((object) => parse({ key, object, path }));
    if (read.isErr()) {
      problems.push(read.error);
      unreadable.push(key);
      continue;
    }
    records.push(read.value);
  }
  return { problems, records, unreadable };
}

/**
 * Read one record file as an object, the answer then checking its fields. Only a REGULAR file is read: a FIFO at the
 * path would block the read forever, so anything else is refused unread and listed like a torn record.
 */
function readObject({
  path,
  label,
}: {
  path: string;
  label: string;
}): Result<Record<string, unknown>, KindAnswerFileError> {
  let parsed: unknown;
  try {
    if (!statSync(path).isFile()) {
      return err(MonitorErrors.kindAnswerStore({ cause: "the record is no regular file", path }));
    }
    parsed = safeJsonParse({ label, text: readFileSync(path, "utf8") });
  } catch (error: unknown) {
    return err(MonitorErrors.kindAnswerStore({ cause: errorMessage({ error }), path }));
  }
  if (!isRecord(parsed)) {
    return err(MonitorErrors.kindAnswerStore({ cause: "the record is not an object", path }));
  }
  return ok(parsed);
}
