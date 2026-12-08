import { describe, expect, it } from "vitest";

import {
  runStoreRow,
  runStoreRows,
  runStoreSearch,
  runStoreTables,
  searchLines,
} from "../../../../../cli/commands/store/browseRun.js";
import {
  STORE_ROW_USAGE,
  STORE_ROWS_FLAG_SPEC,
  STORE_ROWS_USAGE,
  STORE_SEARCH_FLAG_SPEC,
  STORE_SEARCH_USAGE,
  STORE_TABLES_USAGE,
} from "../../../../../cli/commands/store/browseUsage.js";
import { EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { rowMeta, rowsMeta, searchMeta, tablesMeta } from "../../../../../cli/manifests/storeBrowseMeta.js";

/** The argv a spoken `store <verb>` arrives as. */
const argvOf = ({ verb, rest }: { verb: string; rest: readonly string[] }): readonly string[] => [
  "node",
  "slopweaver",
  "store",
  verb,
  ...rest,
];

describe("the store browsing verbs, before any store is opened", () => {
  it("answer --help with success on all four verbs", async () => {
    const exits = await Promise.all([
      runStoreTables(argvOf({ rest: ["--help"], verb: "tables" })),
      runStoreRows(argvOf({ rest: ["-h"], verb: "rows" })),
      runStoreRow(argvOf({ rest: ["--help"], verb: "row" })),
      runStoreSearch(argvOf({ rest: ["--help"], verb: "search" })),
    ]);
    expect(exits).toEqual([EXIT_OK, EXIT_OK, EXIT_OK, EXIT_OK]);
  });

  it("refuse a search naming no query, or an unknown scope, as usage, plain and as JSON", async () => {
    const exits = await Promise.all([
      runStoreSearch(argvOf({ rest: [], verb: "search" })),
      runStoreSearch(argvOf({ rest: ["--query-hex", "61636d65", "--scope", "some", "--json"], verb: "search" })),
    ]);
    expect(exits).toEqual([EXIT_USAGE, EXIT_USAGE]);
  });

  it("refuse a rows read naming no table, and a row read naming no locator, as usage, plain and as JSON", async () => {
    const exits = await Promise.all([
      runStoreRows(argvOf({ rest: [], verb: "rows" })),
      runStoreRows(argvOf({ rest: ["--json"], verb: "rows" })),
      runStoreRow(argvOf({ rest: [], verb: "row" })),
      runStoreRow(argvOf({ rest: ["--locator-hex", "7B7D", "--json"], verb: "row" })),
    ]);
    expect(exits).toEqual([EXIT_USAGE, EXIT_USAGE, EXIT_USAGE, EXIT_USAGE]);
  });
});

describe("the browsing manifest entries", () => {
  it("print the usage the verbs themselves print", () => {
    expect([tablesMeta.usage, rowsMeta.usage, rowMeta.usage, searchMeta.usage]).toEqual([
      STORE_TABLES_USAGE,
      STORE_ROWS_USAGE,
      STORE_ROW_USAGE,
      STORE_SEARCH_USAGE,
    ]);
  });

  it("advertise every flag the rows usage names", () => {
    const named = [...STORE_ROWS_USAGE.matchAll(/--([a-z-]+)/g)].map((match) => match[1]!);
    expect(new Set(named)).toEqual(new Set([...STORE_ROWS_FLAG_SPEC.string, ...STORE_ROWS_FLAG_SPEC.boolean]));
  });

  it("advertise every flag the search usage names", () => {
    const named = [...STORE_SEARCH_USAGE.matchAll(/--([a-z-]+)/g)].map((match) => match[1]!);
    expect(new Set(named)).toEqual(new Set([...STORE_SEARCH_FLAG_SPEC.string, ...STORE_SEARCH_FLAG_SPEC.boolean]));
  });
});

describe("searchLines", () => {
  it("prints table names, methods and counts, and what was not searched, never a snippet", () => {
    const lines = searchLines({
      document: {
        groups: [
          {
            hits: [
              {
                locator: "7b7d",
                rank: 0.5,
                snippet: { after: " lifted", before: "acme ", column: "body", match: "freeze" },
              },
            ],
            method: "ranked",
            more: true,
            table: "acme_memo",
            token: "61636d655f6d656d6f",
          },
        ],
        observedAtIso: "2026-12-08T09:00:00.000Z",
        scope: "all",
        searched: { plain: 3, ranked: 1 },
        unsearched: [{ method: "plain", table: "acme_big", token: "61636d655f626967", why: "timed-out" }],
      },
    });
    expect(lines).toEqual([
      "1 hit(s) in 1 table(s); searched 1 ranked and 3 plain table(s)",
      "  acme_memo  ranked  1 hit(s), more matched",
      "  not searched: acme_big (timed-out)",
      "Pass --json for the hits' locators and snippets; this summary prints no value.",
    ]);
  });
});
