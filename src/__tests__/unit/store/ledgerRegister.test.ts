/*
 * The ledger's orchestration (`src/store/ledgerRegister.ts`) over the in-memory fake, and its pure import reader
 * (`src/store/ledgerImport.ts`): old files imported once as their exact lines, a torn tail kept as bytes, an
 * at-most-once append refused with the first line's seq, paging and tails in seq order, and a store outage that
 * never reads the files. A probe domain stands in for a real one, with its own error union and factory.
 */
import { appendFileSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { ok, unwrap, unwrapErr } from "../../../lib/result.js";
import { offsetCursorRows, readLedgerImportLines } from "../../../store/ledgerImport.js";
import { forEachLedgerPage } from "../../../store/ledgerRegister.js";
import { memoryKeyedStore } from "../../keyedRegisterFake.js";
import { inMemoryLedger, LEDGER_FAKE_OUTAGE_REASON } from "../../ledgerFake.js";
import {
  type ProbeLedgerError,
  ProbeLedgerErrors,
  probeLedgerFiles as probeFiles,
  ledgerTexts as texts,
  writeOldLedgerFile as writeOld,
} from "../../ledgerProbe.js";

const NOW = new Date("2026-12-09T08:00:00.000Z");

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A fresh throwaway home. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-ledger-"));
  homes.push(home);
  return home;
}

/** A probe ledger over a fresh in-memory store. */
function probeLedger() {
  return inMemoryLedger<ProbeLedgerError>({
    errors: ProbeLedgerErrors,
    importFiles: ({ home }) => ok(probeFiles({ home })),
    now: () => NOW,
    seed: [],
  });
}

describe("the ledger's one-time import", () => {
  it("imports every file once in path order, line for line, skipping blank lines; a later append is ignored", async () => {
    const home = freshHome();
    writeOld({ bytes: Buffer.from('{"n":1}\n\n{"n":2}\n'), home, relativePath: "old/one.jsonl" });
    writeOld({ bytes: Buffer.from('{"run":"a"}\n'), home, relativePath: "old/runs/a.jsonl" });
    writeOld({ bytes: Buffer.from('{"run":"b"}'), home, relativePath: "old/runs/b.jsonl" });
    const ledger = probeLedger();
    const first = unwrap(await ledger.readAfter({ afterSeq: 0, home, limit: 10, stream: undefined }));
    appendFileSync(join(home, "old/one.jsonl"), '{"n":3}\n');
    const again = unwrap(await ledger.readAfter({ afterSeq: 0, home, limit: 10, stream: undefined }));
    expect(texts({ lines: first })).toEqual(['{"n":1}', '{"n":2}', '{"run":"a"}', '{"run":"b"}']);
    expect(first.map((line) => [line.stream, line.importLineNumber])).toEqual([
      ["", 1],
      ["", 3],
      ["runs/a", 1],
      ["runs/b", 1],
    ]);
    expect([again.length, ledger.store.marker]).toEqual([4, { records: 4 }]);
  });

  it("keeps a torn tail that is not UTF-8 as its bytes, which then read as unreadable", async () => {
    const home = freshHome();
    const torn = Buffer.from([0x7b, 0x22, 0xe2, 0x82]);
    writeOld({ bytes: Buffer.concat([Buffer.from('{"n":1}\n'), torn]), home, relativePath: "old/one.jsonl" });
    const lines = unwrap(await probeLedger().readAfter({ afterSeq: 0, home, limit: 10, stream: "" }));
    expect(lines[1]!.line.equals(torn)).toBe(true);
    expect(texts({ lines })).toEqual(['{"n":1}', "<unreadable>"]);
  });

  it("refuses an emptied ledger whose marker says lines were imported, never reading it as empty", async () => {
    const home = freshHome();
    writeOld({ bytes: Buffer.from('{"n":1}\n'), home, relativePath: "old/one.jsonl" });
    const ledger = probeLedger();
    unwrap(await ledger.maxSeq({ home }));
    ledger.store.lines.length = 0;
    const refused = unwrapErr(await ledger.maxSeq({ home }));
    expect(refused.message).toBe(
      "the store could not trust its import marker: the marker says 1 record(s) were imported from the old file, and the table holds none",
    );
  });

  it("names the file that would not read, and claims no marker", async () => {
    const home = freshHome();
    mkdirSync(join(home, "old/one.jsonl"), { recursive: true });
    const ledger = probeLedger();
    const refused = unwrapErr(await ledger.maxSeq({ home }));
    expect(refused.code).toBe("PROBE_LEDGER_IMPORT_UNREADABLE");
    expect(refused.message).toContain("old/one.jsonl: EISDIR");
    expect(ledger.store.marker).toBe(undefined);
  });
});

