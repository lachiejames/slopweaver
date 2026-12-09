/**
 * Settling every already-captured, unresolved ask a newly-suppressed conversation currently has, the lifecycle read
 * off an in-memory ask ledger. A temp home has no Slack bot token, so every case here exercises the SELECTION logic (which asks in the channel are
 * unresolved) through the "no token configured" report path, rather than a live Slack call — the same
 * boundary `ignore.test.ts` uses for the exact-ask sibling.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { settleIgnoredConversationIndicators } from "../../../../../cli/commands/turn/ignoreConversationIndicators.js";
import { unwrap } from "../../../../../lib/result.js";
import type { AppendableAskLifecycleEvent } from "../../../../../live/ask/lifecycle.js";
import type { AskLifecyclePort } from "../../../../../live/ask/ports.js";
import { appendAskLifecycleEvent } from "../../../../../live/ask/store.js";
import { inMemoryAskLedgers } from "../../../../askLedgersFake.js";

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A throwaway home and the in-memory ask ledger standing in for its store. */
function tempWorld(): { home: string; asks: AskLifecyclePort } {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-ignore-conversation-indicators-"));
  fixtureDirs.push(dir);
  return { asks: inMemoryAskLedgers().ledgers.asks, home: dir };
}

/** Append one lifecycle event to the ledger. */
async function appendIn({
  asks,
  event,
  home,
}: {
  asks: AskLifecyclePort;
  event: AppendableAskLifecycleEvent;
  home: string;
}): Promise<void> {
  unwrap(await appendAskLifecycleEvent({ asks, event, home }));
}

function capturedEvent({ channel, messageTs }: { channel: string; messageTs: string }): AppendableAskLifecycleEvent {
  return {
    channel,
    kind: "captured",
    messageTs,
    surface: "channel",
    threadTs: messageTs,
    tsIso: "2026-08-31T22:00:00.000Z",
    userId: "U_ASKER",
  };
}

function answeredEvent({ channel, messageTs }: { channel: string; messageTs: string }): AppendableAskLifecycleEvent {
  return {
    answerTs: `${messageTs}9`,
    channel,
    kind: "answered",
    messageTs,
    threadTs: messageTs,
    tsIso: "2026-08-31T22:05:00.000Z",
  };
}

describe("settleIgnoredConversationIndicators", () => {
  it("reports nothing when the channel has no ask-lifecycle entries at all", async () => {
    const { asks, home } = tempWorld();
    const reports: string[] = [];

    await settleIgnoredConversationIndicators({
      channel: "C1",
      asks,
      home,
      reason: "every tag here is ignorable",
      report: ({ failure }) => reports.push(failure),
    });

    expect(reports).toEqual([]);
  });

  it("reports nothing when every ask in the channel already reached a terminal event", async () => {
    const { asks, home } = tempWorld();
    await appendIn({ asks, event: capturedEvent({ channel: "C1", messageTs: "1.1" }), home });
    await appendIn({ asks, event: answeredEvent({ channel: "C1", messageTs: "1.1" }), home });
    const reports: string[] = [];

    await settleIgnoredConversationIndicators({
      channel: "C1",
      asks,
      home,
      reason: "every tag here is ignorable",
      report: ({ failure }) => reports.push(failure),
    });

    expect(reports).toEqual([]);
  });

  it("reports one no-token failure per unresolved ask this channel currently has", async () => {
    const { asks, home } = tempWorld();
    await appendIn({ asks, event: capturedEvent({ channel: "C1", messageTs: "1.1" }), home });
    await appendIn({ asks, event: capturedEvent({ channel: "C1", messageTs: "1.2" }), home });
    const reports: string[] = [];

    await settleIgnoredConversationIndicators({
      channel: "C1",
      env: {},
      asks,
      home,
      reason: "every tag here is ignorable",
      report: ({ failure }) => reports.push(failure),
    });

    expect(reports).toEqual(["could not settle 2 already-captured ask(s) — no Slack bot token is configured"]);
  });

  it("never counts an unresolved ask in a DIFFERENT channel", async () => {
    const { asks, home } = tempWorld();
    await appendIn({ asks, event: capturedEvent({ channel: "C_OTHER", messageTs: "1.1" }), home });
    const reports: string[] = [];

    await settleIgnoredConversationIndicators({
      channel: "C1",
      asks,
      home,
      reason: "every tag here is ignorable",
      report: ({ failure }) => reports.push(failure),
    });

    expect(reports).toEqual([]);
  });
});
