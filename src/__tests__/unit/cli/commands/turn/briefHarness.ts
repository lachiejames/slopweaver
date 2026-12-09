/**
 * `turn brief`'s real body (`runTurnBriefWith`) over in-memory ports, one set per throwaway home — so a case seeds
 * the ask ledger and runs the verb against the very same rows, and reaches no store.
 */
import { runTurnBriefWith } from "../../../../../cli/commands/turn/brief.js";
import type { OwnerDirectivePort } from "../../../../../judgement/ownerDirectivePort.js";
import { unwrap } from "../../../../../lib/result.js";
import type { AppendableAskLifecycleEvent } from "../../../../../live/ask/lifecycle.js";
import type { SlackAskLedgers } from "../../../../../live/ask/ports.js";
import { appendAskLifecycleEvent } from "../../../../../live/ask/store.js";
import type { WitnessJournalPort } from "../../../../../live/witness/journalStore.js";
import { inMemoryAskLedgers } from "../../../../askLedgersFake.js";
import { ownerJudgementFake } from "../../../../ownerJudgementFixture.js";
import { inMemoryWitnessJournal } from "../../../../witnessJournalFake.js";

/** The ports one home's brief reads. */
interface BriefPorts {
  readonly askLedgers: SlackAskLedgers;
  readonly witnessJournal: WitnessJournalPort;
}

const portsByHome = new Map<string, BriefPorts>();

/**
 * The in-memory ports standing in for `home`'s store, minted on first use.
 *
 * @param home the throwaway home
 * @returns its ports
 */
export function briefPortsOf({ home }: { home: string }): BriefPorts {
  const known = portsByHome.get(home);
  if (known !== undefined) {
    return known;
  }
  const fresh = { askLedgers: inMemoryAskLedgers().ledgers, witnessJournal: inMemoryWitnessJournal() };
  portsByHome.set(home, fresh);
  return fresh;
}

/**
 * Run `turn brief` over the in-memory ports of the home its own `--home` names, and the owner-judgement fake the case
 * hands it — an empty authority when it hands none.
 *
 * @param argv the full argv; it must name `--home`
 * @param ownerJudgement the owner-directive door
 * @returns the exit code
 */
export function briefIn({
  argv,
  ownerJudgement = ownerJudgementFake().port,
}: {
  argv: readonly string[];
  ownerJudgement?: OwnerDirectivePort;
}): Promise<number> {
  const home = argv[argv.indexOf("--home") + 1]!;
  return runTurnBriefWith({ argv, ownerJudgement, ...briefPortsOf({ home }) });
}

/**
 * Append one lifecycle event to `home`'s in-memory ask ledger, as the listener would have.
 *
 * @param home the throwaway home
 */
export async function appendIn({ event, home }: { event: AppendableAskLifecycleEvent; home: string }): Promise<void> {
  unwrap(await appendAskLifecycleEvent({ asks: briefPortsOf({ home }).askLedgers.asks, event, home }));
}
