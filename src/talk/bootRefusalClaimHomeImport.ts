/**
 * The retired `$SLOPWEAVER_HOME/talk/boot-refusals/` directory, read for its ONE-TIME import into the store's
 * `talk-boot-refusal-claims` register. The only place that register touches the legacy path: the register consults this
 * reader when it has no import marker, and never again, so a file an old courier writes after the marker is ignored.
 *
 * Each claim was an EMPTY file named for its card, created with `O_EXCL`: its presence was the whole value, so the body
 * is never read or parsed. The file name becomes the row's key and its modification time both the row's `updated_at`
 * and the document's `claimedAtIso`. A name that is not a regular file is skipped; an entry that cannot be inspected
 * refuses the whole import, because a claim silently dropped would let its card wake the chair twice.
 */
import { readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../stateHome.js";
import type { KeyedImportRecord } from "../store/keyedRegister.js";
import type { ImportSource } from "../store/registerImport.js";

import { type BootRefusalClaimError, BootRefusalClaimErrors } from "./bootRefusalClaimErrors.js";

/**
 * Every claim file in the retired directory as an import record.
 *
 * @param home the state home whose retired directory is read
 * @returns absent when the directory is not there, every claim when it is, or the first entry that would not inspect
 */
export function readBootRefusalClaimImport({
  home,
}: {
  home: string;
}): Result<ImportSource<KeyedImportRecord>, BootRefusalClaimError> {
  const directory = stateHomePaths({ home }).talkBootRefusalClaims;
  const source = relative(home, directory);
  let names: string[];
  try {
    names = readdirSync(directory).toSorted();
  } catch (error: unknown) {
    if (isAbsentError({ error, path: directory })) {
      return ok({ state: "absent" });
    }
    return err(BootRefusalClaimErrors.importUnreadable({ detail: errorMessage({ error }), source }));
  }
  const records: KeyedImportRecord[] = [];
  for (const name of names) {
    try {
      const stat = statSync(join(directory, name));
      if (!stat.isFile()) {
        continue;
      }
      records.push({ key: name, updatedAt: stat.mtime, value: { claimedAtIso: stat.mtime.toISOString() } });
    } catch (error: unknown) {
      return err(
        BootRefusalClaimErrors.importUnreadable({ detail: errorMessage({ error }), source: join(source, name) }),
      );
    }
  }
  return ok({ records, state: "present" });
}
