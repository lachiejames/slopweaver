/*
 * How the Store page's search panel arranges a search document: ranked groups first, plain groups behind one count,
 * and every table in scope that was not searched named. Synthetic `acme` names only.
 */
import { describe, expect, it } from "vitest";

import { utf8Hex } from "../../lib/slots";
import type { StoreSearchDocument, StoreSearchGroup } from "../../lib/storeSearchDocument";
import { searchAnswersBox, storeSearchView } from "../../lib/storeSearchResults";

/** A group of `count` hits from one table. */
const group = ({
  table,
  method,
  count,
}: {
  table: string;
  method: "ranked" | "plain";
  count: number;
}): StoreSearchGroup => ({
  hits: Array.from({ length: count }, (_, index) => ({
    locator: utf8Hex({ text: `${table}-${String(index)}` }),
    rank: method === "ranked" ? 0.5 : null,
    snippet: null,
  })),
  method,
  more: false,
  table,
  token: utf8Hex({ text: table }),
});

/** A search document with the given groups and unsearched tables. */
const doc = (over: Partial<StoreSearchDocument>): StoreSearchDocument => ({
  groups: [],
  observedAtIso: "2026-12-08T09:00:00.000Z",
  scope: "all",
  searched: { plain: 3, ranked: 2 },
  unsearched: [],
  ...over,
});

describe("searchAnswersBox", () => {
  it("answers the box only while it holds exactly the submitted words and scope", () => {
    const asked = { query: "deploy freeze", scope: "all" } as const;
    expect([
      searchAnswersBox({ asked, query: "deploy freeze", scope: "all" }),
      searchAnswersBox({ asked, query: "deploy freez", scope: "all" }),
      searchAnswersBox({ asked, query: "", scope: "all" }),
      searchAnswersBox({ asked, query: "deploy freeze ", scope: "all" }),
      searchAnswersBox({ asked, query: "deploy freeze", scope: "indexed" }),
    ]).toEqual([true, false, false, false, false]);
  });
});

describe("storeSearchView", () => {
  it("splits ranked from plain groups, counts the plain ones and sums every hit", () => {
    const view = storeSearchView({
      document: doc({
        groups: [
          group({ count: 2, method: "ranked", table: "acme_memo" }),
          group({ count: 1, method: "plain", table: "acme_note" }),
          group({ count: 1, method: "plain", table: "acme_log" }),
        ],
      }),
    });
    expect(view.ranked.map((one) => one.table)).toEqual(["acme_memo"]);
    expect(view.plain.map((one) => one.table)).toEqual(["acme_note", "acme_log"]);
    expect([view.plainWords, view.summary]).toEqual(["2 hits in 2 tables", "4 hits in 3 tables · searched 5 tables"]);
  });

  it("says one hit in one table in the singular, and gives no plain line when no plain table matched", () => {
    const view = storeSearchView({
      document: doc({ groups: [group({ count: 1, method: "ranked", table: "acme_memo" })] }),
    });
    expect([view.plainWords, view.summary]).toEqual([null, "1 hit in 1 table · searched 5 tables"]);
  });

  it("says no hits plainly, and names each table not searched with why", () => {
    const view = storeSearchView({
      document: doc({
        unsearched: [
          { method: "ranked", table: "acme_memo", token: utf8Hex({ text: "acme_memo" }), why: "timed-out" },
          { method: "plain", table: "acme_big", token: utf8Hex({ text: "acme_big" }), why: "not-reached" },
          { method: "plain", table: "acme_blob", token: utf8Hex({ text: "acme_blob" }), why: "no-text-columns" },
        ],
      }),
    });
    expect(view.summary).toBe("No hits · searched 5 tables");
    expect(view.unsearched).toEqual([
      "acme_memo: timed out",
      "acme_big: not reached before the time limit",
      "acme_blob: no text column to match",
    ]);
  });
});
