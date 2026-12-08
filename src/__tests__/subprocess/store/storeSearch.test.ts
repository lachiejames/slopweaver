/**
 * `store search` over a REAL, freshly migrated store (`../proofDatabase.ts`): what only Postgres can prove. A ranked
 * table's hits come back by `ts_rank` with a masked snippet and a locator `store row` reopens; a plain table matches
 * by substring; scope `indexed` leaves plain tables alone; and — the client risk the plan named, postgres.js 3.4.9's
 * savepoint handling — one table whose statement times out is reported `timed-out` while every later table still
 * searches inside the same read-only transaction.
 *
 * The CLI cases spawn the shipped `bin/slopweaver` with no inherited environment but the store URL. The timeout case
 * calls `readStoreSearch` in-process, because a per-table timeout short enough to fire on demand is a seam no flag
 * exposes; it points `SLOPWEAVER_STORE_URL` at this case's database for its duration, which outranks any secret, so
 * it can never reach another store.
 *
 * REQUIRED in CI (the subprocess job names `STORE_PROOF_ADMIN_URL`), opt-in locally; the command is in
 * `../proofDatabase.ts`. Synthetic `acme` rows only.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import postgres from "postgres";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "../../../lib/result.js";
import { tokenOfName } from "../../../store/browse/catalog.js";
import { readStoreSearch } from "../../../store/browse/searchRead.js";
import type { StoreSearchDocument } from "../../../store/browse/types.js";
import { STORE_URL_ENV } from "../../../store/config.js";
import { accountSandboxChildEnv } from "../../accountHomeSandboxChild.js";
import { openProofTemplate, type ProofDatabase, type ProofTemplate, proofAdminUrl } from "../proofDatabase.js";

const ADMIN_URL = proofAdminUrl();

/** The shipped entrypoint, run exactly as an operator runs it. */
const BIN = fileURLToPath(new URL("../../../../bin/slopweaver", import.meta.url));

/** How many matching memories the timeout case seeds: enough that ranking them cannot finish inside a millisecond. */
const MANY_MEMORIES = 20_000;

