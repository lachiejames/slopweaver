/**
 * Which verb opens the orb messenger's typed conversation, and what its answer means — the pure half of
 * `app/api/talk/typed/route.ts`, so the choice and every reading of it are tested over literal outputs.
 *
 * - **The owner's page asks `talk messenger --json`**, which picks the arm: the ChatGPT plan's composition, exactly
 *   as `talk offer --typed` prints it, or a Claude card the desktop app seated or reused, with the reason the plan
 *   was passed over.
 * - **The desktop test instance's page keeps `talk offer --typed --json --test-instance e2e`** and never asks
 *   `talk messenger`: a test open must never seat or reuse a card of the owner's.
 */
import { type MessengerOpen, messengerOpenOf } from "./claudeConversationWire";
import type { SpawnOutcome } from "./spawnVerb";
import type { ConversationInstance } from "./talkArbiter";
import { typedOfferArgvOf } from "./talkOffer";
import { type PlanComposition, planCompositionOf, planCompositionOfReport } from "./talkPlanProtocol";

/** The verb a typed open asks, by whose page it is. */
export interface TypedOpenAsk {
  /** `messenger` reads `talk messenger`'s answer; `offer` reads `talk offer --typed`'s. */
  readonly via: "messenger" | "offer";
  readonly argv: readonly string[];
}

/** What a typed open may go ahead with. */
export type TypedArm =
  | { readonly kind: "chatgpt"; readonly composition: PlanComposition }
  | { readonly kind: "claude"; readonly claude: Extract<MessengerOpen, { arm: "claude" }> }
  | { readonly kind: "refused"; readonly reason: string };

/**
 * The verb a typed open asks.
 *
 * @param instance the owner's page, or the desktop test instance's
 * @param planHome the home a proof console's test calls route their paying plan from (`consoleTalkPlanHome`), never
 *   passed on by the owner's page
 * @returns which verb, and its argv after `slopweaver`
 */
export function typedOpenAskOf({
  instance,
  planHome,
}: {
  instance: ConversationInstance;
  planHome: string | undefined;
}): TypedOpenAsk {
  if (instance === "e2e") {
    return { argv: typedOfferArgvOf({ instance, planHome }), via: "offer" };
  }
  return { argv: ["talk", "messenger", "--json"], via: "messenger" };
}

/**
 * What the verb's run means for the open. `talk messenger` prints its own refusal on stdout as it exits 1, so its
 * stdout is read whatever the exit; only an arm it picked on a clean exit goes ahead.
 *
 * @param via which verb ran
 * @param ran how it ended
 * @returns the arm to open, or the sentence the page shows
 */
export function typedArmOf({ via, ran }: { via: TypedOpenAsk["via"]; ran: SpawnOutcome }): TypedArm {
  if (via === "offer") {
    if (!ran.ok) {
      return { kind: "refused", reason: `the conversation was never put to the ChatGPT plan: ${ran.notMeasured}` };
    }
    return armOfComposition({ read: planCompositionOf({ out: ran.out }) });
  }
  const read = messengerOpenOf({ out: ran.out });
  if (read.isErr()) {
    let why = read.error.message;
    if (!ran.ok) {
      why = ran.notMeasured;
    }
    return { kind: "refused", reason: `the Messenger was never opened: ${why}` };
  }
  const open = read.value;
  if (open.arm === "refused") {
    return { kind: "refused", reason: `the Messenger was never opened: ${open.message}` };
  }
  if (!ran.ok) {
    return { kind: "refused", reason: `the Messenger was never opened: ${ran.notMeasured}` };
  }
  if (open.arm === "chatgpt") {
    return armOfComposition({ read: planCompositionOfReport({ report: open.offer }) });
  }
  return { claude: open, kind: "claude" };
}

/**
 * A plan composition read, as an arm.
 *
 * @param read the composition, or why there is none
 * @returns the ChatGPT arm, or the refusal
 */
function armOfComposition({
  read,
}: {
  read: { readonly composition: PlanComposition } | { readonly refused: string };
}): TypedArm {
  if ("refused" in read) {
    return { kind: "refused", reason: `the conversation was never put to the ChatGPT plan: ${read.refused}` };
  }
  return { composition: read.composition, kind: "chatgpt" };
}
