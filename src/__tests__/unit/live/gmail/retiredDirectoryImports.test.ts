/**
 * The two retired Gmail directories, read once for their registers' imports: the triage card pins, and the board
 * draft receipts and claims. A rotten file neither blocks its register nor vanishes — it imports as a stand-in the
 * decoder refuses — an entry that is not a regular file is skipped, and a missing directory is an absent import.
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap } from "#lib/result.js";
import {
  readBoardDraftClaimImport,
  readBoardDraftReceiptImport,
} from "../../../../cli/commands/gmail/boardDraftHomeImport.js";
import { readTriageCardImport } from "../../../../live/gmail/triageCardHomeImport.js";
import { stateHomePaths } from "../../../../stateHome.js";

const WRITTEN = new Date("2026-11-30T09:00:00.000Z");

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A throwaway home, removed after the case. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "gmail-retired-"));
  homes.push(home);
  return home;
}

/** Write one retired file into `directory`, dated {@link WRITTEN}. */
function retired({ directory, name, text }: { directory: string; name: string; text: string }): void {
  mkdirSync(directory, { recursive: true });
  const path = join(directory, name);
  writeFileSync(path, text, "utf8");
  utimesSync(path, WRITTEN, WRITTEN);
}

/** The triage import, its failure rendered as plain text. */
function triageImport({ home }: { home: string }): ReturnType<typeof readTriageCardImport<string>> {
  return readTriageCardImport({ home, importUnreadable: ({ source, detail }) => `${source}: ${detail}` });
}

describe("readTriageCardImport", () => {
  it("reads a home with no pin directory as an absent import", () => {
    expect(unwrap(triageImport({ home: freshHome() }))).toEqual({ state: "absent" });
  });

  it("imports each pin under its slug, a pin that is not JSON as the stand-in, and skips a directory", () => {
    const home = freshHome();
    const directory = stateHomePaths({ home }).live.gmail.triageCards;
    retired({ directory, name: "a-card.json", text: '{"status":"open"}' });
    retired({ directory, name: "b-card.json", text: "{torn" });
    mkdirSync(join(directory, "c-card.json"));

    const read = unwrap(triageImport({ home }));

    expect(read).toEqual({
      records: [
        { key: "a-card", updatedAt: WRITTEN, value: { status: "open" } },
        { key: "b-card", updatedAt: WRITTEN, value: { unparseableImport: expect.stringContaining("not JSON: ") } },
      ],
      state: "present",
    });
  });
});

describe("the board draft directory's two imports", () => {
  it("reads a home with no board-drafts directory as absent for both registers", () => {
    const home = freshHome();
    expect(unwrap(readBoardDraftReceiptImport({ home }))).toEqual({ state: "absent" });
    expect(unwrap(readBoardDraftClaimImport({ home }))).toEqual({ state: "absent" });
  });

  it("splits receipts from claims by suffix, and imports a rotten one as the stand-in its decoder refuses", () => {
    const home = freshHome();
    const directory = stateHomePaths({ home }).live.gmail.boardDrafts;
    retired({ directory, name: "mail.abc.json", text: '{"draftId":"r-1"}' });
    retired({ directory, name: "mail.def.json", text: "{torn" });
    retired({ directory, name: "mail.abc.claim", text: '{"claimId":"c-1","pid":4242}' });
    retired({ directory, name: "mail.def.claim", text: "" });
    retired({ directory, name: "mail.abc.claim.releasing-1", text: "{}" });

    expect(unwrap(readBoardDraftReceiptImport({ home }))).toEqual({
      records: [
        { key: "mail.abc", updatedAt: WRITTEN, value: { draftId: "r-1" } },
        { key: "mail.def", updatedAt: WRITTEN, value: { unparseableImport: expect.stringContaining("not JSON: ") } },
      ],
      state: "present",
    });
    expect(unwrap(readBoardDraftClaimImport({ home }))).toEqual({
      records: [
        { key: "mail.abc", updatedAt: WRITTEN, value: { claimId: "c-1", pid: 4242 } },
        { key: "mail.def", updatedAt: WRITTEN, value: { claimId: "unreadable-import", pid: null } },
      ],
      state: "present",
    });
  });
});
