/**
 * A probe domain over the ledger (`src/store/ledgerRegister.ts`) for its own tests, unit and integration: an error
 * union with its factory and a listing of old files — what every real domain hands the adapter. Its old files are
 * `<home>/old/one.jsonl` (the single stream) and `<home>/old/runs/<run>.jsonl` (one stream each).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import type { LedgerErrorFactories, LedgerImportFile, StoredLedgerLine } from "../store/ledgerRegister.js";
import { ledgerLineText } from "../store/ledgerRegister.js";

/** The probe domain's failures, one per factory. */
export type ProbeLedgerError =
  | { readonly code: "PROBE_LEDGER_STORE_UNAVAILABLE"; readonly message: string }
  | { readonly code: "PROBE_ALREADY_APPENDED"; readonly message: string; readonly seq: number }
  | { readonly code: "PROBE_LEDGER_IMPORT_UNREADABLE"; readonly message: string; readonly source: string }
  | { readonly code: "PROBE_LINE_INVALID"; readonly message: string };

/** The probe domain's factory, as the adapter is handed it. */
export const ProbeLedgerErrors: LedgerErrorFactories<ProbeLedgerError> = {
  alreadyAppended: ({ uniqueKey, seq }) => ({
    code: "PROBE_ALREADY_APPENDED",
    message: `${uniqueKey} was appended at ${String(seq)}`,
    seq,
  }),
  importUnreadable: ({ source, detail }) => ({
    code: "PROBE_LEDGER_IMPORT_UNREADABLE",
    message: `${source}: ${detail}`,
    source,
  }),
  lineInvalid: ({ detail }) => ({ code: "PROBE_LINE_INVALID", message: detail }),
  storeUnavailable: ({ doing, reason }) => ({
    code: "PROBE_LEDGER_STORE_UNAVAILABLE",
    message: `the store could not ${doing}: ${reason}`,
  }),
};

/** The probe's old files, deliberately listed out of path order. */
const PROBE_FILES: readonly { readonly relativePath: string; readonly stream: string }[] = [
  { relativePath: "old/runs/b.jsonl", stream: "runs/b" },
  { relativePath: "old/one.jsonl", stream: "" },
  { relativePath: "old/runs/a.jsonl", stream: "runs/a" },
];

/**
 * The probe domain's listing of its old files under one home.
 *
 * @param home the home the files live under
 * @returns every file, existing or not
 */
export function probeLedgerFiles({ home }: { home: string }): readonly LedgerImportFile[] {
  return PROBE_FILES.map((file) => ({ ...file, path: join(home, file.relativePath) }));
}

/**
 * Write one old file under the home, its directories made.
 *
 * @param home the throwaway home
 * @param relativePath the file below the home, its parent directories made first
 * @param bytes its whole contents
 */
export function writeOldLedgerFile({
  home,
  relativePath,
  bytes,
}: {
  home: string;
  relativePath: string;
  bytes: Buffer;
}): void {
  mkdirSync(dirname(join(home, relativePath)), { recursive: true });
  writeFileSync(join(home, relativePath), bytes);
}

/**
 * Each stored line as its text, or `<unreadable>` for one that is not UTF-8.
 *
 * @param lines the stored lines
 * @returns their texts, in order
 */
export function ledgerTexts({ lines }: { lines: readonly StoredLedgerLine[] }): string[] {
  return lines.map((line) => {
    const text = ledgerLineText({ line: line.line });
    if (text === undefined) {
      return "<unreadable>";
    }
    return text;
  });
}
