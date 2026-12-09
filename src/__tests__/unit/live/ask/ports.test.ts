/**
 * The ask ledgers' ports over the in-memory ledger: one ask's lines, a torn or non-UTF-8 line that stays an unreadable
 * line, and the three ledgers kept apart.
 */
import { describe, expect, it } from "vitest";

import { readAskContext } from "../../../../live/ask/askContext.js";
import { UNDECODABLE_LINE_TEXT } from "../../../../live/ask/ledgerText.js";
import { askLifecycleEventLine, parseAskLifecycleLog } from "../../../../live/ask/lifecycle.js";
import { inMemoryAskLedgers } from "../../../askLedgersFake.js";

const HOME = "/synthetic/home";

const FIRST = {
  channel: "C1",
  kind: "captured" as const,
  messageTs: "1785000000.000100",
  surface: "channel" as const,
  threadTs: "1785000000.000100",
  tsIso: "2026-08-05T13:26:00.000Z",
  userId: "U1",
};
const SECOND = { ...FIRST, messageTs: "1785000000.000200" };

describe("AskLifecyclePort.readAsk", () => {
  it("returns only the lines of the named ask, in ledger order", async () => {
    const { ledgers } = inMemoryAskLedgers({
      seedAsks: [
        askLifecycleEventLine({ event: FIRST }),
        askLifecycleEventLine({ event: SECOND }),
        askLifecycleEventLine({ event: { ...FIRST, kind: "triaged-no-response", reason: "answered elsewhere" } }),
      ],
    });

    const text = (await ledgers.asks.readAsk({ home: HOME, identity: FIRST }))._unsafeUnwrap();

    expect(parseAskLifecycleLog({ text }).events.map((event) => [event.messageTs, event.kind])).toEqual([
      [FIRST.messageTs, "captured"],
      [FIRST.messageTs, "triaged-no-response"],
    ]);
  });
});

describe("AskLifecyclePort.readAll", () => {
  it("keeps a torn line as the one unreadable line it was, so the line numbers a reader reports still hold", async () => {
    const { ledgers } = inMemoryAskLedgers({
      seedAsks: [askLifecycleEventLine({ event: FIRST }), "{torn", askLifecycleEventLine({ event: SECOND })],
    });

    const text = (await ledgers.asks.readAll({ home: HOME }))._unsafeUnwrap();

    expect(parseAskLifecycleLog({ text })).toMatchObject({ unreadable: [2] });
    expect(parseAskLifecycleLog({ text }).events).toHaveLength(2);
  });

  it("reads a line that is not UTF-8 as an unreadable line, never as repaired text", async () => {
    const fake = inMemoryAskLedgers();
    fake.asks.store.lines.push({
      importLineNumber: null,
      importSource: null,
      line: Buffer.from([0x7b, 0xe2, 0x82]),
      recordedAt: new Date("2026-12-01T00:00:00.000Z"),
      seq: 1,
      stream: "",
      uniqueKey: undefined,
    });

    const text = (await fake.ledgers.asks.readAll({ home: HOME }))._unsafeUnwrap();

    expect(text).toBe(`${UNDECODABLE_LINE_TEXT}\n`);
    expect(parseAskLifecycleLog({ text }).unreadable).toEqual([1]);
  });
});

describe("readAskContext", () => {
  it("reads the lifecycle and both ignore registries together", async () => {
    const { ledgers } = inMemoryAskLedgers({ seedAsks: [askLifecycleEventLine({ event: FIRST })] });

    const context = (await readAskContext({ askLedgers: ledgers, home: HOME }))._unsafeUnwrap();

    expect(context.events).toHaveLength(1);
    expect(context.ignoredAsks.size).toBe(0);
    expect(context.ignoredConversations.size).toBe(0);
  });

  it("refuses with the first ledger that cannot be reached, never judging on what is left", async () => {
    const fake = inMemoryAskLedgers({ seedAsks: [askLifecycleEventLine({ event: FIRST })] });
    fake.ignoredConversations.failNext({ code: "storeUnavailable" });

    const context = await readAskContext({ askLedgers: fake.ledgers, home: HOME });

    expect(context._unsafeUnwrapErr()).toMatchObject({
      code: "ASK_LEDGER_STORE_UNAVAILABLE",
      ledger: "slack-ignored-conversations",
    });
  });
});
