/*
 * What the `turn answer` test files share: the full v6 brief and its answerable projection, the decision a turn was
 * dispatched under, and the throwaway directories a case mints. Each test file that mints one registers
 * `removeFixtureDirs` with `afterEach`. It moved here when the `turn answer` tests were split by behaviour.
 */
import { rmSync } from "node:fs";

import { runTurnAnswerWith } from "../../../../../../cli/commands/turn/run.js";
import { unwrap } from "../../../../../../lib/result.js";
import type { AskIdentity } from "../../../../../../live/ask/identity.js";
import type { AppendableAskLifecycleEvent } from "../../../../../../live/ask/lifecycle.js";
import { appendAskLifecycleEvent, ensureCapturedAskLifecycle } from "../../../../../../live/ask/store.js";
import { buildTurnRoutingBrief, type TurnRoutingBrief } from "../../../../../../live/turn/brief.js";
import { type AnswerableBrief, answerableProjectionOf } from "../../../../../../live/turn/briefAnswerable.js";
import type { RoutingJudgementInput } from "../../../../../../live/turn/judgement.js";
import type { TurnStores } from "../../../../../../live/turn/ports.js";
import type { RespondDecision } from "../../../../../../live/turn/tier.js";
import { inMemoryTurnStores } from "../../../../../turnStoresFake.js";

/** Every fixture directory these tests have minted, so a test file's `afterEach` can remove them. */
export const fixtureDirs: string[] = [];

/** One set of in-memory stores per throwaway home, so every verb run and every seeded row of one home share rows. */
const storesByHome = new Map<string, TurnStores>();

/**
 * The in-memory stores standing in for one home's store — minted on first use, shared by every later call.
 *
 * @param home the throwaway home
 * @returns that home's stores
 */
export function storesFor({ home }: { home: string }): TurnStores {
  const known = storesByHome.get(home);
  if (known !== undefined) {
    return known;
  }
  const fresh = inMemoryTurnStores({ now: () => new Date("2026-08-13T00:00:00.000Z") }).stores;
  storesByHome.set(home, fresh);
  return fresh;
}

/**
 * Run `turn answer`'s real body over the in-memory stores of the home its own `--home` names; an argv naming no home
 * runs over fresh stores.
 *
 * @param argv the full argv, as the router passes it
 * @returns the exit code
 */
export async function runTurnAnswer(argv: readonly string[]): Promise<number> {
  const at = argv.indexOf("--home");
  const home = at === -1 ? undefined : argv[at + 1];
  const stores = home === undefined ? inMemoryTurnStores({ now: () => new Date() }).stores : storesFor({ home });
  return runTurnAnswerWith({ argv, stores });
}

/**
 * Capture an ask in the home's store, as the listener would have.
 *
 * @param home the throwaway home
 * @param surface where it was asked
 */
export async function captureIn({
  askIdentity,
  home,
  surface,
}: {
  askIdentity: AskIdentity;
  home: string;
  surface: "channel" | "dm";
}): Promise<void> {
  const asks = storesFor({ home }).askLedgers.asks;
  unwrap(await ensureCapturedAskLifecycle({ askIdentity, asks, home, surface, userId: "U0OWNER" }));
}

/**
 * Append one lifecycle event to the home's store.
 *
 * @param home the throwaway home
 */
export async function appendIn({ event, home }: { event: AppendableAskLifecycleEvent; home: string }): Promise<void> {
  unwrap(await appendAskLifecycleEvent({ asks: storesFor({ home }).askLedgers.asks, event, home }));
}

/** Remove every fixture directory minted since the last call; each test file registers it with `afterEach`. */
export function removeFixtureDirs(): void {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
}

const ROUTING_INPUT: RoutingJudgementInput = {
  availableCapabilities: [],
  context: { controlPlane: { ownerAddressingText: "what did we decide?", structuralMetadata: [] }, quotedEvidence: [] },
  execution: { mode: "single-turn", supervisorHost: "claude-code" },
};

/** A well-formed FULL v6 brief, as `turn brief` would have written it. */
export const FULL_BRIEF: TurnRoutingBrief = buildTurnRoutingBrief({
  channel: "C1",
  messageTs: "1.1",
  question: "what did we decide?",
  routingInput: ROUTING_INPUT,
  surface: "channel",
  threadTs: "1.1",
  unavailableCapabilities: [
    {
      availability: { kind: "unavailable", reason: "no connector" },
      command: [],
      coverage: { detail: "n/a", kind: "unknown" },
      effect: "read",
      freshness: { detail: "n/a", kind: "unknown" },
      id: "test",
      owner: "slopweaver",
      sourceClass: "provider",
      terms: ["test"],
      truthMode: "current",
      what: "a test surface",
    },
  ],
  userId: "U_ASKER",
});

/** The answerable projection — what `mentionFromBrief` and the assertions below actually read. */
export const BRIEF: AnswerableBrief = answerableProjectionOf({ brief: FULL_BRIEF });

export const DECISION: RespondDecision = {
  confidence: "high",
  needs: [],
  rationale: "context and judgement alone answer this",
  response: "respond",
  truthMode: "none",
  schemaVersion: 1,
  tier: "inline",
};
