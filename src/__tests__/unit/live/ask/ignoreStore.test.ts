/**
 * The permanent ignore registry's store edge, over the real port and the in-memory `slack-ignored-asks` ledger: an entry
 * appended is durable, the retired file is imported once, and an outage refuses rather than un-ignoring every ask.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { type IgnoredAsk, ignoredAskKey } from "../../../../live/ask/ignore.js";
import { appendIgnoredAsk, currentlyIgnoredAsks, readIgnoredAsksText } from "../../../../live/ask/ignoreStore.js";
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
  const home = mkdtempSync(join(tmpdir(), "slopweaver-ignore-"));
  fixtureDirs.push(home);
  return home;
}

const ENTRY: IgnoredAsk = {
  channel: "C1",
  ignoredAtIso: "2026-08-12T00:00:00.000Z",
  messageTs: "1785000000.000100",
  reason: "the owner said this thread is closed",
  schemaVersion: 1,
};

describe("appendIgnoredAsk / readIgnoredAsksText", () => {
  it("stores one line per entry and reads them back in call order", async () => {
    const home = freshHome();
    const { ledgers } = inMemoryAskLedgers();
    const second: IgnoredAsk = { ...ENTRY, messageTs: "2" };

    await appendIgnoredAsk({ entry: ENTRY, home, ignoredAsks: ledgers.ignoredAsks });
    await appendIgnoredAsk({ entry: second, home, ignoredAsks: ledgers.ignoredAsks });

    const text = await readIgnoredAsksText({ home, ignoredAsks: ledgers.ignoredAsks });
    expect(text._unsafeUnwrap()).toBe(`${JSON.stringify(ENTRY)}\n${JSON.stringify(second)}\n`);
  });

  it("reads a registry nobody ever wrote as the empty string", async () => {
    const { ledgers } = inMemoryAskLedgers();

    const text = await readIgnoredAsksText({ home: freshHome(), ignoredAsks: ledgers.ignoredAsks });

    expect(text._unsafeUnwrap()).toBe("");
  });

  it("imports the retired file once and ignores a later change to it", async () => {
    const home = freshHome();
    const path = join(home, "live", "slack", "ignored-asks.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(ENTRY)}\n`, "utf8");
    const { ledgers } = inMemoryAskLedgers();

    const first = await currentlyIgnoredAsks({ home, ignoredAsks: ledgers.ignoredAsks });
    writeFileSync(path, `${JSON.stringify({ ...ENTRY, messageTs: "9" })}\n`, "utf8");
    const second = await currentlyIgnoredAsks({ home, ignoredAsks: ledgers.ignoredAsks });

    expect([...first._unsafeUnwrap().keys()]).toEqual([ignoredAskKey({ askIdentity: ENTRY })]);
    expect([...second._unsafeUnwrap().keys()]).toEqual([ignoredAskKey({ askIdentity: ENTRY })]);
  });

  it("refuses an outage instead of reading an empty registry, and never reads the retired file", async () => {
    const home = freshHome();
    const path = join(home, "live", "slack", "ignored-asks.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(ENTRY)}\n`, "utf8");
    const fake = inMemoryAskLedgers();
    fake.ignoredAsks.failNext({ code: "storeUnavailable" });

    const ignored = await currentlyIgnoredAsks({ home, ignoredAsks: fake.ledgers.ignoredAsks });

    expect(ignored._unsafeUnwrapErr().code).toBe("ASK_LEDGER_STORE_UNAVAILABLE");
    expect(fake.ignoredAsks.store.opened).toBe(0);
  });
});