describe("appending", () => {
  it("appends after the imported lines and returns each line's seq", async () => {
    const home = freshHome();
    writeOld({ bytes: Buffer.from('{"n":1}\n'), home, relativePath: "old/one.jsonl" });
    const ledger = probeLedger();
    const appended = unwrap(await ledger.append({ home, line: '{"n":2}', stream: "", uniqueKey: undefined }));
    expect([appended.seq, unwrap(await ledger.maxSeq({ home }))]).toEqual([2, 2]);
  });

  it("appends at most once per unique key, refusing the second with the first line's seq", async () => {
    const home = freshHome();
    const ledger = probeLedger();
    const first = unwrap(
      await ledger.append({ home, line: '{"k":"captured"}', stream: "ask", uniqueKey: "captured:ask" }),
    );
    const second = unwrapErr(
      await ledger.append({ home, line: '{"k":"again"}', stream: "ask", uniqueKey: "captured:ask" }),
    );
    expect(second).toEqual(ProbeLedgerErrors.alreadyAppended({ seq: first.seq, uniqueKey: "captured:ask" }));
    expect(ledger.store.lines.length).toBe(1);
  });

  it("refuses a line that is empty or carries a newline, opening nothing", async () => {
    const ledger = probeLedger();
    const home = freshHome();
    const empty = unwrapErr(await ledger.append({ home, line: "", stream: "", uniqueKey: undefined }));
    const twoLines = unwrapErr(await ledger.append({ home, line: "{}\n{}", stream: "", uniqueKey: undefined }));
    expect([empty.code, twoLines.code, ledger.store.opened]).toEqual(["PROBE_LINE_INVALID", "PROBE_LINE_INVALID", 0]);
  });
});

describe("reading", () => {
  /** A ledger holding `count` appended lines on two streams, alternating. */
  async function filled({ home, count }: { home: string; count: number }) {
    const ledger = probeLedger();
    for (let at = 1; at <= count; at += 1) {
      unwrap(
        await ledger.append({ home, line: String(at), stream: at % 2 === 0 ? "even" : "odd", uniqueKey: undefined }),
      );
    }
    return ledger;
  }

  it("pages after a seq, oldest first, narrowed to a stream", async () => {
    const home = freshHome();
    const ledger = await filled({ count: 6, home });
    const page = unwrap(await ledger.readAfter({ afterSeq: 2, home, limit: 2, stream: undefined }));
    const even = unwrap(await ledger.readAfter({ afterSeq: 0, home, limit: 10, stream: "even" }));
    expect([texts({ lines: page }), texts({ lines: even })]).toEqual([
      ["3", "4"],
      ["2", "4", "6"],
    ]);
  });

  it("reads the newest lines, returned oldest first", async () => {
    const home = freshHome();
    const tail = unwrap(await (await filled({ count: 5, home })).readTail({ home, limit: 2, stream: undefined }));
    expect(texts({ lines: tail })).toEqual(["4", "5"]);
  });

  it("visits every line page by page, in seq order", async () => {
    const home = freshHome();
    const ledger = await filled({ count: 5, home });
    const pages: string[][] = [];
    unwrap(
      await forEachLedgerPage({
        home,
        ledger,
        pageSize: 2,
        stream: undefined,
        visit: (page) => {
          pages.push(texts({ lines: page }));
        },
      }),
    );
    expect(pages).toEqual([["1", "2"], ["3", "4"], ["5"]]);
  });

  it("lists streams by name under a prefix, newest name first when asked", async () => {
    const home = freshHome();
    const ledger = probeLedger();
    for (const stream of [
      "slack/2026-12-02-r2",
      "slack/2026-12-01-r1",
      "github/2026-12-03-r3",
      "slack/2026-12-10-r4",
    ]) {
      unwrap(await ledger.append({ home, line: "{}", stream, uniqueKey: undefined }));
    }
    const newest = unwrap(await ledger.streams({ home, limit: 2, newestFirst: true, prefix: "slack/" }));
    const oldest = unwrap(await ledger.streams({ home, limit: 10, newestFirst: false, prefix: "slack/" }));
    expect(newest.map((entry) => entry.stream)).toEqual(["slack/2026-12-10-r4", "slack/2026-12-02-r2"]);
    expect(oldest.map((entry) => [entry.stream, entry.lastRecordedAt])).toEqual([
      ["slack/2026-12-01-r1", NOW],
      ["slack/2026-12-02-r2", NOW],
      ["slack/2026-12-10-r4", NOW],
    ]);
  });

  it("answers 0 as the newest position of an empty ledger", async () => {
    expect(unwrap(await probeLedger().maxSeq({ home: freshHome() }))).toBe(0);
  });
});

