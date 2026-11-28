/**
 * Removing from the running list, its pure half: the number a removal names, which item it may take, the one line a
 * removal row is, what a read refuses in the journal, what the rows do to the list a read answers, and who the row
 * says removed it.
 */
import { describe, expect, it } from "vitest";

import { CONSOLE_CHILD_ENV } from "../../../builtCli/consoleRebuildWait.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { CLAUDE_CODE_SESSION_ID_ENV, CODEX_THREAD_ID_ENV } from "../../../supervisor/session.js";
import {
  EMPTY_RUNNING_LIST,
  type RunningListDocument,
  type RunningListItem,
  withRunningListItem,
} from "../../../talk/runningList.js";
import { RunningListErrors } from "../../../talk/runningListErrors.js";
import {
  type RunningListRemoval,
  removableRunningListItem,
  removalOfRequest,
  runningListRemovalLine,
  runningListRemovalOf,
  runningListRemovalProblem,
  runningListRemoverOf,
  runningListSeqOf,
  withoutRemovedItems,
} from "../../../talk/runningListRemovals.js";

const AT = "2026-10-12T09:30:00.000Z";

const REMOVED_AT = "2026-10-12T10:00:00.000Z";

const PATH = "/h/talk/running-list-removals.jsonl";

/** A list holding an owner item (#1), a voice item (#2) and a fleet item (#3), newest first. */
function mixedList(): RunningListDocument {
  let document = EMPTY_RUNNING_LIST;
  const drafts = [
    { id: "o", origin: "owner", text: "call acme" },
    { id: "v", label: "a draft", origin: "voice", text: "*on it*" },
    { from: "the-chair", id: "f", origin: "fleet", text: "C0SYN000021" },
  ] as const;
  for (const draft of drafts) {
    document = withRunningListItem({ atIso: AT, document, draft }).document;
  }
  return document;
}

/** The item a list holds at a number, which the test is sure of. */
function itemAt({ document, seq }: { document: RunningListDocument; seq: number }): RunningListItem {
  return document.items.find((item) => item.seq === seq)!;
}

/** A removal of the list's voice item, run from the console. */
function voiceRemoval(): RunningListRemoval {
  return { item: itemAt({ document: mixedList(), seq: 2 }), removedAtIso: REMOVED_AT, removedBy: { kind: "console" } };
}

describe("removableRunningListItem", () => {
  it("takes a voice item and a fleet item the list holds", () => {
    const document = mixedList();
    expect(unwrap(removableRunningListItem({ document, seq: 2 })).id).toBe("v");
    expect(unwrap(removableRunningListItem({ document, seq: 3 })).id).toBe("f");
  });

  it("refuses the owner's own item, by its code", () => {
    expect(unwrapErr(removableRunningListItem({ document: mixedList(), seq: 1 }))).toEqual(
      RunningListErrors.ownerItemProtected({ seq: 1 }),
    );
  });

  it("refuses a number the list does not hold, on an empty list too", () => {
    expect(unwrapErr(removableRunningListItem({ document: mixedList(), seq: 4 })).code).toBe("ITEM_NOT_HELD");
    expect(unwrapErr(removableRunningListItem({ document: EMPTY_RUNNING_LIST, seq: 1 })).code).toBe("ITEM_NOT_HELD");
  });
});

describe("runningListSeqOf", () => {
  it("reads a whole number from 1, and the largest safe one", () => {
    expect([unwrap(runningListSeqOf({ text: "1" })), unwrap(runningListSeqOf({ text: "9007199254740991" }))]).toEqual([
      1, 9007199254740991,
    ]);
  });

  it("refuses nothing given, zero, a sign, padding, a fraction, words and a number past safe", () => {
    const given = [undefined, "0", "-1", "+1", "04", " 4", "1.5", "1e3", "four", "9007199254740992"];
    expect(given.map((text) => unwrapErr(runningListSeqOf({ text })))).toEqual(
      given.map((text) => RunningListErrors.seqInvalid({ given: text })),
    );
  });
});

