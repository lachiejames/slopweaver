/**
 * The browser break-glass grants against a REAL store: the facts an in-memory port cannot prove — the row-shape
 * CHECK, the one-time import committing its marker and rows together under two racing first readers, `seq` keeping
 * the journal's line order, an undecodable line stored without its text, and concurrent records taking distinct
 * sequences.
 *
 * OPT-IN, and never in CI: it needs a real, migrated store, and there is none in any lane. Point it at a THROWAWAY
 * database — never `postgres`, which is the live fleet's, and the file refuses it. This file deletes every row of
 * `browser_break_glass_grant`, and that register's import marker, before and after every case:
 *
 *   createdb -h 127.0.0.1 -p 55322 -U postgres break_glass_proof
 *   SLOPWEAVER_STORE_URL=postgresql://postgres:postgres@127.0.0.1:55322/break_glass_proof slopweaver store push
 *   BREAK_GLASS_STORE_PROOF_URL=postgresql://postgres:postgres@127.0.0.1:55322/break_glass_proof \
 *     yarn vitest run --config config/vitest/integration.ts src/__tests__/integration/browserBreakGlassStore.test.ts
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { asc, eq } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { buildBrowserBreakGlassGrant } from "../../browser/breakGlass.js";
import { storeBrowserBreakGlassPort } from "../../browser/breakGlassPort.js";
import { productionBrowserBreakGlassSeams } from "../../browser/breakGlassStoreRows.js";
import { unwrap } from "../../lib/result.js";
import { stateHomePaths } from "../../stateHome.js";
import { openStore, STORE_URL_ENV, type StoreClient } from "../../store/client.js";
import { browserBreakGlassGrantTable } from "../../store/schema/browserBreakGlass.js";
import { homeFileImportTable } from "../../store/schema/homeFileImport.js";
import { refuseLiveStore } from "../proofStoreUrl.js";

const PROOF_URL = process.env["BREAK_GLASS_STORE_PROOF_URL"];
const SESSION = "session-a";
const PRIVATE_TEXT = "a private reason nobody may copy";

/** One grant for {@link SESSION}. */
const grantFor = ({ reason }: { reason: string }) =>
  buildBrowserBreakGlassGrant({ issuedAtIso: "2026-12-09T01:00:00.000Z", reason, sessionId: SESSION });

describe.skipIf(PROOF_URL === undefined)("the browser break-glass grants in a real store", () => {
  let client: StoreClient;
  let home = "";

  const port = storeBrowserBreakGlassPort({ seams: productionBrowserBreakGlassSeams() });

  const clearTheRegister = async (): Promise<void> => {
    await client.db.delete(browserBreakGlassGrantTable);
    await client.db.delete(homeFileImportTable).where(eq(homeFileImportTable.register, "browser-break-glass"));
  };

  const storedRows = async () =>
    client.db
      .select({
        importLine: browserBreakGlassGrantTable.importLine,
        reason: browserBreakGlassGrantTable.reason,
        sessionId: browserBreakGlassGrantTable.sessionId,
      })
      .from(browserBreakGlassGrantTable)
      .orderBy(asc(browserBreakGlassGrantTable.seq));

  beforeAll(() => {
    refuseLiveStore({ url: PROOF_URL!, variable: "BREAK_GLASS_STORE_PROOF_URL" });
    client = openStore({ url: PROOF_URL! });
  });

  afterAll(async () => {
    await clearTheRegister();
    await client.close();
  });

  beforeEach(async () => {
    // Per case, not once: `setup-ambient-home.ts` clears the selector after EVERY test.
    process.env[STORE_URL_ENV] = PROOF_URL!;
    home = mkdtempSync(join(tmpdir(), "bg-proof-"));
    await clearTheRegister();
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("refuses a half grant, and a placeholder that is not an imported line, at the CHECK", async () => {
    const half = client.db.insert(browserBreakGlassGrantTable).values({ reason: "no session", sessionId: null });
    const livePlaceholder = client.db.insert(browserBreakGlassGrantTable).values({});
    await expect(half).rejects.toThrow();
    await expect(livePlaceholder).rejects.toThrow();
    expect(await storedRows()).toEqual([]);
  });

  it("imports the journal once under two racing first readers, in line order, keeping no undecodable text", async () => {
    const path = stateHomePaths({ home }).browserBreakGlassJsonl;
    mkdirSync(stateHomePaths({ home }).ledgers, { recursive: true });
    writeFileSync(
      path,
      `${JSON.stringify(grantFor({ reason: "first" }))}\n{"reason":"${PRIVATE_TEXT}"\n${JSON.stringify(grantFor({ reason: "third" }))}\n`,
    );

    const [one, two] = await Promise.all([
      port.readForSession({ home, sessionId: SESSION }),
      port.readForSession({ home, sessionId: SESSION }),
    ]);
    writeFileSync(path, "");
    const later = unwrap(await port.readForSession({ home, sessionId: SESSION }));

    const reasons = [unwrap(one), unwrap(two), later].map((grants) => grants.map((grant) => grant.reason));
    expect(reasons).toEqual([
      ["first", "third"],
      ["first", "third"],
      ["first", "third"],
    ]);
    expect(await storedRows()).toEqual([
      { importLine: 1, reason: "first", sessionId: SESSION },
      { importLine: 2, reason: null, sessionId: null },
      { importLine: 3, reason: "third", sessionId: SESSION },
    ]);
    const everything = JSON.stringify(await client.db.select().from(browserBreakGlassGrantTable));
    expect(everything).toContain("first");
    expect(everything).not.toContain(PRIVATE_TEXT);
  });

  it("imports a journal past one statement's bind-parameter ceiling whole, in line order", async () => {
    const lines = 12_000;
    mkdirSync(stateHomePaths({ home }).ledgers, { recursive: true });
    writeFileSync(
      stateHomePaths({ home }).browserBreakGlassJsonl,
      Array.from(
        { length: lines },
        (_, index) => `${JSON.stringify(grantFor({ reason: `r${String(index + 1)}` }))}\n`,
      ).join(""),
    );

    const read = unwrap(await port.readForSession({ home, sessionId: SESSION }));

    expect(read.length).toBe(lines);
    expect([read[0]!.reason, read[lines - 1]!.reason]).toEqual(["r1", `r${String(lines)}`]);
  });

  it("records after the imported history, and two concurrent records take distinct sequences", async () => {
    const path = stateHomePaths({ home }).browserBreakGlassJsonl;
    mkdirSync(stateHomePaths({ home }).ledgers, { recursive: true });
    writeFileSync(path, `${JSON.stringify(grantFor({ reason: "old" }))}\n`);

    const receipts = await Promise.all([
      port.record({ grant: grantFor({ reason: "a" }), home }),
      port.record({ grant: grantFor({ reason: "b" }), home }),
    ]);

    const sequences = receipts.map((receipt) => unwrap(receipt).sequence);
    expect(new Set(sequences).size).toBe(2);
    expect(receipts.map((receipt) => unwrap(receipt).takenBySession).toSorted((a, b) => a - b)).toEqual([2, 3]);
    const rows = await storedRows();
    expect(rows[0]).toEqual({ importLine: 1, reason: "old", sessionId: SESSION });
    expect(
      rows
        .slice(1)
        .map((row) => row.reason)
        .toSorted((a, b) => String(a).localeCompare(String(b))),
    ).toEqual(["a", "b"]);
  });
});