describe.skipIf(ADMIN_URL === undefined)("store search over a real store", () => {
  // Built in the hooks, never at collection: `skipIf` still runs this body.
  let template: ProofTemplate;
  let database: ProofDatabase;
  let root: string;
  let home: string;

  beforeAll(async () => {
    template = await openProofTemplate({ adminUrl: ADMIN_URL!, prefix: "store_search_proof" });
  }, 120_000);

  afterAll(async () => {
    await template.drop();
  });

  beforeEach(async () => {
    database = await template.open();
    root = mkdtempSync(join(tmpdir(), "sw-search-proof-"));
    home = join(root, ".slopweaver");
    mkdirSync(home, { recursive: true });
  }, 60_000);

  afterEach(async () => {
    rmSync(root, { force: true, recursive: true });
    await database.drop();
  });

  /** Run statements against this case's store as the admin, then close. */
  async function seed({ statements }: { statements: readonly string[] }): Promise<void> {
    const sql = postgres(database.storeUrl, { max: 1, onnotice: () => {} });
    try {
      for (const statement of statements) {
        await sql.unsafe(statement);
      }
    } finally {
      await sql.end();
    }
  }

  /** One memory recording's insert, a preference so the kind-facets check needs no tier or surface. */
  const memory = ({ id, claim }: { id: string; claim: string }): string =>
    `insert into memories (id, kind, domain, claim, evidence, verdict, run, recorded_at)
     values ('${id}', 'preference', 'acme-deploys', '${claim}', 'synthetic', 'confirmed', 'acme-run', now())`;

  /** Run the shipped binary against this case's store, with no other inherited environment. */
  function run({ args }: { args: readonly string[] }): { status: number | null; stdout: string; stderr: string } {
    const result = spawnSync(BIN, args, {
      cwd: root,
      encoding: "utf8",
      env: {
        ...accountSandboxChildEnv(),
        HOME: root,
        PATH: process.env["PATH"]!,
        [STORE_URL_ENV]: database.storeUrl,
      },
      timeout: 60_000,
    });
    return { status: result.status, stderr: result.stderr, stdout: result.stdout };
  }

  /** `store search --json` for a query, parsed. */
  function search({ query, scope }: { query: string; scope: "all" | "indexed" }): StoreSearchDocument {
    const ran = run({
      args: [
        "store",
        "search",
        "--query-hex",
        tokenOfName({ name: query }),
        "--scope",
        scope,
        "--json",
        "--home",
        home,
      ],
    });
    expect(ran.status).toBe(0);
    return JSON.parse(ran.stdout) as StoreSearchDocument;
  }

  it("ranks a tsvector table's hits, matches a plain table by substring, and a hit's locator reopens its row", async () => {
    await seed({
      statements: [
        memory({ claim: "acme holds a deploy freeze on the last Friday of each month", id: "m-one" }),
        memory({ claim: "a deploy freeze needs the ABC-1 sign-off before any freeze exception", id: "m-two" }),
        memory({ claim: "the staging pool was resized", id: "m-three" }),
        "create table acme_note (id bigint primary key, body text)",
        "insert into acme_note values (1, 'the Deploy Freeze lifted after the pool fix'), (2, 'nothing here')",
      ],
    });

    const found = search({ query: "deploy freeze", scope: "all" });

    const memories = found.groups.find((group) => group.table === "memories")!;
    expect([memories.method, memories.more, memories.hits.length]).toEqual(["ranked", false, 2]);
    expect(memories.hits.map((hit) => hit.snippet!.column)).toEqual(["claim", "claim"]);
    expect(memories.hits.map((hit) => hit.snippet!.match)).toEqual(["deploy freeze", "deploy freeze"]);
    expect(memories.hits[0]!.rank).toBeGreaterThan(0);
    const note = found.groups.find((group) => group.table === "acme_note")!;
    expect([note.method, note.token, note.hits.map((hit) => hit.rank)]).toEqual([
      "plain",
      tokenOfName({ name: "acme_note" }),
      [null],
    ]);
    expect(note.hits[0]!.snippet).toEqual({
      after: " lifted after the pool fix",
      before: "the ",
      column: "body",
      match: "Deploy Freeze",
    });
    expect(found.searched.ranked).toBeGreaterThan(0);
    expect(found.unsearched).toEqual([]);

    const reopened = run({ args: ["store", "row", "--locator-hex", note.hits[0]!.locator, "--json", "--home", home] });
    expect(reopened.status).toBe(0);
    const row = JSON.parse(reopened.stdout) as { table: string; cells: Record<string, { text?: string }> };
    expect([row.table, row.cells["body"]!.text]).toEqual(["acme_note", "the Deploy Freeze lifted after the pool fix"]);
  }, 120_000);

  it("leaves every plain table alone for scope indexed, and never prints the query back", async () => {
    await seed({
      statements: [
        memory({ claim: "acme holds a deploy freeze", id: "m-one" }),
        "create table acme_note (id bigint primary key, body text)",
        "insert into acme_note values (1, 'deploy freeze')",
      ],
    });

    const found = search({ query: "zebra crossing", scope: "indexed" });
    const indexed = search({ query: "deploy freeze", scope: "indexed" });

    expect(indexed.groups.map((group) => [group.table, group.method])).toEqual([["memories", "ranked"]]);
    expect(indexed.searched.plain).toBe(0);
    // A query no row holds finds nothing, and the document it prints carries no trace of it.
    expect([found.groups, found.unsearched, JSON.stringify(found).includes("zebra")]).toEqual([[], [], false]);
    expect(Object.keys(found).toSorted()).toEqual(["groups", "observedAtIso", "scope", "searched", "unsearched"]);
  }, 120_000);

  it("reports a table whose statement timed out and keeps searching every later table in the same transaction", async () => {
    await seed({
      statements: [
        `insert into memories (id, kind, domain, claim, evidence, verdict, run, recorded_at)
         select 'm-' || n, 'preference', 'acme-deploys', 'acme deploy freeze number ' || n, 'synthetic', 'confirmed',
                'acme-run', now()
           from generate_series(1, ${String(MANY_MEMORIES)}) as n`,
        "analyze memories",
        "create table acme_note (id bigint primary key, body text)",
        "insert into acme_note values (1, 'the deploy freeze lifted')",
      ],
    });
    const was = process.env[STORE_URL_ENV];
    process.env[STORE_URL_ENV] = database.storeUrl;
    let found: StoreSearchDocument;
    try {
      found = unwrap(
        await readStoreSearch({
          home,
          request: { query: "deploy freeze", scope: "all" },
          statementMs: { plain: 2000, ranked: 1 },
        }),
      );
    } finally {
      if (was === undefined) {
        delete process.env[STORE_URL_ENV];
      } else {
        process.env[STORE_URL_ENV] = was;
      }
    }

    expect(found.unsearched).toContainEqual({
      method: "ranked",
      table: "memories",
      token: tokenOfName({ name: "memories" }),
      why: "timed-out",
    });
    expect(found.groups.map((group) => group.table)).toEqual(["acme_note"]);
    expect(found.searched.plain).toBeGreaterThan(0);
  }, 120_000);
});
