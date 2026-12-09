import { describe, expect, it } from "vitest";

import { withChecklistPostedLifecycle } from "../../../../../../cli/commands/listen/run.js";
import type { Mention } from "../../../../../../live/listen/mention.js";
import { inMemoryAskLedgers } from "../../../../../askLedgersFake.js";

/**
 * The durable half of the checklist-freeze fix: `turn brief` can only recover a `started` ref it never
 * received on the command line if SOMETHING durably recorded it first. This is that something.
 */
describe("withChecklistPostedLifecycle", () => {
  const WITH_STARTED: Mention = {
    channel: "C_BOT",
    messageTs: "1785114398.557099",
    started: { turnId: "turn-1", workingTs: "1785114398.000900" },
    surface: "channel",
    text: "what are my open PRs?",
    threadTs: "1785114000.000100",
    userId: "U_ASKER",
  };
  const WITHOUT_STARTED: Mention = {
    channel: "C_BOT",
    messageTs: "1785114398.557099",
    surface: "channel",
    text: "what are my open PRs?",
    threadTs: "1785114000.000100",
    userId: "U_ASKER",
  };
  const HOME = "/synthetic/home";

  it("appends a checklist-posted event carrying the turnId/workingTs, before the wrapped handler runs", async () => {
    const { ledgers } = inMemoryAskLedgers();
    let logAtHandlerTime = "";
    await withChecklistPostedLifecycle({
      deps: { askLedgers: ledgers, home: HOME, log: () => {} },
      handler: async () => {
        logAtHandlerTime = (await ledgers.asks.readAll({ home: HOME }))._unsafeUnwrap();
      },
    })(WITH_STARTED);

    const logged = JSON.parse(logAtHandlerTime.trim());
    expect(logged.kind).toBe("checklist-posted");
    expect(logged.channel).toBe("C_BOT");
    expect(logged.messageTs).toBe("1785114398.557099");
    expect(logged.turnId).toBe("turn-1");
    expect(logged.workingTs).toBe("1785114398.000900");
  });

  it("appends nothing when the checklist was never posted — no `started` to record", async () => {
    const { ledgers } = inMemoryAskLedgers();
    let handled = 0;
    await withChecklistPostedLifecycle({
      deps: { askLedgers: ledgers, home: HOME, log: () => {} },
      handler: async () => {
        handled++;
      },
    })(WITHOUT_STARTED);

    expect(handled).toBe(1);
    expect((await ledgers.asks.readAll({ home: HOME }))._unsafeUnwrap()).toBe("");
  });

  it("still calls the handler when the ledger refuses the append — an outage must not block the turn", async () => {
    const fake = inMemoryAskLedgers();
    fake.asks.failNext({ code: "storeUnavailable" });
    const lines: string[] = [];
    let handled = 0;
    await withChecklistPostedLifecycle({
      deps: { askLedgers: fake.ledgers, home: HOME, log: ({ line }) => lines.push(line) },
      handler: async () => {
        handled++;
      },
    })(WITH_STARTED);

    expect(handled).toBe(1);
    expect(lines[0]).toContain("could not append the checklist-posted ask-lifecycle event");
  });
});
