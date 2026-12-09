/**
 * The retired `live/gmail/board-drafts/` directory, read for its ONE-TIME import into the store's
 * `gmail-board-draft-receipts` and `gmail-board-draft-claims` registers. The only place those two registers touch the
 * legacy path: a register consults its reader here when it has no import marker, and never again.
 *
 * ## Two kinds of file, two registers
 *
 * `<slug>.<digest>.json` is a receipt and `<slug>.<digest>.claim` a claim a press held while it talked to Gmail; the
 * key of the row is the file name without its suffix. A `.claim.releasing-*` file is a release caught mid-rename and
 * is ignored: whatever claim it was is gone or was put back under its own name.
 *
 * ## A rotten file neither blocks a register nor vanishes
 *
 * A receipt that is not JSON imports as `{ legacyUnparseable }`, which the decoder rejects, so it surfaces as that one
 * key's `BOARD_DRAFT_INVALID`. A claim that cannot be read or parsed imports as `{ claimId: "legacy-unreadable", pid:
 * null }`, which reads as an abandoned claim and refuses the press, the outcome the retired `CLAIM_UNWRITTEN` gave. A
 * file that will not READ at all refuses the import, because its bytes cannot be carried. A name that is not a
 * regular file (a directory called `x.json`, a fifo) is skipped. The file's modification time becomes the row's
 * `updated_at`.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../../stateHome.js";
import type { KeyedImportRecord } from "../../../store/keyedRegister.js";
import type { ImportSource } from "../../../store/registerImport.js";
import { type GmailBoardDraftError, GmailBoardDraftErrors } from "./boardDraft.js";

/** The field a receipt that was not JSON imports under; the receipt decoder rejects a document carrying it. */
export const LEGACY_UNPARSEABLE_FIELD = "legacyUnparseable";

/** The claim id a claim file that could not be read or parsed imports under. */
export const LEGACY_UNREADABLE_CLAIM_ID = "legacy-unreadable";

/** The stored shape of a claim whose file said nothing usable: the holder is unknown, so it reads as abandoned. */
const UNREADABLE_CLAIM = { claimId: LEGACY_UNREADABLE_CLAIM_ID, pid: null } as const;

/**
 * Every `<key><suffix>` regular file in the board-drafts directory as an import record.
 *
 * @param home the state home whose retired directory is read
 * @param suffix `.json` for receipts, `.claim` for claims
 * @param value how one file's text becomes the document it imports as
 * @returns the import source: absent when the directory is not there, or the first file that would not read
 */
function directoryImport({
  home,
  suffix,
  value,
}: {
  home: string;
  suffix: string;
  value: (request: { text: string }) => unknown;
}): Result<ImportSource<KeyedImportRecord>, GmailBoardDraftError> {
  const directory = stateHomePaths({ home }).live.gmail.boardDrafts;
  const source = relative(home, directory);
  let names: string[];
  try {
    names = readdirSync(directory).toSorted();
  } catch (error: unknown) {
    if (isAbsentError({ error, path: directory })) {
      return ok({ state: "absent" });
    }
    return err(GmailBoardDraftErrors.importUnreadable({ detail: errorMessage({ error }), source }));
  }
  const records: KeyedImportRecord[] = [];
  for (const name of names.filter((entry) => entry.endsWith(suffix))) {
    const path = join(directory, name);
    try {
      const stat = statSync(path);
      if (!stat.isFile()) {
        continue;
      }
      records.push({
        key: name.slice(0, -suffix.length),
        updatedAt: stat.mtime,
        value: value({ text: readFileSync(path, "utf8") }),
      });
    } catch (error: unknown) {
      return err(
        GmailBoardDraftErrors.importUnreadable({ detail: errorMessage({ error }), source: join(source, name) }),
      );
    }
  }
  return ok({ records, state: "present" });
}

/**
 * The retired receipts, for the `gmail-board-draft-receipts` register's import.
 *
 * @param home the state home whose retired directory is read
 * @returns the import source, or why it would not read
 */
export function readBoardDraftReceiptImport({
  home,
}: {
  home: string;
}): Result<ImportSource<KeyedImportRecord>, GmailBoardDraftError> {
  return directoryImport({
    home,
    suffix: ".json",
    value: ({ text }) => {
      try {
        return JSON.parse(text);
      } catch (error: unknown) {
        return { [LEGACY_UNPARSEABLE_FIELD]: `not JSON: ${errorMessage({ error })}` };
      }
    },
  });
}

/**
 * The retired claims, for the `gmail-board-draft-claims` register's import.
 *
 * @param home the state home whose retired directory is read
 * @returns the import source, or why it would not read
 */
export function readBoardDraftClaimImport({
  home,
}: {
  home: string;
}): Result<ImportSource<KeyedImportRecord>, GmailBoardDraftError> {
  return directoryImport({
    home,
    suffix: ".claim",
    value: ({ text }) => {
      try {
        const parsed: unknown = JSON.parse(text);
        if (
          typeof parsed === "object" &&
          parsed !== null &&
          "claimId" in parsed &&
          typeof parsed.claimId === "string" &&
          "pid" in parsed &&
          typeof parsed.pid === "number"
        ) {
          return { claimId: parsed.claimId, pid: parsed.pid };
        }
      } catch {
        // A half-written claim: it imports as one whose holder nothing can name.
      }
      return UNREADABLE_CLAIM;
    },
  });
}
