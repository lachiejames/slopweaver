import { describe, expect, it } from "vitest";

import { unwrap } from "../../../../lib/result.js";
import { type CatalogTable, catalogFromRows } from "../../../../store/browse/catalog.js";
import {
  PLAIN_HIT_CAP,
  plainSearchPlan,
  RANKED_HIT_CAP,
  rankedSearchPlan,
  storeSearchSchedule,
} from "../../../../store/browse/searchSql.js";

/** One synthetic catalog row; every field a test does not name is a nullable text column with an estimate of 1. */
const column = (over: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> => ({
  formatted_type: "text",
  generated: false,
  identity: false,
  live_tuples: 1,
  nullable: true,
  pk_position: null,
  reltuples: 1,
  type_category: "S",
  type_name: "text",
  ...over,
});

/** A vector column, as the catalog prints a generated `tsvector`. */
const VECTOR = { formatted_type: "tsvector", generated: true, type_category: "U", type_name: "tsvector" };

/** A binary column. */
const BINARY = { formatted_type: "bytea", type_category: "U", type_name: "bytea" };

/**
 * A synthetic acme catalog: `acme_memo` keyed and ranked, `acme_feed` keyless with two vectors, plain `acme_big`
 * (estimate 1000), `acme_small` (estimate 5), never-analysed `acme_fresh`, and `acme_blob`, binary only.
 */
function catalog(): readonly CatalogTable[] {
  return unwrap(
    catalogFromRows({
      rows: [
        column({
          column_name: "id",
          formatted_type: "bigint",
          nullable: false,
          ordinal: 1,
          pk_position: 1,
          table_name: "acme_memo",
          type_category: "N",
          type_name: "int8",
        }),
        column({ column_name: 'say "hi"', ordinal: 2, table_name: "acme_memo" }),
        column({ ...VECTOR, column_name: "searchable", ordinal: 3, table_name: "acme_memo" }),
        column({ ...BINARY, column_name: "blob", ordinal: 4, table_name: "acme_memo" }),
        column({ column_name: "line", ordinal: 1, table_name: "acme_feed" }),
        column({ ...VECTOR, column_name: "v_one", ordinal: 2, table_name: "acme_feed" }),
        column({ ...VECTOR, column_name: "v_two", ordinal: 3, table_name: "acme_feed" }),
        column({ column_name: "note", live_tuples: 1000, ordinal: 1, reltuples: 1000, table_name: "acme_big" }),
        column({ column_name: "note", live_tuples: 5, ordinal: 1, reltuples: 5, table_name: "acme_small" }),
        column({ column_name: "note", live_tuples: null, ordinal: 1, reltuples: -1, table_name: "acme_fresh" }),
        column({ ...BINARY, column_name: "blob", ordinal: 1, table_name: "acme_blob" }),
      ],
    }),
  );
}

const table = ({ name }: { name: string }): CatalogTable => catalog().find((one) => one.definition.name === name)!;

describe("rankedSearchPlan", () => {
  it("matches the vector with websearch_to_tsquery, ranks it, binds the query and a limit one past the cap, and selects no vector or binary value", () => {
    const plan = rankedSearchPlan({ query: "deploy freeze", table: table({ name: "acme_memo" }) });
    const tsquery = "websearch_to_tsquery('english', $1)";
    expect(plan.text).toBe(
      "select tableoid::text as k_tableoid, ctid::text as k_ctid, xmin::text as k_xmin, " +
        `greatest(ts_rank("searchable", ${tsquery}))::float8 as k_rank, ` +
        'left("id"::text, 4096) as v0, length("id"::text) as n0, ' +
        'left("say ""hi"""::text, 4096) as v1, length("say ""hi"""::text) as n1 ' +
        `from public."acme_memo" where "searchable" @@ ${tsquery} order by k_rank desc, "id" asc limit $2::int8`,
    );
    expect(plan.params).toEqual(["deploy freeze", String(RANKED_HIT_CAP + 1)]);
    expect(plan.columns.map((one) => one.name)).toEqual(["id", 'say "hi"']);
  });

  it("matches any of a keyless table's vectors, ranks by the best, and breaks ties by position", () => {
    const plan = rankedSearchPlan({ query: "acme", table: table({ name: "acme_feed" }) });
    const tsquery = "websearch_to_tsquery('english', $1)";
    expect(plan.text).toContain(
      `greatest(ts_rank("v_one", ${tsquery}), ts_rank("v_two", ${tsquery}))::float8 as k_rank`,
    );
    expect(plan.text).toContain(
      `where "v_one" @@ ${tsquery} or "v_two" @@ ${tsquery} order by k_rank desc, tableoid asc, ctid asc limit $2::int8`,
    );
  });

  it("never spells the query into the statement", () => {
    const hostile = "'); drop table acme_memo; --";
    const plan = rankedSearchPlan({ query: hostile, table: table({ name: "acme_memo" }) });
    expect(plan.text.includes("drop table")).toBe(false);
    expect(plan.params[0]).toBe(hostile);
  });
});

describe("plainSearchPlan", () => {
  it("matches the whole query as a substring of each text column, its LIKE characters escaped, one past the cap", () => {
    const plan = plainSearchPlan({ query: "50%_off\\", table: table({ name: "acme_small" }) });
    expect(plan.text).toBe(
      "select tableoid::text as k_tableoid, ctid::text as k_ctid, xmin::text as k_xmin, " +
        'left("note"::text, 4096) as v0, length("note"::text) as n0 ' +
        'from public."acme_small" where "note"::text ilike $1 order by tableoid asc, ctid asc limit $2::int8',
    );
    expect(plan.params).toEqual(["%50\\%\\_off\\\\%", String(PLAIN_HIT_CAP + 1)]);
  });
});

describe("storeSearchSchedule", () => {
  it("reads ranked tables in catalog order, then plain ones smallest first, never-analysed last, and names the binary-only table", () => {
    const schedule = storeSearchSchedule({ catalog: catalog(), request: { query: "acme", scope: "all" } });
    expect(schedule.plans.map((plan) => [plan.table.definition.name, plan.method, plan.cap])).toEqual([
      ["acme_feed", "ranked", RANKED_HIT_CAP],
      ["acme_memo", "ranked", RANKED_HIT_CAP],
      ["acme_small", "plain", PLAIN_HIT_CAP],
      ["acme_big", "plain", PLAIN_HIT_CAP],
      ["acme_fresh", "plain", PLAIN_HIT_CAP],
    ]);
    expect(schedule.unsearchable.map((one) => one.definition.name)).toEqual(["acme_blob"]);
  });

  it("reads only the ranked tables for scope indexed, and names nothing it was not asked to search", () => {
    const schedule = storeSearchSchedule({ catalog: catalog(), request: { query: "acme", scope: "indexed" } });
    expect(schedule.plans.map((plan) => plan.table.definition.name)).toEqual(["acme_feed", "acme_memo"]);
    expect(schedule.unsearchable).toEqual([]);
  });

  it("schedules nothing over an empty catalog", () => {
    expect(storeSearchSchedule({ catalog: [], request: { query: "acme", scope: "all" } })).toEqual({
      plans: [],
      unsearchable: [],
    });
  });
});
