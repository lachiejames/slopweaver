import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import type { AskIdentity } from "../../../../live/ask/identity.js";
import {
  type AnswerEditedRow,
  parseTurnJournal,
  parseTurnJournalLine,
  reviewedBytesStillInHand,
  turnJournalLine,
} from "../../../../live/turn/turnJournal.js";
import { appendTurnJournalRow, readTurnJournal } from "../../../../live/turn/turnJournalStore.js";
import { TurnRecordErrors } from "../../../../live/turn/turnRecordErrors.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../ledgerFake.js";
import { inMemoryTurnStores } from "../../../turnStoresFake.js";

const ASK: AskIdentity = {
  channel: "CFIXTUREAA",
  messageTs: "1788416854.480579",
  threadTs: "1788412947.233649",
};

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A throwaway state home, removed after the test that minted it. */
function tempHome(): string {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-turn-journal-"));
  homes.push(home);
  return home;
}

/** An edit row as `turn resume --edit-reason` writes one, with the fields a test wants to vary. */
function edit({ atIso, reason }: { atIso: string; reason: string }): AnswerEditedRow {
  return {
    atIso,
    discardedSendableVerdict: true,
    fromDigest: `sha256:${"a".repeat(64)}`,
    kind: "answer-edited",
    reason,
    toDigest: `sha256:${"b".repeat(64)}`,
  };
}

describe("parseTurnJournal", () => {
  it("reads nothing out of an empty file", () => {
    expect(parseTurnJournal({ text: "" })).toEqual([]);
  });

  it("reads rows back in file order", () => {
    const first = edit({
      atIso: "2026-09-03T07:56:59.568Z",
      reason: "the table omitted the monitor the ask existed for",
    });
    const second = edit({ atIso: "2026-09-03T08:13:02.101Z", reason: "the forecast row cited the wrong dashboard" });
    const rows = parseTurnJournal({ text: `${turnJournalLine({ row: first })}${turnJournalLine({ row: second })}` });
    expect(rows).toEqual([first, second]);
  });

  it("steps over a half-written line rather than losing the whole history to it", () => {
    const row = edit({ atIso: "2026-09-03T07:56:59.568Z", reason: "why" });
    const rows = parseTurnJournal({ text: `{"kind":"answer-ed\n${turnJournalLine({ row })}` });
    expect(rows).toEqual([row]);
  });

  it("drops a row whose shape does not validate", () => {
    expect(
      parseTurnJournal({
        text: '{"kind":"answer-edited","atIso":"x","fromDigest":"sha256:a","toDigest":"sha256:b","reason":""}\n',
      }),
    ).toEqual([]);
  });

  it("drops a row of an unknown kind", () => {
    expect(parseTurnJournal({ text: '{"kind":"something-else","atIso":"2026-09-03T00:00:00.000Z"}\n' })).toEqual([]);
  });
});

