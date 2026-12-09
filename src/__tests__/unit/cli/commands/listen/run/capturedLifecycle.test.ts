/** `withCapturedLifecycle` journals a captured ask before the wrapped handler runs, and never blocks it. */
import { describe, expect, it } from "vitest";

import { withCapturedLifecycle } from "../../../../../../cli/commands/listen/run.js";
import type { Mention } from "../../../../../../live/listen/mention.js";
import { inMemoryAskLedgers } from "../../../../../askLedgersFake.js";

describe("withCapturedLifecycle", () => {
  const MENTION: Mention = {
    channel: "C_BOT",
    messageTs: "1785114398.557099",
    surface: "channel",
    text: "what are my open PRs?",
    threadTs: "1785114000.000100",
    userId: "U_ASKER",
  };
  const HOME = "/synthetic/home";

  it("appends a captured event carrying this exact ask's identity, before the wrapped handler runs", async () => {
    const { ledgers } = inMemoryAskLedgers();
    let logAtHandlerTime = "";
    await withCapturedLifecycle({
      deps: { askLedgers: ledgers, home: HOME, log: () => {} },
      handler: async () => {
        logAtHandlerTime = (await ledgers.asks.readAll({ home: HOME }))._unsafeUnwrap();
      },
    })(MENTION);
    // Read INSIDE the wrapped handler, not after — proving the append landed before the handler ran, not
    // merely before this assertion.
    expect(logAtHandlerTime.trim().length).toBeGreaterThan(0);
    const logged = JSON.parse(logAtHandlerTime.trim());
    expect(logged.kind).toBe("captured");
    expect(logged.channel).toBe("C_BOT");
    expect(logged.messageTs).toBe("1785114398.557099");
    expect(logged.userId).toBe("U_ASKER");
    expect(logged.surface).toBe("channel");
  });

  it("still calls the handler when the ledger refuses the append — an outage must not block capture", async () => {
    const fake = inMemoryAskLedgers();
    fake.asks.failNext({ code: "storeUnavailable" });
    const lines: string[] = [];
    let handled = 0;
    await withCapturedLifecycle({
      deps: { askLedgers: fake.ledgers, home: HOME, log: ({ line }) => lines.push(line) },
      handler: async () => {
        handled++;
      },
    })(MENTION);
    expect(handled).toBe(1);
    expect(lines[0]).toContain("could not append the captured ask-lifecycle event");
    expect(lines[0]).toContain("the slack-asks ledger's store could not be opened");
  });
});
