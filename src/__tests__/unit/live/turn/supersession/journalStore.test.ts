/*
 * The supersession journal: the rows, the round trip through a real file, and the correlation an audit reads.
 *
 * The store half writes into a `mkdtempSync` home and reads it back — a genuine round trip, the one
 * filesystem use `.claude/rules/testing.md` allows — because the property worth proving is that what the
 * writer emits is what the reader accepts, and two in-memory shapes agreeing proves nothing about that.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  supersessionAttempts,
  supersessionEventLine,
  supersessionIntent,
  supersessionSettled,
} from "../../../../../live/turn/supersession/journal.js";
import type { SupersessionError } from "../../../../../live/turn/supersession/errors.js";
import {
  SUPERSESSION_LEDGER_ERRORS,
  type SupersessionLogPort,
  supersessionLogPortOver,
} from "../../../../../live/turn/supersession/port.js";
import { parseSupersessionLog } from "../../../../../live/turn/supersession/store.js";
import { supersessionImportFiles } from "../../../../../live/turn/supersession/supersessionHomeImport.js";
import { type InMemoryLedger, inMemoryLedger } from "../../../../ledgerFake.js";

/** The supersession journal's port over a fresh in-memory `slack-supersessions` ledger, and the ledger under it. */
function memoryJournal({ seed = [] }: { seed?: readonly string[] } = {}): {
  readonly journal: SupersessionLogPort;
  readonly ledger: InMemoryLedger<SupersessionError>;
} {
  const ledger = inMemoryLedger({
    errors: SUPERSESSION_LEDGER_ERRORS,
    importFiles: supersessionImportFiles,
    now: () => new Date("2026-12-01T00:00:00.000Z"),
    seed: seed.map((line) => ({ line, stream: "" })),
  });
  return { journal: supersessionLogPortOver({ ledger }), ledger };
}

const TARGET = "1790054484.916599";
const ANSWER = "1790056000.111111";
const TURN = "turn-1790055912004";

const INTENT = supersessionIntent({
  answerTs: ANSWER,
  channel: "C_THREAD",
  reason: "the new answer replaces the affected-version claim",
  supersededTurnId: "turn-1790049846181",
  targetTs: TARGET,
  threadTs: "1790048427.171609",
  tsIso: "2026-09-22T06:25:00.000Z",
  turnId: TURN,
});

const homes: string[] = [];

