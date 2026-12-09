/**
 * `turn brief`'s reads of the ask's other state, over a throwaway home and in-memory ledgers: a fresh home has no
 * other asks and reads as a tag, a `helped` row naming this message reads as unprompted while one naming a sibling
 * does not, and a `stood-down` row anywhere in the thread reads as stood down while one in another thread does not.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap } from "#lib/result.js";
import { otherActiveAsksFor, witnessAskContextFor } from "../../../../../cli/commands/turn/briefAskContext.js";
import type { BriefTarget } from "../../../../../cli/commands/turn/briefTarget.js";
import type { WitnessJournalPort } from "../../../../../live/witness/journalStore.js";
import { type WitnessKey, witnessIdOf } from "../../../../../live/witness/types.js";
import { inMemoryAskLedgers } from "../../../../askLedgersFake.js";
import { inMemoryWitnessJournal } from "../../../../witnessJournalFake.js";

const TARGET: BriefTarget = {
  channel: "C0SYN000002",
  messageTs: "1790728680.000100",
  surface: "channel",
  text: "anything I can do to assist?",
  threadTs: "1790662224.935389",
  userId: "U0SYNTEAMMATE",
};

let home: string;
let witnessJournal: WitnessJournalPort;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "brief-ask-context-"));
  witnessJournal = inMemoryWitnessJournal();
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Journal a terminal row for one message of the target's thread (or of another thread). */
async function journal({
  messageTs,
  outcome,
  threadTs = TARGET.threadTs,
}: {
  messageTs: string;
  outcome: "helped" | "stood-down";
  threadTs?: string;
}): Promise<void> {
  const key: WitnessKey = { channel: TARGET.channel, messageTs, threadTs };
  unwrap(
    await witnessJournal.append({
      event: {
        ...key,
        kind: "settled",
        outcome,
        ...(outcome === "stood-down" ? { why: "told it was in the way" } : {}),
        schemaVersion: 1,
        tsIso: "2026-09-30T00:39:00.000Z",
        witnessId: witnessIdOf({ key }),
      },
      home,
    }),
  );
}

/** The witness context the brief reads for {@link TARGET}. */
function contextNow(): ReturnType<typeof witnessAskContextFor> {
  return witnessAskContextFor({ home, target: TARGET, witnessJournal });
}

describe("otherActiveAsksFor", () => {
  it("is empty on a fresh home", async () => {
    const askLedgers = inMemoryAskLedgers().ledgers;
    expect(unwrap(await otherActiveAsksFor({ askLedgers, home, target: TARGET }))).toEqual([]);
  });
});

describe("witnessAskContextFor", () => {
  it("reads as a tag in a thread that never stood down on a fresh home", async () => {
    expect(await contextNow()).toEqual({ stoodDown: false, unprompted: false });
  });

  it("reads as unprompted when a helped row names this message", async () => {
    await journal({ messageTs: TARGET.messageTs, outcome: "helped" });
    expect(await contextNow()).toEqual({ stoodDown: false, unprompted: true });
  });

  it("reads as a tag when the helped row names a sibling message", async () => {
    await journal({ messageTs: "1790728699.000100", outcome: "helped" });
    expect((await contextNow()).unprompted).toBe(false);
  });

  it("reads as stood down when any message of this thread stood the bot down", async () => {
    await journal({ messageTs: "1790728600.000100", outcome: "stood-down" });
    expect(await contextNow()).toEqual({ stoodDown: true, unprompted: false });
  });

  it("does not read a stand-down in another thread", async () => {
    await journal({ messageTs: "1790728600.000100", outcome: "stood-down", threadTs: "1790000000.000100" });
    expect((await contextNow()).stoodDown).toBe(false);
  });
});
