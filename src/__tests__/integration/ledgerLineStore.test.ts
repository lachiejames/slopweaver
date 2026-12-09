/**
 * The ledger against a REAL store: what the in-memory fake (`../ledgerFake.ts`) cannot prove — a 40,000-line import
 * in file order through chunked inserts, two racing first readers importing once, a torn tail surviving `bytea` as its
 * bytes, the partial unique index refusing a second append of one key under a real race, paging and stream order under
 * the database's own collation, a companion cursor landing at its seq in the import's own transaction, and an
 * unreachable store refusing without ever reading the old files.
 *
 * OPT-IN, and never in CI: it needs a real, migrated store, and there is none in the integration lane. Point it at a
 * THROWAWAY database — never `postgres`, which is the live fleet's. This file deletes every line of the ledgers it
 * uses, the companion register's rows, and their import markers, before and after every case:
 *
 *   createdb -h 127.0.0.1 -p 55322 -U postgres ledger_line_proof
 *   SLOPWEAVER_ALLOW_UNLANDED_MIGRATION=1 \
 *     SLOPWEAVER_STORE_URL=postgresql://postgres:postgres@127.0.0.1:55322/ledger_line_proof slopweaver store push
 *   LEDGER_LINE_PROOF_URL=postgresql://postgres:postgres@127.0.0.1:55322/ledger_line_proof \
 *     yarn vitest run --config config/vitest/integration.ts src/__tests__/integration/ledgerLineStore.test.ts
 */
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { eq, inArray } from "drizzle-orm";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { ok, unwrap, unwrapErr } from "../../lib/result.js";
import { openStore, STORE_URL_ENV, type StoreClient } from "../../store/client.js";
import {
  type LedgerImportCompanion,
  ledgerRegister,
  productionLedgerSeams,
  type StoredLedgerLine,
} from "../../store/ledgerRegister.js";
import { ledgerRowsOver } from "../../store/ledgerRegisterRows.js";
import { homeFileImportTable } from "../../store/schema/homeFileImport.js";
import { keyedRegisterTable } from "../../store/schema/keyedRegister.js";
import { type LedgerId, ledgerLineTable } from "../../store/schema/ledgerLine.js";
import {
  ledgerTexts,
  type ProbeLedgerError,
  ProbeLedgerErrors,
  probeLedgerFiles,
  writeOldLedgerFile,
} from "../ledgerProbe.js";
import { refuseLiveStore } from "../proofStoreUrl.js";

const PROOF_URL = process.env["LEDGER_LINE_PROOF_URL"];

/** The ledgers this file writes, and the companion register one of them fills. */
const USED: readonly LedgerId[] = ["sync-runs", "supervisor-events"];
const COMPANION = "supervisor-event-cursors";

/**
 * A probe ledger over the real store.
 *
 * @param ledger which ledger's lines
 * @param companion the companion keyed register its import fills, if any
 * @returns its operations
 */
function probeOver({ ledger, companion }: { ledger: LedgerId; companion?: LedgerImportCompanion<ProbeLedgerError> }) {
  return ledgerRegister<ProbeLedgerError>({
    seams: productionLedgerSeams({
      ...(companion === undefined ? {} : { companion }),
      errors: ProbeLedgerErrors,
      importFiles: ({ home }) => ok(probeLedgerFiles({ home })),
      ledger,
    }),
  });
}

/** Every line of a ledger, paged. */
async function everyLine({ ledger, home }: { ledger: ReturnType<typeof probeOver>; home: string }) {
  const lines: StoredLedgerLine[] = [];
  for (let after = 0; ;) {
    const page = unwrap(await ledger.readAfter({ afterSeq: after, home, limit: 5_000, stream: undefined }));
    lines.push(...page);
    if (page.length < 5_000) {
      return lines;
    }
    after = page.at(-1)!.seq;
  }
}