afterEach(() => {
  for (const dir of homes.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-supersession-"));
  homes.push(dir);
  return dir;
}

describe("the rows", () => {
  it("builds an intent naming both messages, both turns and the reviewer's warrant", () => {
    expect(INTENT).toEqual({
      answerTs: ANSWER,
      channel: "C_THREAD",
      kind: "supersession-intended",
      reason: "the new answer replaces the affected-version claim",
      schemaVersion: 1,
      supersededTurnId: "turn-1790049846181",
      targetTs: TARGET,
      threadTs: "1790048427.171609",
      tsIso: "2026-09-22T06:25:00.000Z",
      turnId: TURN,
    });
  });

  it("leaves `code` and `detail` off a clean delete rather than writing them empty", () => {
    const settled = supersessionSettled({
      outcome: "deleted",
      targetTs: TARGET,
      tsIso: "2026-09-22T06:25:01.000Z",
      turnId: TURN,
    });

    expect(settled).toEqual({
      kind: "supersession-settled",
      outcome: "deleted",
      schemaVersion: 1,
      targetTs: TARGET,
      tsIso: "2026-09-22T06:25:01.000Z",
      turnId: TURN,
    });
    expect(Object.keys(settled)).not.toContain("code");
  });

  it("carries the domain code AND the human sentence on a refusal, never one instead of the other", () => {
    const settled = supersessionSettled({
      code: "FOREIGN_THREAD",
      detail: "1790054484.916599 was answered in C_OTHER/1790000000.000900",
      outcome: "refused",
      targetTs: TARGET,
      tsIso: "2026-09-22T06:25:01.000Z",
      turnId: TURN,
    });

    expect(settled.code).toBe("FOREIGN_THREAD");
    expect(settled.detail).toContain("C_OTHER");
  });

  it("serialises one row as a single line of JSON", () => {
    const line = supersessionEventLine({ event: INTENT });

    expect(line).not.toContain("\n");
    expect(JSON.parse(line)).toEqual(INTENT);
  });
});

describe("the journal port", () => {
  it("round-trips a row through the ledger", async () => {
    const { journal } = memoryJournal();
    const home = freshHome();
    await journal.appendIntent({ home, intent: INTENT });

    const read = await journal.read({ home });

    expect(read._unsafeUnwrap()).toEqual({ events: [INTENT], unreadable: [] });
  });

  it("reads a journal nobody wrote as empty, not as a failure", async () => {
    const { journal } = memoryJournal();

    const read = await journal.read({ home: freshHome() });

    expect(read._unsafeUnwrap()).toEqual({ events: [], unreadable: [] });
    expect(parseSupersessionLog({ text: "" }).events).toEqual([]);
  });

  // The other half of that pair: a journal the store cannot give must not read as the fresh install above, because
  // `atMostOnce.ts` treats an empty list as "never attempted" and would let a repeated turn delete a second time.
  it("refuses an unreachable store rather than answering no rows", async () => {
    const { journal, ledger } = memoryJournal();
    ledger.failNext({ code: "storeUnavailable" });

    const read = await journal.read({ home: freshHome() });

    expect(read._unsafeUnwrapErr().code).toBe("SUPERSESSION_STORE_UNAVAILABLE");
  });

  it("never reads the retired file when the store is unreachable", async () => {
    const home = freshHome();
    const path = join(home, "live", "slack", "supersessions.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${supersessionEventLine({ event: INTENT })}\n`, "utf8");
    const { journal, ledger } = memoryJournal();
    ledger.failNext({ code: "storeUnavailable" });

    const read = await journal.read({ home });

    expect(read._unsafeUnwrapErr().code).toBe("SUPERSESSION_STORE_UNAVAILABLE");
    expect(ledger.store.opened).toBe(0);
  });

  it("imports the retired file once and ignores a row appended to it afterwards", async () => {
    const home = freshHome();
    const path = join(home, "live", "slack", "supersessions.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${supersessionEventLine({ event: INTENT })}\n`, "utf8");
    const { journal } = memoryJournal();

    const first = await journal.read({ home });
    writeFileSync(path, `${supersessionEventLine({ event: INTENT })}\n${supersessionEventLine({ event: INTENT })}\n`);
    const second = await journal.read({ home });

    expect(first._unsafeUnwrap().events).toEqual([INTENT]);
    expect(second._unsafeUnwrap().events).toEqual([INTENT]);
  });

  // Torn tail: an imported journal whose last line was cut mid-write is one unreadable line, counted by position, and
  // the guard refuses on it rather than reading around it.
  it("reports a torn line by its position and keeps the readable rows around it", async () => {
    const { journal } = memoryJournal({ seed: ["{", supersessionEventLine({ event: INTENT })] });

    const read = await journal.read({ home: freshHome() });

    expect(read._unsafeUnwrap()).toEqual({ events: [INTENT], unreadable: [1] });
  });

  it("keeps both rows of one settled supersession, in the order they were appended", async () => {
    const { journal } = memoryJournal();
    const home = freshHome();
    const settled = supersessionSettled({
      outcome: "deleted",
      targetTs: TARGET,
      tsIso: "2026-09-22T06:25:01.000Z",
      turnId: TURN,
    });
    await journal.appendIntent({ home, intent: INTENT });
    await journal.appendResult({ home, result: settled });

    const read = await journal.read({ home });

    expect(read._unsafeUnwrap().events).toEqual([INTENT, settled]);
  });

  // The race a read-then-append guard could not close: the second intent for the same (turn, target) is refused by
  // the ledger's unique key, naming the instant of the first.
  it("refuses a second intent for the same turn and target as ALREADY_ATTEMPTED, naming the first's instant", async () => {
    const { journal } = memoryJournal();
    const home = freshHome();
    await journal.appendIntent({ home, intent: INTENT });

    const second = await journal.appendIntent({ home, intent: { ...INTENT, tsIso: "2026-09-22T07:00:00.000Z" } });

    expect(second._unsafeUnwrapErr()).toEqual({
      code: "ALREADY_ATTEMPTED",
      intendedIso: INTENT.tsIso,
      message: expect.stringContaining(TARGET),
      ts: TARGET,
    });
    expect((await journal.read({ home }))._unsafeUnwrap().events).toEqual([INTENT]);
  });

  it("lets the same turn journal an intent for a different target", async () => {
    const { journal } = memoryJournal();
    const home = freshHome();
    await journal.appendIntent({ home, intent: INTENT });

    const other = await journal.appendIntent({ home, intent: { ...INTENT, targetTs: "1790050000.000200" } });

    expect(other.isOk()).toBe(true);
  });

  it("reports an unreadable line by number and keeps the readable rows around it", () => {
    const text = `${supersessionEventLine({ event: INTENT })}\n{not json\n${supersessionEventLine({ event: INTENT })}\n`;
    const read = parseSupersessionLog({ text });

    expect(read.unreadable).toEqual([2]);
    expect(read.events.length).toBe(2);
  });

  // Blankness: it was `String.prototype.trim`, which strips every Unicode space, so a line
  // of one vertical tab was skipped in silence while `JSON.parse` rejects it. JSON's own whitespace is the
  // criterion, because a byte that is neither a row nor nothing is the "cannot tell" the guard has to see.
  it("counts a line of non-JSON whitespace as unreadable rather than as blank", () => {
    const read = parseSupersessionLog({ text: "\v\n" });

    expect(read.unreadable).toEqual([1]);
    expect(read.events).toEqual([]);
  });

  it("still skips a line of JSON's own whitespace, which carries no row at all", () => {
    const read = parseSupersessionLog({ text: " \t\n\n" });

    expect(read.unreadable).toEqual([]);
    expect(read.events).toEqual([]);
  });

  it("refuses a settled row whose outcome is outside the closed vocabulary", () => {
    const text = `${JSON.stringify({
      kind: "supersession-settled",
      outcome: "probably-fine",
      schemaVersion: 1,
      targetTs: TARGET,
      tsIso: "2026-09-22T06:25:01.000Z",
      turnId: TURN,
    })}\n`;

    expect(parseSupersessionLog({ text }).unreadable).toEqual([1]);
  });

  // Optional fields: `code` and `detail` are optional, and the guard checked only the required fields, so
  // a row whose declared type was a lie read back as well-formed and the journal looked trustworthy.
  it("refuses a settled row whose optional fields are not the strings their type declares", () => {
    const text = `${JSON.stringify({
      code: 42,
      detail: { broken: true },
      kind: "supersession-settled",
      outcome: "refused",
      schemaVersion: 1,
      targetTs: TARGET,
      tsIso: "2026-09-22T06:25:01.000Z",
      turnId: TURN,
    })}\n`;

    expect(parseSupersessionLog({ text }).unreadable).toEqual([1]);
  });

  it("refuses a row from a schema version it does not know", () => {
    const text = `${JSON.stringify({ ...INTENT, schemaVersion: 2 })}\n`;

    expect(parseSupersessionLog({ text }).unreadable).toEqual([1]);
  });
});

describe("supersessionAttempts", () => {
  const settled = supersessionSettled({
    outcome: "deleted",
    targetTs: TARGET,
    tsIso: "2026-09-22T06:25:01.000Z",
    turnId: TURN,
  });

  it("pairs an intent with the result that settled it", () => {
    expect(supersessionAttempts({ events: [INTENT, settled] })).toEqual([
      { intent: INTENT, settled, targetTs: TARGET, turnId: TURN },
    ]);
  });

  it("leaves `settled` absent when a session died between the intent and the result", () => {
    const attempts = supersessionAttempts({ events: [INTENT] });

    expect(attempts.length).toBe(1);
    expect(attempts[0]!.settled).toBe(undefined);
  });

  it("carries a refusal that never reached a delete, with no intent to pair it to", () => {
    const refused = supersessionSettled({
      code: "UNREVIEWED",
      detail: "no review verdict judges the supersession",
      outcome: "refused",
      targetTs: TARGET,
      tsIso: "2026-09-22T06:25:01.000Z",
      turnId: TURN,
    });
    const attempts = supersessionAttempts({ events: [refused] });

    expect(attempts[0]!.intent).toBe(undefined);
    expect(attempts[0]!.settled!.code).toBe("UNREVIEWED");
  });

  it("never pairs rows that agree on the turn and disagree on the target", () => {
    const elsewhere = supersessionSettled({
      outcome: "deleted",
      targetTs: "1790050000.000200",
      tsIso: "2026-09-22T06:25:01.000Z",
      turnId: TURN,
    });
    const attempts = supersessionAttempts({ events: [INTENT, elsewhere] });

    expect(attempts.length).toBe(2);
    expect(attempts[0]!.settled).toBe(undefined);
    expect(attempts[1]!.intent).toBe(undefined);
  });
});