describe("runningListRemovalLine and runningListRemovalOf", () => {
  it("reads back the line the verb writes as the same row", () => {
    const removal = voiceRemoval();
    const line = runningListRemovalLine({ removal });
    expect(unwrap(runningListRemovalOf({ line, lineNumber: 1, path: PATH }))).toEqual(removal);
  });

  it("writes each remover's fields and reads each back", () => {
    const removers = [{ kind: "console" }, { kind: "session", session: "s-1" }, { kind: "terminal" }] as const;
    const back = removers.map((removedBy) => {
      const line = runningListRemovalLine({ removal: { ...voiceRemoval(), removedBy } });
      return unwrap(runningListRemovalOf({ line, lineNumber: 1, path: PATH })).removedBy;
    });
    expect(back).toEqual(removers);
  });

  it("refuses a line that is not JSON, naming its line", () => {
    expect(unwrapErr(runningListRemovalOf({ line: "{torn", lineNumber: 3, path: PATH }))).toEqual(
      RunningListErrors.removalsUnreadable({ path: PATH, why: "line 3 is not JSON" }),
    );
  });

  it("refuses a row JSON reads but the verb never wrote, re-spaced", () => {
    const line = JSON.stringify(JSON.parse(runningListRemovalLine({ removal: voiceRemoval() })), null, 1).replaceAll(
      "\n",
      "",
    );
    expect(unwrapErr(runningListRemovalOf({ line, lineNumber: 1, path: PATH })).message).toContain(
      "is not the line talk list-remove writes",
    );
  });

  it("refuses a row naming the owner's own item", () => {
    const owner = itemAt({ document: mixedList(), seq: 1 });
    const line = runningListRemovalLine({ removal: { ...voiceRemoval(), item: owner } });
    expect(unwrapErr(runningListRemovalOf({ line, lineNumber: 2, path: PATH })).message).toContain(
      "line 2: item 1 is the owner's own",
    );
  });

  it("refuses a field it does not know, and a time that is not canonical", () => {
    const extra = `{"why":"x",${runningListRemovalLine({ removal: voiceRemoval() }).slice("{".length)}`;
    const offset = runningListRemovalLine({ removal: voiceRemoval() }).replace(REMOVED_AT, "2026-10-12T10:00:00Z");
    expect(unwrapErr(runningListRemovalOf({ line: extra, lineNumber: 1, path: PATH })).code).toBe(
      "REMOVALS_UNREADABLE",
    );
    expect(unwrapErr(runningListRemovalOf({ line: offset, lineNumber: 1, path: PATH })).message).toContain(
      "removedAtIso is not a canonical ISO instant",
    );
  });
});

describe("runningListRemovalProblem", () => {
  it("passes a row a read takes, and names a blank session", () => {
    expect(runningListRemovalProblem({ removal: voiceRemoval() })).toBeUndefined();
    expect(
      runningListRemovalProblem({ removal: { ...voiceRemoval(), removedBy: { kind: "session", session: " " } } }),
    ).toBe("session is blank");
  });
});

