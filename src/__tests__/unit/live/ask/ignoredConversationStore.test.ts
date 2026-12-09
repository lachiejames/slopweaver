/**
 * The permanent conversation-ignore registry's store edge, over the real port and the in-memory
 * `slack-ignored-conversations` ledger. The channel-keyed sibling of `ignoreStore.test.ts`.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import type { IgnoredConversation } from "../../../../live/ask/ignoredConversation.js";
import {
  appendIgnoredConversation,
  currentlyIgnoredConversations,
  readIgnoredConversationsText,
} from "../../../../live/ask/ignoredConversationStore.js";
import { inMemoryAskLedgers } from "../../../askLedgersFake.js";

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

function tempHome(): string {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-ignore-conversation-"));
  fixtureDirs.push(dir);
  return dir;
}

const ENTRY: IgnoredConversation = {
  channel: "D0SYN000001",
  ignoredAtIso: "2026-08-31T22:40:00.000Z",
  kind: "ignore",
  reason: "the owner said every tag in their own DM is ignorable",
  schemaVersion: 1,
};

describe("appendIgnoredConversation / readIgnoredConversationsText", () => {
  it("stores one line per entry and reads them back in call order", async () => {
    const home = tempHome();
    const { ledgers } = inMemoryAskLedgers();
    const second: IgnoredConversation = { ...ENTRY, channel: "C_OTHER" };

    await appendIgnoredConversation({ entry: ENTRY, home, ignoredConversations: ledgers.ignoredConversations });
    await appendIgnoredConversation({ entry: second, home, ignoredConversations: ledgers.ignoredConversations });

    const text = await readIgnoredConversationsText({ home, ignoredConversations: ledgers.ignoredConversations });
    expect(text._unsafeUnwrap()).toBe(`${JSON.stringify(ENTRY)}\n${JSON.stringify(second)}\n`);
  });

  it("reads a registry nobody ever wrote as the empty string", async () => {
    const { ledgers } = inMemoryAskLedgers();

    const text = await readIgnoredConversationsText({
      home: tempHome(),
      ignoredConversations: ledgers.ignoredConversations,
    });

    expect(text._unsafeUnwrap()).toBe("");
  });
});

describe("currentlyIgnoredConversations", () => {
  it("finds an entry an earlier process wrote — nothing is cached across the call", async () => {
    const home = tempHome();
    const { ledgers } = inMemoryAskLedgers();
    await appendIgnoredConversation({ entry: ENTRY, home, ignoredConversations: ledgers.ignoredConversations });

    const ignored = await currentlyIgnoredConversations({ home, ignoredConversations: ledgers.ignoredConversations });

    expect(ignored._unsafeUnwrap().get(ENTRY.channel)).toEqual(ENTRY);
  });

  it("reads an empty registry as an empty map", async () => {
    const { ledgers } = inMemoryAskLedgers();

    const ignored = await currentlyIgnoredConversations({
      home: tempHome(),
      ignoredConversations: ledgers.ignoredConversations,
    });

    expect(ignored._unsafeUnwrap().size).toBe(0);
  });

  it("imports the retired file once and ignores a later change to it", async () => {
    const home = tempHome();
    const path = join(home, "live", "slack", "ignored-conversations.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(ENTRY)}\n`, "utf8");
    const { ledgers } = inMemoryAskLedgers();

    const first = await currentlyIgnoredConversations({ home, ignoredConversations: ledgers.ignoredConversations });
    writeFileSync(path, `${JSON.stringify({ ...ENTRY, channel: "C_LATER" })}\n`, "utf8");
    const second = await currentlyIgnoredConversations({ home, ignoredConversations: ledgers.ignoredConversations });

    expect([...first._unsafeUnwrap().keys()]).toEqual([ENTRY.channel]);
    expect([...second._unsafeUnwrap().keys()]).toEqual([ENTRY.channel]);
  });

  it("refuses an outage instead of reading an empty registry, and never reads the retired file", async () => {
    const home = tempHome();
    const path = join(home, "live", "slack", "ignored-conversations.jsonl");
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, `${JSON.stringify(ENTRY)}\n`, "utf8");
    const fake = inMemoryAskLedgers();
    fake.ignoredConversations.failNext({ code: "storeUnavailable" });

    const ignored = await currentlyIgnoredConversations({
      home,
      ignoredConversations: fake.ledgers.ignoredConversations,
    });

    expect(ignored._unsafeUnwrapErr().code).toBe("ASK_LEDGER_STORE_UNAVAILABLE");
    expect(fake.ignoredConversations.store.opened).toBe(0);
  });
});
