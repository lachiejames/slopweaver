/**
 * The retired `live/gmail/triage-cards/` directory, read for its ONE-TIME import into the store's `gmail-triage-cards`
 * register. The only place that register touches the legacy path: it is consulted when the register has no import
 * marker, and never again.
 *
 * Each `<card-slug>.json` becomes the row keyed by its slug, with the file's modification time as the row's
 * `updated_at`. An entry that is not a regular file — a directory called `x.json`, a fifo, a link — is SKIPPED, never
 * read: a fifo would block the import forever, and the retired pin writer only ever wrote regular files. A file that is not
 * JSON imports as `{ unparseableImport }`, which the decoder rejects, so it surfaces later as that one slug's
 * `CARD_MALFORMED` — exactly as a corrupt pin did — rather than blocking every other card. A file that will not READ
 * at all refuses the import, because its bytes cannot be carried.
 */
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../stateHome.js";
import type { KeyedImportRecord } from "../../store/keyedRegister.js";
import type { ImportSource } from "../../store/registerImport.js";

/** The field a pin that was not JSON imports under; the card decoder rejects a document carrying it. */
const UNPARSEABLE_IMPORT_FIELD = "unparseableImport";

const PIN_SUFFIX = ".json";

/**
 * Every retired pin, keyed by its card slug.
 *
 * @param home the state home whose retired directory is read
 * @returns the import source: absent when the directory is not there, or the first entry that would not read
 */
export function readTriageCardImport<Failure>({
  home,
  importUnreadable,
}: {
  home: string;
  importUnreadable: (request: { source: string; detail: string }) => Failure;
}): Result<ImportSource<KeyedImportRecord>, Failure> {
  const directory = stateHomePaths({ home }).live.gmail.triageCards;
  const source = relative(home, directory);
  let names: string[];
  try {
    names = readdirSync(directory).toSorted();
  } catch (error: unknown) {
    if (isAbsentError({ error, path: directory })) {
      return ok({ state: "absent" });
    }
    return err(importUnreadable({ detail: errorMessage({ error }), source }));
  }
  const records: KeyedImportRecord[] = [];
  for (const name of names.filter((entry) => entry.endsWith(PIN_SUFFIX))) {
    const path = join(directory, name);
    try {
      const stat = lstatSync(path);
      if (!stat.isFile()) {
        continue;
      }
      records.push({
        key: name.slice(0, -PIN_SUFFIX.length),
        updatedAt: stat.mtime,
        value: jsonOrStandIn({ text: readFileSync(path, "utf8") }),
      });
    } catch (error: unknown) {
      return err(importUnreadable({ detail: errorMessage({ error }), source: join(source, name) }));
    }
  }
  return ok({ records, state: "present" });
}

/** A file's text as the JSON value it holds, or the stand-in the decoder rejects. */
function jsonOrStandIn({ text }: { text: string }): unknown {
  try {
    return JSON.parse(text);
  } catch (error: unknown) {
    return { [UNPARSEABLE_IMPORT_FIELD]: `not JSON: ${errorMessage({ error })}` };
  }
}
