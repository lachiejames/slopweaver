/*
 * Removing from the running list, as the console's route does it: the DELETE body read into one number, which item a
 * removal may take (the route's own refusal of the owner's items, before any child runs), the argv the verb runs with,
 * and the verb's receipt and the route's answer decoded strictly.
 */
import { describe, expect, it } from "vitest";

import type { RunningListItem } from "../../lib/runningList";
import {
  runningListRemovable,
  runningListRemovalReceiptOf,
  runningListRemoveArgv,
  runningListRemoveOf,
  runningListRemoveResultOf,
} from "../../lib/runningListRemove";

/** One decoded item, any field overridden. */
function item(over: Partial<RunningListItem> = {}): RunningListItem {
  return { atIso: "2026-10-12T09:00:00.000Z", id: "req-1", origin: "voice", seq: 3, text: "*on it*", ...over };
}

/** The list the route read fresh: the owner's #1, the voice's #2, the fleet's #3. */
const SNAPSHOT = {
  items: [
    item({ from: "the-chair", id: "f", origin: "fleet", seq: 3 }),
    item({ id: "v", seq: 2 }),
    item({ id: "o", origin: "owner", seq: 1 }),
  ],
};

/** What `talk list-remove --json` prints from the console's child, any part overridden. */
function receipt(over: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    journalPath: "/h/talk/running-list-removals.jsonl",
    removal: { item: item(), removedAtIso: "2026-10-12T10:00:00.000Z", removedBy: { kind: "console" }, ...over },
  };
}

describe("runningListRemoveOf", () => {
  it("reads one number", () => {
    expect(runningListRemoveOf({ body: { seq: 4 } })).toEqual({ kind: "remove", seq: 4 });
  });

  it("refuses a body that is not exactly one item's number", () => {
    const refused = { kind: "refused", why: "the body must be { seq } naming one item's number" };
    expect([
      runningListRemoveOf({ body: { seq: 0 } }),
      runningListRemoveOf({ body: { seq: "4" } }),
      runningListRemoveOf({ body: { seq: 1.5 } }),
      runningListRemoveOf({ body: { seq: 4, origin: "voice" } }),
      runningListRemoveOf({ body: [4] }),
    ]).toEqual([refused, refused, refused, refused, refused]);
  });
});

describe("runningListRemovable", () => {
  it("lets a removal take the voice's item and the fleet's", () => {
    expect([
      runningListRemovable({ seq: 2, snapshot: SNAPSHOT }),
      runningListRemovable({ seq: 3, snapshot: SNAPSHOT }),
    ]).toEqual(["allowed", "allowed"]);
  });

  it("protects the owner's own item, and names a number the list does not hold, an empty list included", () => {
    expect([
      runningListRemovable({ seq: 1, snapshot: SNAPSHOT }),
      runningListRemovable({ seq: 9, snapshot: SNAPSHOT }),
      runningListRemovable({ seq: 1, snapshot: { items: [] } }),
    ]).toEqual(["protected", "absent", "absent"]);
  });
});

describe("runningListRemoveArgv", () => {
  it("runs the verb by number for JSON, naming no remover", () => {
    expect(runningListRemoveArgv({ seq: 12 })).toEqual(["talk", "list-remove", "--seq", "12", "--json"]);
  });
});

describe("runningListRemovalReceiptOf", () => {
  it("reads the item the verb removed", () => {
    expect(runningListRemovalReceiptOf({ value: receipt() })).toEqual(item());
  });

  it("refuses a receipt naming the owner's item, another remover, or a field it never prints", () => {
    expect([
      runningListRemovalReceiptOf({ value: receipt({ item: item({ origin: "owner" }) }) }),
      runningListRemovalReceiptOf({ value: receipt({ removedBy: { kind: "terminal" } }) }),
      runningListRemovalReceiptOf({ value: receipt({ removedBy: { kind: "console", session: "s-1" } }) }),
      runningListRemovalReceiptOf({ value: receipt({ why: "x" }) }),
      runningListRemovalReceiptOf({ value: { ...receipt(), extra: true } }),
      runningListRemovalReceiptOf({ value: receipt({ removedAtIso: "later" }) }),
    ]).toEqual([undefined, undefined, undefined, undefined, undefined, undefined]);
  });
});

describe("runningListRemoveResultOf", () => {
  it("reads each of the route's three answers", () => {
    expect([
      runningListRemoveResultOf({ value: { item: item(), outcome: "removed" } }),
      runningListRemoveResultOf({ value: { outcome: "refused", why: "#1 is your own item" } }),
      runningListRemoveResultOf({ value: { outcome: "unknown", why: "timed out" } }),
    ]).toEqual([
      { item: item(), outcome: "removed" },
      { outcome: "refused", why: "#1 is your own item" },
      { outcome: "unknown", why: "timed out" },
    ]);
  });

  it("refuses an answer the route never sends", () => {
    expect([
      runningListRemoveResultOf({ value: { outcome: "removed" } }),
      runningListRemoveResultOf({ value: { item: item(), outcome: "removed", why: "x" } }),
      runningListRemoveResultOf({ value: { outcome: "gone", why: "x" } }),
      runningListRemoveResultOf({ value: "removed" }),
    ]).toEqual([undefined, undefined, undefined, undefined]);
  });
});
