import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { type WitnessJournalError, WitnessJournalErrors } from "../../../../live/witness/errors.js";
import { type WitnessJournalPort, witnessJournalPortOver } from "../../../../live/witness/journalStore.js";
import { type WitnessSettledEvent, witnessIdOf } from "../../../../live/witness/types.js";
import { witnessJournalImportFiles } from "../../../../live/witness/witnessJournalHomeImport.js";
import { type InMemoryLedger, inMemoryLedger } from "../../../ledgerFake.js";

const KEY = { channel: "C0SYN000000001", messageTs: "1789000000.000200", threadTs: "1789000000.000100" };

const EVENT: WitnessSettledEvent = {
  ...KEY,
  kind: "settled",
  outcome: "nothing-checkable",
  schemaVersion: 1,
  tsIso: "2026-10-05T00:00:00.000Z",
  witnessId: witnessIdOf({ key: KEY }),
};

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "witness-journal-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The witness journal's real port over a fresh in-memory `slack-witness-outcomes` ledger. */
function memoryJournal(): {
  readonly journal: WitnessJournalPort;
  readonly ledger: InMemoryLedger<WitnessJournalError>;
} {
  const ledger = inMemoryLedger({
    errors: {
      alreadyAppended: ({ uniqueKey }) =>
        WitnessJournalErrors.writeFailed({ cause: `key ${uniqueKey} is taken`, path: "store:slack-witness-outcomes" }),
      importUnreadable: WitnessJournalErrors.importUnreadable,
      lineInvalid: ({ detail }) =>
        WitnessJournalErrors.writeFailed({ cause: detail, path: "store:slack-witness-outcomes" }),
      storeUnavailable: WitnessJournalErrors.storeUnavailable,
    },
    importFiles: witnessJournalImportFiles,
    now: () => new Date("2026-12-01T00:00:00.000Z"),
    seed: [],
  });
  return { journal: witnessJournalPortOver({ ledger }), ledger };
}

/** Write the retired journal under the home, as an install from before the move had it. */
function writeRetiredJournal({ text }: { text: string }): void {
  const path = join(home, "live", "slack", "witness-outcomes.jsonl");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
}

describe("the witness journal port", () => {
  it("reads a journal that does not exist yet as empty", async () => {
    const { journal } = memoryJournal();

    expect(unwrap(await journal.read({ home }))).toEqual([]);
  });

  it("round-trips appended events in order", async () => {
    const { journal } = memoryJournal();
    const second: WitnessSettledEvent = { ...EVENT, tsIso: "2026-10-05T00:01:00.000Z" };
    unwrap(await journal.append({ event: EVENT, home }));
    unwrap(await journal.append({ event: second, home }));

    expect(unwrap(await journal.read({ home }))).toEqual([EVENT, second]);
  });

  it("imports the retired file once, refusing the whole journal on one malformed line, naming the line it was", async () => {
    writeRetiredJournal({ text: `${JSON.stringify(EVENT)}\n{torn\n${JSON.stringify(EVENT)}\n` });
    const { journal } = memoryJournal();
    const error = unwrapErr(await journal.read({ home }));

    expect(error.code).toBe("JOURNAL_LINE_MALFORMED");
    expect(error.message).toContain("line 2");
  });

  it("skips a whitespace-only line of the retired file rather than refusing it", async () => {
    writeRetiredJournal({ text: ` \t\n${JSON.stringify(EVENT)}\n` });
    const { journal } = memoryJournal();

    expect(unwrap(await journal.read({ home }))).toEqual([EVENT]);
  });

  it("ignores a change to the retired file once it was imported", async () => {
    writeRetiredJournal({ text: `${JSON.stringify(EVENT)}\n` });
    const { journal } = memoryJournal();
    unwrap(await journal.read({ home }));
    writeRetiredJournal({ text: `${JSON.stringify(EVENT)}\n{torn\n` });

    expect(unwrap(await journal.read({ home }))).toEqual([EVENT]);
  });

  it("refuses an unreachable store as a typed outage, never an empty journal and never the retired file", async () => {
    writeRetiredJournal({ text: `${JSON.stringify(EVENT)}\n` });
    const { journal, ledger } = memoryJournal();
    ledger.failNext({ code: "storeUnavailable" });
    const error = unwrapErr(await journal.read({ home }));

    expect(error.code).toBe("WITNESS_JOURNAL_STORE_UNAVAILABLE");
    expect(ledger.store.opened).toBe(0);
  });

  it("reports an append the store cannot take as the typed outage", async () => {
    const { journal, ledger } = memoryJournal();
    ledger.failNext({ code: "storeUnavailable" });
    const error = unwrapErr(await journal.append({ event: EVENT, home }));

    expect(error.code).toBe("WITNESS_JOURNAL_STORE_UNAVAILABLE");
  });
});
