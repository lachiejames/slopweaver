/**
 * The ask-lifecycle ledger's store edge: append one event, read the log back, ensure `captured` at most once — over the
 * real port and the in-memory ledger, with the retired `asks.jsonl` imported once from a throwaway home.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { AskLedgerErrors } from "../../../../live/ask/errors.js";
import { type AskLifecycleEvent, type CapturedEvent, parseAskLifecycleLog } from "../../../../live/ask/lifecycle.js";
import {
  appendAskLifecycleEvent,
  capturedAskFor,
  ensureCapturedAskLifecycle,
  readAskLifecycleText,
  startedRefForAsk,
} from "../../../../live/ask/store.js";
import { inMemoryAskLedgers } from "../../../askLedgersFake.js";

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A throwaway home that is removed after the test. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-asks-"));
  fixtureDirs.push(home);
  return home;
}

/** Write the retired log under a home, as an install from before the move had it. */
function writeRetiredLog({ home, text }: { home: string; text: string }): void {
  const path = join(home, "live", "slack", "asks.jsonl");
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
}

const CAPTURED: CapturedEvent = {
  channel: "C1",
  kind: "captured",
  messageTs: "1785000000.000100",
  surface: "channel",
  threadTs: "1785000000.000100",
  tsIso: "2026-08-05T13:26:00.000Z",
  userId: "U1",
};

describe("appendAskLifecycleEvent / readAskLifecycleText", () => {
  it("stores one line and reads it back as the text the retired file held", async () => {
    const home = freshHome();
    const { ledgers } = inMemoryAskLedgers();

    await appendAskLifecycleEvent({ asks: ledgers.asks, event: CAPTURED, home });

    const text = await readAskLifecycleText({ asks: ledgers.asks, home });
    expect(text._unsafeUnwrap()).toBe(`${JSON.stringify({ ...CAPTURED, schemaVersion: 1 })}\n`);
  });

  it("appends rather than overwrites — one line per call, in call order", async () => {
    const home = freshHome();
    const { ledgers } = inMemoryAskLedgers();
    const triaged = { ...CAPTURED, kind: "triaged-no-response" as const, reason: "already resolved elsewhere" };

    await appendAskLifecycleEvent({ asks: ledgers.asks, event: CAPTURED, home });
    await appendAskLifecycleEvent({ asks: ledgers.asks, event: triaged, home });

    const text = await readAskLifecycleText({ asks: ledgers.asks, home });
    expect(text._unsafeUnwrap()).toBe(
      `${JSON.stringify({ ...CAPTURED, schemaVersion: 1 })}\n${JSON.stringify({ ...triaged, schemaVersion: 1 })}\n`,
    );
  });

  it("reads a home that never captured an ask as the empty string", async () => {
    const { ledgers } = inMemoryAskLedgers();

    const text = await readAskLifecycleText({ asks: ledgers.asks, home: freshHome() });

    expect(text._unsafeUnwrap()).toBe("");
  });

  it("imports the retired file once, line for line, and never reads it again", async () => {
    const home = freshHome();
    const existing = { ...CAPTURED, channel: "C_EXISTING" };
    writeRetiredLog({ home, text: `${JSON.stringify({ schemaVersion: 1, ...existing })}\n` });
    const { ledgers } = inMemoryAskLedgers();

    const first = await readAskLifecycleText({ asks: ledgers.asks, home });
    writeRetiredLog({ home, text: `${JSON.stringify({ schemaVersion: 1, ...CAPTURED })}\n` });
    const second = await readAskLifecycleText({ asks: ledgers.asks, home });

    expect(parseAskLifecycleLog({ text: first._unsafeUnwrap() }).events).toEqual([existing]);
    expect(second._unsafeUnwrap()).toBe(first._unsafeUnwrap());
  });

  it("refuses an unreachable store, naming it, and never reads the retired file instead", async () => {
    const home = freshHome();
    writeRetiredLog({ home, text: `${JSON.stringify({ schemaVersion: 1, ...CAPTURED })}\n` });
    const fake = inMemoryAskLedgers();
    fake.asks.failNext({ code: "storeUnavailable" });

    const text = await readAskLifecycleText({ asks: fake.ledgers.asks, home });

    expect(text._unsafeUnwrapErr().code).toBe("ASK_LEDGER_STORE_UNAVAILABLE");
    expect(text._unsafeUnwrapErr()).toEqual(
      AskLedgerErrors.storeUnavailable({
        doing: "be opened",
        ledger: "slack-asks",
        reason: "connect ECONNREFUSED 127.0.0.1:54322 (a ledger fake outage)",
      }),
    );
    expect(fake.asks.store.opened).toBe(0);
  });
});

