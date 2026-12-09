/**
 * The in-memory ask ledgers the `session close-done` cases share per fixture home: the case that seeds an ask's
 * lifecycle and the sweep that reads it address the same ledger by the home they were handed. Beside
 * `./closeDoneHarness.ts`, which builds a sweep's deps over {@link asksOf}.
 */
import { unwrap } from "../../../../../lib/result.js";
import type { AppendableAskLifecycleEvent } from "../../../../../live/ask/lifecycle.js";
import type { AskLifecyclePort } from "../../../../../live/ask/ports.js";
import { appendAskLifecycleEvent } from "../../../../../live/ask/store.js";
import { inMemoryAskLedgers } from "../../../../askLedgersFake.js";

const LEDGERS_BY_HOME = new Map<string, ReturnType<typeof inMemoryAskLedgers>>();

/**
 * The in-memory ask ledgers one fixture home shares between the case that seeds them and the sweep that reads them.
 *
 * @returns the ask lifecycle port for that home
 */
export function asksOf({ home: fixtureHome }: { home: string }): AskLifecyclePort {
  const known = LEDGERS_BY_HOME.get(fixtureHome);
  if (known !== undefined) {
    return known.ledgers.asks;
  }
  const fresh = inMemoryAskLedgers();
  LEDGERS_BY_HOME.set(fixtureHome, fresh);
  return fresh.ledgers.asks;
}

/**
 * Append ask-lifecycle events, in order, to the ask ledger this fixture home shares with the sweep that reads it.
 *
 * @param home the fixture home whose shared ledger is written
 * @param events the lifecycle events to append, oldest first
 */
export async function recordAsks({
  home: fixtureHome,
  events,
}: {
  home: string;
  events: readonly AppendableAskLifecycleEvent[];
}): Promise<void> {
  for (const event of events) {
    unwrap(await appendAskLifecycleEvent({ asks: asksOf({ home: fixtureHome }), event, home: fixtureHome }));
  }
}
