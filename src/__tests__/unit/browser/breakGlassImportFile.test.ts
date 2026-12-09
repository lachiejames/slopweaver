/**
 * {@link readBrowserBreakGlassImportFile} — the read of the retired journal its one-time import consults, over a real
 * temp home. What it must never do is carry a line it could not decode into the store as text: a reason is free text
 * somebody typed, so an undecodable line becomes a placeholder holding only its line number.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { buildBrowserBreakGlassGrant } from "../../../browser/breakGlass.js";
import { readBrowserBreakGlassImportFile } from "../../../browser/breakGlassStoreRows.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "break-glass-import-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const GRANT = buildBrowserBreakGlassGrant({
  issuedAtIso: "2026-12-09T01:00:00.000Z",
  page: "https://example.test/form",
  reason: "one form",
  sessionId: "session-a",
});

/** Write the retired journal under the temp home. */
function writeJournal({ text }: { text: string }): string {
  const path = stateHomePaths({ home }).browserBreakGlassJsonl;
  mkdirSync(stateHomePaths({ home }).ledgers, { recursive: true });
  writeFileSync(path, text);
  return path;
}

describe("readBrowserBreakGlassImportFile", () => {
  it("answers absent when no journal was ever written", () => {
    expect(unwrap(readBrowserBreakGlassImportFile({ home }))).toEqual({ state: "absent" });
  });

  it("keeps every nonblank line in order, a torn one as a placeholder carrying none of its text", () => {
    writeJournal({
      text: `${JSON.stringify(GRANT)}\n\n{"reason":"a private reason nobody may copy"\n${JSON.stringify(GRANT)}\n`,
    });

    const read = unwrap(readBrowserBreakGlassImportFile({ home }));

    expect(read).toEqual({
      records: [
        { grant: GRANT, line: 1 },
        { grant: null, line: 3 },
        { grant: GRANT, line: 4 },
      ],
      state: "present",
    });
    expect(JSON.stringify(read)).not.toContain("a private reason nobody may copy");
  });

  it("refuses a journal that is a link rather than following it", () => {
    const elsewhere = join(home, "elsewhere.jsonl");
    writeFileSync(elsewhere, `${JSON.stringify(GRANT)}\n`);
    mkdirSync(stateHomePaths({ home }).ledgers, { recursive: true });
    symlinkSync(elsewhere, stateHomePaths({ home }).browserBreakGlassJsonl);

    expect(unwrapErr(readBrowserBreakGlassImportFile({ home })).code).toBe("BROWSER_BREAK_GLASS_IMPORT_UNREADABLE");
  });
});
