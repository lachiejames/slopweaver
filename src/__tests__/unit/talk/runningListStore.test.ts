/**
 * The running list's files: an append lands, survives a fresh read, is the owner's alone, and a broken file is an
 * error; a removal is one journal row a read then honours, refused for the owner's item, and a broken journal refused.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { RunningListErrors } from "../../../talk/runningListErrors.js";
import {
  appendRunningList,
  readRunningList,
  readRunningListRemovals,
  removeFromRunningList,
} from "../../../talk/runningListStore.js";

const AT = "2026-10-12T09:30:00.000Z";

const REMOVED_AT = "2026-10-12T10:00:00.000Z";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "running-list-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("running list store", () => {
  it("reads a home that never held an item as the empty list", () => {
    expect(unwrap(readRunningList({ home }))).toEqual({ items: [], nextSeq: 1, version: 1 });
  });

  it("writes an append that a fresh read returns, at mode 0600", () => {
    const added = unwrap(
      appendRunningList({ draft: { id: "a", origin: "owner", text: "C0SYN000021\n" }, home, nowIso: () => AT }),
    );
    expect(added).toEqual({
      appended: true,
      item: { atIso: AT, id: "a", origin: "owner", seq: 1, text: "C0SYN000021\n" },
    });
    expect(unwrap(readRunningList({ home })).items).toEqual([added.item]);
    expect(statSync(stateHomePaths({ home }).talkRunningListJson).mode & 0o777).toBe(0o600);
  });

  it("answers a retry with the stored item and does not number it again", () => {
    appendRunningList({ draft: { id: "a", origin: "voice", text: "first" }, home, nowIso: () => AT });
    const again = unwrap(
      appendRunningList({ draft: { id: "a", origin: "voice", text: "first" }, home, nowIso: () => AT }),
    );
    expect(again.appended).toBe(false);
    expect(unwrap(readRunningList({ home })).nextSeq).toBe(2);
  });

  it("reports a file that is not a running list, and refuses to add on top of it", () => {
    const path = stateHomePaths({ home }).talkRunningListJson;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, "{not json");
    expect(unwrapErr(readRunningList({ home })).code).toBe("STORE_UNREADABLE");
    expect(
      unwrapErr(appendRunningList({ draft: { id: "a", origin: "owner", text: "t" }, home, nowIso: () => AT })).code,
    ).toBe("STORE_UNREADABLE");
  });

  it("removes a voice item by journalling it whole at 0600, leaving the list file as it was", () => {
    appendRunningList({ draft: { id: "o", origin: "owner", text: "mine" }, home, nowIso: () => AT });
    const voice = unwrap(
      appendRunningList({ draft: { id: "v", origin: "voice", text: "*on it*" }, home, nowIso: () => AT }),
    ).item;
    const paths = stateHomePaths({ home });
    const listBefore = readFileSync(paths.talkRunningListJson, "utf8");
    const removed = unwrap(
      removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 2 }),
    );
    expect(removed).toEqual({
      journalPath: paths.talkRunningListRemovalsJsonl,
      removal: { item: voice, removedAtIso: REMOVED_AT, removedBy: { kind: "terminal" } },
    });
    expect(readFileSync(paths.talkRunningListJson, "utf8")).toBe(listBefore);
    expect(statSync(paths.talkRunningListRemovalsJsonl).mode & 0o777).toBe(0o600);
    expect(unwrap(readRunningListRemovals({ home }))).toEqual([removed.removal]);
    expect(unwrap(readRunningList({ home })).items.map((item) => item.id)).toEqual(["o"]);
  });

  it("refuses the owner's item and a number not held, writing no journal at all", () => {
    appendRunningList({ draft: { id: "o", origin: "owner", text: "mine" }, home, nowIso: () => AT });
    const by = { kind: "console" } as const;
    expect(unwrapErr(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: by, seq: 1 })).code).toBe(
      "OWNER_ITEM_PROTECTED",
    );
    expect(unwrapErr(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: by, seq: 9 })).code).toBe(
      "ITEM_NOT_HELD",
    );
    expect(existsSync(stateHomePaths({ home }).talkRunningListRemovalsJsonl)).toBe(false);
  });

  it("refuses a second removal of the same number, and never gives the number again", () => {
    appendRunningList({ draft: { id: "v", origin: "voice", text: "t" }, home, nowIso: () => AT });
    const by = { kind: "terminal" } as const;
    unwrap(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: by, seq: 1 }));
    expect(unwrapErr(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: by, seq: 1 })).code).toBe(
      "ITEM_NOT_HELD",
    );
    const next = unwrap(appendRunningList({ draft: { id: "w", origin: "voice", text: "t" }, home, nowIso: () => AT }));
    expect([next.appended, next.item.seq]).toEqual([true, 2]);
    expect(unwrap(readRunningList({ home })).items.map((item) => item.seq)).toEqual([2]);
  });

  it("refuses an add retried with a removed item's request id, writing nothing and giving no number", () => {
    appendRunningList({ draft: { id: "v", origin: "voice", text: "t" }, home, nowIso: () => AT });
    unwrap(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 1 }));
    const path = stateHomePaths({ home }).talkRunningListJson;
    const before = readFileSync(path, "utf8");
    expect(
      unwrapErr(appendRunningList({ draft: { id: "v", origin: "voice", text: "t" }, home, nowIso: () => AT })),
    ).toEqual(RunningListErrors.itemRemoved({ id: "v", seq: 1 }));
    expect(readFileSync(path, "utf8")).toBe(before);
    expect(unwrap(readRunningList({ home }))).toEqual({ items: [], nextSeq: 2, version: 1 });
  });

  it("keeps refusing the removed request id after a later add rewrites the list without it", () => {
    appendRunningList({ draft: { id: "v", origin: "voice", text: "t" }, home, nowIso: () => AT });
    unwrap(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 1 }));
    unwrap(appendRunningList({ draft: { id: "o", origin: "owner", text: "kept" }, home, nowIso: () => AT }));
    expect(
      unwrapErr(appendRunningList({ draft: { id: "v", origin: "voice", text: "t" }, home, nowIso: () => AT })).code,
    ).toBe("ITEM_REMOVED");
  });

  it("never gives a removed number again when the list file is lost and the journal outlives it", () => {
    appendRunningList({ draft: { id: "old", origin: "voice", text: "t" }, home, nowIso: () => AT });
    unwrap(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 1 }));
    rmSync(stateHomePaths({ home }).talkRunningListJson);
    expect(unwrap(readRunningList({ home }))).toEqual({ items: [], nextSeq: 2, version: 1 });
    const next = unwrap(
      appendRunningList({ draft: { id: "new", origin: "voice", text: "t" }, home, nowIso: () => AT }),
    );
    expect([next.appended, next.item.seq]).toEqual([true, 2]);
  });

  it("brings a journal already there back to 0600 on the next removal", () => {
    for (const id of ["v", "w"]) {
      appendRunningList({ draft: { id, origin: "voice", text: id }, home, nowIso: () => AT });
    }
    unwrap(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 1 }));
    const journal = stateHomePaths({ home }).talkRunningListRemovalsJsonl;
    chmodSync(journal, 0o644);
    unwrap(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 2 }));
    expect(statSync(journal).mode & 0o777).toBe(0o600);
  });

  it("rewrites the list file without a removed item on the next add", () => {
    appendRunningList({ draft: { id: "v", origin: "voice", text: "gone" }, home, nowIso: () => AT });
    unwrap(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 1 }));
    appendRunningList({ draft: { id: "o", origin: "owner", text: "kept" }, home, nowIso: () => AT });
    const written = readFileSync(stateHomePaths({ home }).talkRunningListJson, "utf8");
    expect([written.includes('"gone"'), written.includes('"kept"'), written.includes('"nextSeq": 3')]).toEqual([
      false,
      true,
      true,
    ]);
  });

  it("refuses every read and add over a removals journal that will not read, never reading it as empty", () => {
    appendRunningList({ draft: { id: "v", origin: "voice", text: "t" }, home, nowIso: () => AT });
    unwrap(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 1 }));
    const journal = stateHomePaths({ home }).talkRunningListRemovalsJsonl;
    writeFileSync(journal, `${readFileSync(journal, "utf8")}{torn`);
    expect(unwrapErr(readRunningList({ home }))).toEqual(
      RunningListErrors.removalsUnreadable({ path: journal, why: "line 2 is not JSON" }),
    );
    expect(
      unwrapErr(appendRunningList({ draft: { id: "o", origin: "owner", text: "t" }, home, nowIso: () => AT })).code,
    ).toBe("REMOVALS_UNREADABLE");
    expect(
      unwrapErr(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 1 }))
        .code,
    ).toBe("REMOVALS_UNREADABLE");
  });

  it("refuses a journal whose last row has no newline, naming the file and the repair", () => {
    appendRunningList({ draft: { id: "v", origin: "voice", text: "t" }, home, nowIso: () => AT });
    unwrap(removeFromRunningList({ home, nowIso: () => REMOVED_AT, removedBy: { kind: "terminal" }, seq: 1 }));
    const journal = stateHomePaths({ home }).talkRunningListRemovalsJsonl;
    writeFileSync(journal, readFileSync(journal, "utf8").trimEnd());
    expect(unwrapErr(readRunningList({ home }))).toEqual(
      RunningListErrors.removalsUnreadable({
        path: journal,
        why:
          "its last line has no newline, so a removal was cut off mid-write and did not take; delete that unfinished " +
          "last line to repair it, and remove the item again if the list still shows it",
      }),
    );
  });

  it("reads the list again once the unfinished last line is deleted, the repair the refusal names", () => {
    appendRunningList({ draft: { id: "v", origin: "voice", text: "t" }, home, nowIso: () => AT });
    const journal = stateHomePaths({ home }).talkRunningListRemovalsJsonl;
    mkdirSync(dirname(journal), { recursive: true });
    writeFileSync(journal, '{"item":{"atIso"');
    expect(unwrapErr(readRunningList({ home })).code).toBe("REMOVALS_UNREADABLE");
    writeFileSync(journal, "");
    expect(unwrap(readRunningList({ home })).items.map((item) => item.id)).toEqual(["v"]);
  });

  it("reads an item stored under the owner's origin, and keeps it on the next append", () => {
    const path = stateHomePaths({ home }).talkRunningListJson;
    mkdirSync(dirname(path), { recursive: true });
    const stored = { atIso: AT, id: "a", origin: "owner", seq: 1, text: "t" };
    writeFileSync(path, JSON.stringify({ items: [stored], nextSeq: 2, version: 1 }));
    expect(unwrap(readRunningList({ home })).items).toEqual([stored]);
    appendRunningList({ draft: { id: "b", origin: "voice", text: "u" }, home, nowIso: () => AT });
    const written = [...readFileSync(path, "utf8").matchAll(/"origin":\s*"(\w+)"/gu)].map((match) => match[1]);
    expect(written).toEqual(["voice", "owner"]);
  });
});