describe("ensureCapturedAskLifecycle", () => {
  it("appends the captured event once and reports it created", async () => {
    const home = freshHome();
    const { ledgers } = inMemoryAskLedgers();

    const ensured = await ensureCapturedAskLifecycle({
      askIdentity: CAPTURED,
      asks: ledgers.asks,
      home,
      surface: "channel",
      text: "what is up",
      userId: "U1",
    });

    expect(ensured._unsafeUnwrap()).toEqual({ created: true });
    const text = (await readAskLifecycleText({ asks: ledgers.asks, home }))._unsafeUnwrap();
    expect(parseAskLifecycleLog({ text }).events.map((event) => event.kind)).toEqual(["captured"]);
  });

  it("is a no-op for an ask an earlier entrance captured, including one only the retired file held", async () => {
    const home = freshHome();
    writeRetiredLog({ home, text: `${JSON.stringify({ schemaVersion: 1, ...CAPTURED })}\n` });
    const { ledgers } = inMemoryAskLedgers();

    const ensured = await ensureCapturedAskLifecycle({
      askIdentity: CAPTURED,
      asks: ledgers.asks,
      home,
      surface: "channel",
      userId: "U1",
    });

    expect(ensured._unsafeUnwrap()).toEqual({ created: false });
    const text = (await readAskLifecycleText({ asks: ledgers.asks, home }))._unsafeUnwrap();
    expect(parseAskLifecycleLog({ text }).events).toHaveLength(1);
  });

  it("closes the race: a second ensure for the same ask appends nothing", async () => {
    const home = freshHome();
    const { ledgers } = inMemoryAskLedgers();
    const request = { askIdentity: CAPTURED, asks: ledgers.asks, home, surface: "channel" as const, userId: "U1" };

    const [first, second] = await Promise.all([
      ensureCapturedAskLifecycle(request),
      ensureCapturedAskLifecycle(request),
    ]);

    expect(
      [first._unsafeUnwrap().created, second._unsafeUnwrap().created].toSorted((a, b) => Number(a) - Number(b)),
    ).toEqual([false, true]);
    const text = (await readAskLifecycleText({ asks: ledgers.asks, home }))._unsafeUnwrap();
    expect(parseAskLifecycleLog({ text }).events).toHaveLength(1);
  });
});

describe("startedRefForAsk", () => {
  it("recovers the checklist ref once a checklist-posted event was appended for this exact ask", async () => {
    const home = freshHome();
    const { ledgers } = inMemoryAskLedgers();
    const posted: AskLifecycleEvent = {
      ...CAPTURED,
      kind: "checklist-posted",
      turnId: "turn-1",
      workingTs: "1785000000.000900",
    };
    await appendAskLifecycleEvent({ asks: ledgers.asks, event: CAPTURED, home });
    await appendAskLifecycleEvent({ asks: ledgers.asks, event: posted, home });

    const ref = await startedRefForAsk({ askIdentity: CAPTURED, asks: ledgers.asks, home });

    expect(ref._unsafeUnwrap()).toEqual({ turnId: "turn-1", workingTs: "1785000000.000900" });
  });

  it("is undefined when no checklist-posted event was ever appended for this ask", async () => {
    const home = freshHome();
    const { ledgers } = inMemoryAskLedgers();
    await appendAskLifecycleEvent({ asks: ledgers.asks, event: CAPTURED, home });

    const ref = await startedRefForAsk({ askIdentity: CAPTURED, asks: ledgers.asks, home });

    expect(ref._unsafeUnwrap()).toBe(undefined);
  });

  it("is undefined against a home that has never captured an ask", async () => {
    const { ledgers } = inMemoryAskLedgers();

    const ref = await startedRefForAsk({ askIdentity: CAPTURED, asks: ledgers.asks, home: freshHome() });

    expect(ref._unsafeUnwrap()).toBe(undefined);
  });
});

describe("capturedAskFor", () => {
  it("folds the ledger to the one ask's entry", async () => {
    const home = freshHome();
    const { ledgers } = inMemoryAskLedgers();
    await appendAskLifecycleEvent({ asks: ledgers.asks, event: CAPTURED, home });

    const found = await capturedAskFor({ asks: ledgers.asks, channel: "C1", home, messageTs: CAPTURED.messageTs });

    expect(found._unsafeUnwrap()?.userId).toBe("U1");
  });

  it("refuses an unreachable store rather than answering that the ask was never captured", async () => {
    const fake = inMemoryAskLedgers();
    fake.asks.failNext({ code: "storeUnavailable" });

    const found = await capturedAskFor({
      asks: fake.ledgers.asks,
      channel: "C1",
      home: freshHome(),
      messageTs: CAPTURED.messageTs,
    });

    expect(found._unsafeUnwrapErr().code).toBe("ASK_LEDGER_STORE_UNAVAILABLE");
  });
});