describe("the store", () => {
  const ASK_KEY = "CFIXTUREAA-1788416854.480579";

  /** Fresh in-memory turn stores. */
  function stores(): ReturnType<typeof inMemoryTurnStores> {
    return inMemoryTurnStores({ now: () => new Date("2026-12-01T00:00:00.000Z") });
  }

  it("reads an EMPTY journal for a turn that has written nothing", async () => {
    const { stores: turn } = stores();
    expect(
      unwrap(await readTurnJournal({ askIdentity: ASK, home: tempHome(), turnRecords: turn.turnRecords })),
    ).toEqual([]);
  });

  it("appends rows and reads them back in order, one stream per ask keyed like the dispatch record", async () => {
    const { stores: turn, fakes } = stores();
    const home = tempHome();
    const first = edit({ atIso: "2026-09-03T07:56:59.568Z", reason: "first" });
    unwrap(await appendTurnJournalRow({ askIdentity: ASK, home, row: first, turnRecords: turn.turnRecords }));
    const second = edit({ atIso: "2026-09-03T08:13:02.101Z", reason: "second" });
    unwrap(await appendTurnJournalRow({ askIdentity: ASK, home, row: second, turnRecords: turn.turnRecords }));
    expect(unwrap(await readTurnJournal({ askIdentity: ASK, home, turnRecords: turn.turnRecords }))).toEqual([
      first,
      second,
    ]);
    expect(fakes.journal.store.lines.map((line) => line.stream)).toStrictEqual([ASK_KEY, ASK_KEY]);
  });

  it("steps over a line that will not parse, keeping the rows around it", async () => {
    const { stores: turn, fakes } = stores();
    const home = tempHome();
    const row = edit({ atIso: "2026-09-03T07:56:59.568Z", reason: "why" });
    await fakes.journal.append({ home, line: "not json at all", stream: ASK_KEY, uniqueKey: undefined });
    unwrap(await appendTurnJournalRow({ askIdentity: ASK, home, row, turnRecords: turn.turnRecords }));
    expect(unwrap(await readTurnJournal({ askIdentity: ASK, home, turnRecords: turn.turnRecords }))).toEqual([row]);
  });

  it("imports the retired journal file once, and never reads an edit to it afterwards", async () => {
    const { stores: turn } = stores();
    const home = tempHome();
    const row = edit({ atIso: "2026-09-03T07:56:59.568Z", reason: "retired" });
    const dir = stateHomePaths({ home }).live.slack.turnJournal;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${ASK_KEY}.jsonl`), turnJournalLine({ row }), "utf8");

    expect(unwrap(await readTurnJournal({ askIdentity: ASK, home, turnRecords: turn.turnRecords }))).toEqual([row]);
    writeFileSync(join(dir, `${ASK_KEY}.jsonl`), "", "utf8");
    expect(unwrap(await readTurnJournal({ askIdentity: ASK, home, turnRecords: turn.turnRecords }))).toEqual([row]);
  });

  it("refuses on an outage rather than reading as empty — or reading the retired file left in place", async () => {
    const { stores: turn, fakes } = stores();
    const home = tempHome();
    const row = edit({ atIso: "2026-09-03T07:56:59.568Z", reason: "stored" });
    unwrap(await appendTurnJournalRow({ askIdentity: ASK, home, row, turnRecords: turn.turnRecords }));
    const dir = stateHomePaths({ home }).live.slack.turnJournal;
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${ASK_KEY}.jsonl`), turnJournalLine({ row: { ...row, reason: "retired" } }), "utf8");

    fakes.journal.failNext({ code: "storeUnavailable" });
    expect(unwrapErr(await readTurnJournal({ askIdentity: ASK, home, turnRecords: turn.turnRecords }))).toStrictEqual(
      TurnRecordErrors.storeUnavailable({
        doing: "be opened",
        reason: LEDGER_FAKE_OUTAGE_REASON,
        register: "slack-turn-journal",
      }),
    );
    expect(unwrap(await readTurnJournal({ askIdentity: ASK, home, turnRecords: turn.turnRecords }))).toEqual([row]);
  });
});

describe("reviewedBytesStillInHand", () => {
  const REVIEWED = `sha256:${"a".repeat(64)}`;
  const MOVED = `sha256:${"b".repeat(64)}`;

  it("holds when nothing has been journalled — no edit ever moved the reviewed bytes", () => {
    expect(reviewedBytesStillInHand({ reviewedDigest: REVIEWED, rows: [] })).toBe(true);
  });

  it("fails once the last edit moved the answer away from the reviewed bytes", () => {
    const rows = [
      { ...edit({ atIso: "2026-09-03T07:56:59.568Z", reason: "tidied" }), fromDigest: REVIEWED, toDigest: MOVED },
    ];
    expect(reviewedBytesStillInHand({ reviewedDigest: REVIEWED, rows })).toBe(false);
  });

  it("holds again when a later edit moved the answer BACK to the reviewed bytes — the door would accept it", () => {
    const rows = [
      { ...edit({ atIso: "2026-09-03T07:56:59.568Z", reason: "tidied" }), fromDigest: REVIEWED, toDigest: MOVED },
      { ...edit({ atIso: "2026-09-03T08:01:00.000Z", reason: "reverted" }), fromDigest: MOVED, toDigest: REVIEWED },
    ];
    expect(reviewedBytesStillInHand({ reviewedDigest: REVIEWED, rows })).toBe(true);
  });

  it("judges by the LAST row, so an old edit to some other round's bytes does not count against this one", () => {
    const rows = [
      { ...edit({ atIso: "2026-09-03T07:56:59.568Z", reason: "round 2 fix" }), fromDigest: MOVED, toDigest: REVIEWED },
    ];
    expect(reviewedBytesStillInHand({ reviewedDigest: REVIEWED, rows })).toBe(true);
  });
});

describe("parseTurnJournalLine", () => {
  it("reads one row", () => {
    const row = edit({ atIso: "2026-09-03T07:56:59.568Z", reason: "why" });
    expect(parseTurnJournalLine({ line: JSON.stringify(row) })).toEqual(row);
  });

  it("answers undefined for a blank line", () => {
    expect(parseTurnJournalLine({ line: "   " })).toBe(undefined);
  });

  it("answers undefined for a half-written line", () => {
    expect(parseTurnJournalLine({ line: '{"kind":"answer-ed' })).toBe(undefined);
  });

  it("answers undefined for a JSON value that is not an object", () => {
    expect(parseTurnJournalLine({ line: '"a string"' })).toBe(undefined);
  });
});