describe.skipIf(PROOF_URL === undefined)("the ledger in a real store", () => {
  let client: StoreClient;
  let home = "";

  const clearTheLedgers = async (): Promise<void> => {
    await client.db.delete(ledgerLineTable).where(inArray(ledgerLineTable.ledger, [...USED]));
    await client.db.delete(keyedRegisterTable).where(eq(keyedRegisterTable.register, COMPANION));
    await client.db.delete(homeFileImportTable).where(inArray(homeFileImportTable.register, [...USED, COMPANION]));
  };

  beforeAll(() => {
    refuseLiveStore({ url: PROOF_URL!, variable: "LEDGER_LINE_PROOF_URL" });
    client = openStore({ url: PROOF_URL! });
  });

  afterAll(async () => {
    await clearTheLedgers();
    await client.close();
  });

  beforeEach(async () => {
    // Per case, not once: `setup-ambient-home.ts` clears the selector after EVERY test.
    process.env[STORE_URL_ENV] = PROOF_URL!;
    await clearTheLedgers();
    home = mkdtempSync(join(tmpdir(), "ledger-line-proof-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("imports 40,000 lines once under two racing first readers, in file order; a later append is ignored", async () => {
    const lines = Array.from({ length: 40_000 }, (_, at) => JSON.stringify({ at }));
    writeOldLedgerFile({ bytes: Buffer.from(`${lines.join("\n")}\n`), home, relativePath: "old/one.jsonl" });
    const ledger = probeOver({ ledger: "sync-runs" });
    await Promise.all([ledger.maxSeq({ home }), ledger.maxSeq({ home })]);
    appendFileSync(join(home, "old/one.jsonl"), '{"at":"late"}\n');
    const stored = await everyLine({ home, ledger });
    expect(stored.length).toBe(40_000);
    expect(ledgerTexts({ lines: stored })).toEqual(lines);
    expect(stored.at(-1)!.importLineNumber).toBe(40_000);
    // The rows' own marker read, over this file's client: never closed here, the file owns it.
    expect(unwrap(await ledgerRowsOver({ client, ledger: "sync-runs" }).marker())).toEqual({
      records: 40_000,
      tableHasRows: true,
    });
  });

  it("keeps a torn tail that is not UTF-8 as its exact bytes", async () => {
    const torn = Buffer.from([0x7b, 0x22, 0xe2, 0x82]);
    writeOldLedgerFile({ bytes: Buffer.concat([Buffer.from('{"n":1}\n'), torn]), home, relativePath: "old/one.jsonl" });
    const stored = unwrap(await probeOver({ ledger: "sync-runs" }).readTail({ home, limit: 1, stream: "" }));
    expect(stored[0]!.line.equals(torn)).toBe(true);
    expect(ledgerTexts({ lines: stored })).toEqual(["<unreadable>"]);
  });

  it("appends one key at most once under a real race, refusing the loser with the winner's seq", async () => {
    const ledger = probeOver({ ledger: "sync-runs" });
    unwrap(await ledger.maxSeq({ home }));
    const outcomes = await Promise.all(
      ["a", "b"].map((name) =>
        ledger.append({ home, line: JSON.stringify({ name }), stream: "s", uniqueKey: "captured:s" }),
      ),
    );
    const won = outcomes.find((outcome) => outcome.isOk())!;
    const lost = outcomes.find((outcome) => outcome.isErr())!;
    expect(unwrapErr(lost)).toEqual(
      ProbeLedgerErrors.alreadyAppended({ seq: unwrap(won).seq, uniqueKey: "captured:s" }),
    );
  });

  it("pages after a seq, reads a tail oldest first, and lists streams in byte order", async () => {
    const ledger = probeOver({ ledger: "sync-runs" });
    for (const stream of ["slack/b", "slack/B", "slack/a", "slack/b", "github/x"]) {
      unwrap(await ledger.append({ home, line: stream, stream, uniqueKey: undefined }));
    }
    const first = unwrap(await ledger.readAfter({ afterSeq: 0, home, limit: 2, stream: undefined }));
    const next = unwrap(await ledger.readAfter({ afterSeq: first.at(-1)!.seq, home, limit: 2, stream: undefined }));
    const tail = unwrap(await ledger.readTail({ home, limit: 2, stream: "slack/b" }));
    const streams = unwrap(await ledger.streams({ home, limit: 10, newestFirst: true, prefix: "slack/" }));
    expect([ledgerTexts({ lines: first }), ledgerTexts({ lines: next }), ledgerTexts({ lines: tail })]).toEqual([
      ["slack/b", "slack/B"],
      ["slack/a", "slack/b"],
      ["slack/b", "slack/b"],
    ]);
    expect(streams.map((entry) => entry.stream)).toEqual(["slack/b", "slack/a", "slack/B"]);
  });

  it("places each legacy cursor at the seq of the last line it had read, in the import's own transaction", async () => {
    writeOldLedgerFile({ bytes: Buffer.from('{"n":1}\n{"n":2}\n'), home, relativePath: "old/one.jsonl" });
    const ledger = probeOver({
      companion: {
        readCursors: () =>
          ok({
            records: [
              {
                document: { recordedAtIso: "2026-12-01T00:00:00.000Z" },
                key: "half",
                offset: 8,
                relativePath: "old/one.jsonl",
              },
              {
                document: { recordedAtIso: "2026-12-01T00:00:00.000Z" },
                key: "none",
                offset: 3,
                relativePath: "old/one.jsonl",
              },
            ],
            state: "present",
          }),
        register: COMPANION,
      },
      ledger: "supervisor-events",
    });
    const top = unwrap(await ledger.maxSeq({ home }));
    const cursors = await client.db
      .select({ document: keyedRegisterTable.document, key: keyedRegisterTable.key })
      .from(keyedRegisterTable)
      .where(eq(keyedRegisterTable.register, COMPANION));
    const markers = await client.db
      .select({ records: homeFileImportTable.records, register: homeFileImportTable.register })
      .from(homeFileImportTable)
      .where(eq(homeFileImportTable.register, COMPANION));
    expect(cursors.toSorted((a, b) => a.key.localeCompare(b.key))).toEqual([
      { document: { afterSeq: top - 1, recordedAtIso: "2026-12-01T00:00:00.000Z" }, key: "half" },
      { document: { afterSeq: 0, recordedAtIso: "2026-12-01T00:00:00.000Z" }, key: "none" },
    ]);
    expect(markers).toEqual([{ records: 2, register: COMPANION }]);
  });

  it("refuses on an unreachable store, never reading the old files", async () => {
    writeOldLedgerFile({ bytes: Buffer.from('{"n":1}\n'), home, relativePath: "old/one.jsonl" });
    process.env[STORE_URL_ENV] = "postgresql://postgres:postgres@127.0.0.1:1/nothing";
    const refused = unwrapErr(await probeOver({ ledger: "sync-runs" }).maxSeq({ home }));
    process.env[STORE_URL_ENV] = PROOF_URL!;
    const markers = await client.db
      .select()
      .from(homeFileImportTable)
      .where(inArray(homeFileImportTable.register, [...USED]));
    expect([refused.code, markers.length]).toEqual(["PROBE_LEDGER_STORE_UNAVAILABLE", 0]);
  });
});