describe("withoutRemovedItems", () => {
  it("drops exactly the item a row names and keeps the next number", () => {
    const document = mixedList();
    const after = withoutRemovedItems({ document, removals: [voiceRemoval()] });
    expect(after.items.map((item) => item.seq)).toEqual([3, 1]);
    expect(after.nextSeq).toBe(4);
  });

  it("drops the newest item too, leaving the next number where it was", () => {
    const document = mixedList();
    const fleet: RunningListRemoval = { ...voiceRemoval(), item: itemAt({ document, seq: 3 }) };
    const after = withoutRemovedItems({ document, removals: [fleet] });
    expect(after.items.map((item) => item.seq)).toEqual([2, 1]);
    expect(after.nextSeq).toBe(4);
  });

  it("passes over a row whose number matches but whose item does not, as a recreated list's", () => {
    const document = mixedList();
    const stale: RunningListRemoval = {
      ...voiceRemoval(),
      item: { ...itemAt({ document, seq: 2 }), text: "an older list's words" },
    };
    expect(withoutRemovedItems({ document, removals: [stale] }).items.map((item) => item.seq)).toEqual([3, 2, 1]);
  });

  it("numbers a list recreated empty past every number a row names, never giving a removed one again", () => {
    const fleet: RunningListRemoval = { ...voiceRemoval(), item: itemAt({ document: mixedList(), seq: 3 }) };
    const after = withoutRemovedItems({ document: EMPTY_RUNNING_LIST, removals: [fleet, voiceRemoval()] });
    expect(after).toEqual({ items: [], nextSeq: 4, version: 1 });
    expect(
      withRunningListItem({ atIso: AT, document: after, draft: { id: "n", origin: "voice", text: "t" } }).item.seq,
    ).toBe(4);
  });

  it("removes nothing more for a row given twice, and answers an empty journal with the list unchanged", () => {
    const document = mixedList();
    expect(withoutRemovedItems({ document, removals: [voiceRemoval(), voiceRemoval()] }).items).toHaveLength(2);
    expect(withoutRemovedItems({ document, removals: [] })).toBe(document);
  });

  it("would let an add after a removal reuse the removed id under a new number, which is why the store asks first", () => {
    const after = withoutRemovedItems({ document: mixedList(), removals: [voiceRemoval()] });
    const again = withRunningListItem({
      atIso: AT,
      document: after,
      draft: { id: "v", origin: "voice", text: "*on it*" },
    });
    expect([again.appended, again.item.seq, again.document.nextSeq]).toEqual([true, 4, 5]);
  });
});

describe("removalOfRequest", () => {
  it("finds the newest row whose item carried the request id", () => {
    const first = voiceRemoval();
    const second = { ...voiceRemoval(), removedAtIso: "2026-10-12T11:00:00.000Z" };
    expect(removalOfRequest({ id: "v", removals: [first, second] })).toEqual(second);
  });

  it("finds none for an id no row names, and none in an empty journal", () => {
    expect([
      removalOfRequest({ id: "f", removals: [voiceRemoval()] }),
      removalOfRequest({ id: "v", removals: [] }),
    ]).toEqual([undefined, undefined]);
  });
});

describe("runningListRemoverOf", () => {
  it("names the console for the console's child marker, whatever session the environment names", () => {
    expect(runningListRemoverOf({ env: { [CLAUDE_CODE_SESSION_ID_ENV]: "s-1", [CONSOLE_CHILD_ENV]: "1" } })).toEqual({
      kind: "console",
    });
  });

  it("reads a marker other than 1 as no console, so the session or a terminal is named", () => {
    expect([
      runningListRemoverOf({ env: { [CLAUDE_CODE_SESSION_ID_ENV]: "s-1", [CONSOLE_CHILD_ENV]: "" } }),
      runningListRemoverOf({ env: { [CONSOLE_CHILD_ENV]: "true" } }),
    ]).toEqual([{ kind: "session", session: "s-1" }, { kind: "terminal" }]);
  });

  it("names the visible session, else a terminal, including when two hosts' ids are both set", () => {
    expect(runningListRemoverOf({ env: { [CLAUDE_CODE_SESSION_ID_ENV]: "s-1" } })).toEqual({
      kind: "session",
      session: "s-1",
    });
    expect(runningListRemoverOf({ env: {} })).toEqual({ kind: "terminal" });
    expect(
      runningListRemoverOf({ env: { [CLAUDE_CODE_SESSION_ID_ENV]: "s-1", [CODEX_THREAD_ID_ENV]: "t-1" } }),
    ).toEqual({ kind: "terminal" });
  });
});