describe("a store outage", () => {
  it("is the domain's refusal, and the old files are never read", async () => {
    const home = freshHome();
    writeOld({ bytes: Buffer.from('{"n":1}\n'), home, relativePath: "old/one.jsonl" });
    const ledger = probeLedger();
    ledger.failNext({ code: "storeUnavailable" });
    const refused = unwrapErr(await ledger.readAfter({ afterSeq: 0, home, limit: 10, stream: undefined }));
    expect([refused.code, refused.message]).toEqual([
      "PROBE_LEDGER_STORE_UNAVAILABLE",
      `the store could not be opened: ${LEDGER_FAKE_OUTAGE_REASON}`,
    ]);
    expect([ledger.store.marker, ledger.store.lines.length]).toEqual([undefined, 0]);
  });
});

describe("a ledger's companion cursors", () => {
  it("become seq positions in the import itself: the last line each had read, 0 for none", async () => {
    const home = freshHome();
    // Line ends: 8 ({"n":1}\n), 9 (blank), 17 ({"n":2}\n).
    writeOld({ bytes: Buffer.from('{"n":1}\n\n{"n":2}\n'), home, relativePath: "old/one.jsonl" });
    const into = memoryKeyedStore();
    const ledger = inMemoryLedger<ProbeLedgerError>({
      companion: {
        into,
        readCursors: () =>
          ok({
            records: [0, 8, 16, 17].map((offset) => ({
              document: { recordedAtIso: "2026-12-01T00:00:00.000Z" },
              key: `at-${String(offset)}`,
              offset,
              relativePath: "old/one.jsonl",
            })),
            state: "present",
          }),
        register: "supervisor-event-cursors",
      },
      errors: ProbeLedgerErrors,
      importFiles: ({ home: at }) => ok(probeFiles({ home: at })),
      now: () => NOW,
      seed: [],
    });
    unwrap(await ledger.maxSeq({ home }));
    expect([...into.rows.values()].map((row) => [row.key, row.document])).toEqual([
      ["at-0", { afterSeq: 0, recordedAtIso: "2026-12-01T00:00:00.000Z" }],
      ["at-8", { afterSeq: 1, recordedAtIso: "2026-12-01T00:00:00.000Z" }],
      ["at-16", { afterSeq: 1, recordedAtIso: "2026-12-01T00:00:00.000Z" }],
      ["at-17", { afterSeq: 2, recordedAtIso: "2026-12-01T00:00:00.000Z" }],
    ]);
    expect(into.marker).toEqual({ records: 4 });
  });
});

describe("readLedgerImportLines", () => {
  it("answers absent when no listed file exists", () => {
    const home = freshHome();
    expect(unwrap(readLedgerImportLines({ files: probeFiles({ home }) }))).toEqual({ state: "absent" });
  });

  it("splits a file larger than one read chunk without losing or joining a line", () => {
    const home = freshHome();
    const lines = Array.from({ length: 20_000 }, (_, at) => JSON.stringify({ at, pad: "x".repeat(at % 17) }));
    writeOld({ bytes: Buffer.from(`${lines.join("\n")}\n`), home, relativePath: "old/one.jsonl" });
    const source = unwrap(readLedgerImportLines({ files: probeFiles({ home }) }));
    const records = source.state === "present" ? source.records : [];
    expect(records.length).toBe(20_000);
    expect(records.map((record) => record.line.toString("utf8"))).toEqual(lines);
    expect(records.at(-1)!.endOffset).toBe(Buffer.byteLength(`${lines.join("\n")}\n`));
  });
});

describe("offsetCursorRows", () => {
  it("places a cursor at the last line of its own file ending at or before its offset", () => {
    const rows = offsetCursorRows({
      cursors: [{ document: {}, key: "c", offset: 10, relativePath: "a.jsonl" }],
      lines: [
        { endOffset: 5, lineNumber: 1, relativePath: "a.jsonl" },
        { endOffset: 10, lineNumber: 2, relativePath: "a.jsonl" },
        { endOffset: 4, lineNumber: 1, relativePath: "b.jsonl" },
      ],
      seqs: [
        { lineNumber: 1, relativePath: "a.jsonl", seq: 7 },
        { lineNumber: 2, relativePath: "a.jsonl", seq: 9 },
        { lineNumber: 1, relativePath: "b.jsonl", seq: 30 },
      ],
    });
    expect(rows).toEqual([{ document: { afterSeq: 9 }, key: "c" }]);
  });
});
