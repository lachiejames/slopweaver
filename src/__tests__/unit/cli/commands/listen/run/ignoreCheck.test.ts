/** `withIgnoreCheck` drops a permanently-ignored ask before the wrapped handler runs, and only that exact ask. */
import { describe, expect, it } from "vitest";

import { withIgnoreCheck } from "../../../../../../cli/commands/listen/run.js";
import { appendIgnoredAsk } from "../../../../../../live/ask/ignoreStore.js";
import type { Mention } from "../../../../../../live/listen/mention.js";
import { inMemoryAskLedgers } from "../../../../../askLedgersFake.js";

describe("withIgnoreCheck", () => {
  const MENTION: Mention = {
    channel: "C_BOT",
    messageTs: "1785114398.557099",
    surface: "channel",
    text: "what are my open PRs?",
    threadTs: "1785114000.000100",
    userId: "U_ASKER",
  };
  const HOME = "/synthetic/home";

  it("drops a permanently-ignored ask before the wrapped handler ever runs", async () => {
    const { ledgers } = inMemoryAskLedgers();
    await appendIgnoredAsk({
      entry: {
        channel: MENTION.channel,
        ignoredAtIso: "2026-08-12T00:00:00.000Z",
        messageTs: MENTION.messageTs,
        reason: "the owner asked not to be bothered about this one again",
        schemaVersion: 1,
      },
      home: HOME,
      ignoredAsks: ledgers.ignoredAsks,
    });
    const lines: string[] = [];
    let handled = 0;
    await withIgnoreCheck({
      deps: { askLedgers: ledgers, home: HOME, log: ({ line }) => lines.push(line) },
      handler: async () => {
        handled++;
      },
    })(MENTION);
    expect(handled).toBe(0);
    expect(lines).toEqual(["dropping a permanently-ignored ask — C_BOT/1785114398.557099"]);
  });

  it("calls the wrapped handler for an ask the registry never named", async () => {
    const { ledgers } = inMemoryAskLedgers();
    let handled = 0;
    await withIgnoreCheck({
      deps: { askLedgers: ledgers, home: HOME, log: () => {} },
      handler: async () => {
        handled++;
      },
    })(MENTION);
    expect(handled).toBe(1);
  });

  it("never confuses one ask for another sharing the same thread but a different messageTs", async () => {
    const { ledgers } = inMemoryAskLedgers();
    await appendIgnoredAsk({
      entry: {
        channel: MENTION.channel,
        ignoredAtIso: "2026-08-12T00:00:00.000Z",
        messageTs: "9999999999.000000",
        reason: "a different ask entirely",
        schemaVersion: 1,
      },
      home: HOME,
      ignoredAsks: ledgers.ignoredAsks,
    });
    let handled = 0;
    await withIgnoreCheck({
      deps: { askLedgers: ledgers, home: HOME, log: () => {} },
      handler: async () => {
        handled++;
      },
    })(MENTION);
    expect(handled).toBe(1);
  });

  it("drops the tag and says so when the registry cannot be read, rather than reading it as empty", async () => {
    const fake = inMemoryAskLedgers();
    fake.ignoredAsks.failNext({ code: "storeUnavailable" });
    const lines: string[] = [];
    let handled = 0;
    await withIgnoreCheck({
      deps: { askLedgers: fake.ledgers, home: HOME, log: ({ line }) => lines.push(line) },
      handler: async () => {
        handled++;
      },
    })(MENTION);
    expect(handled).toBe(0);
    expect(lines[0]).toContain("the ignore registry could not be read");
  });
});
