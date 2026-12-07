/**
 * `slopweaver talk messenger` — which provider the owner's typed Messenger runs on, decided ONCE, and what it opens
 * with.
 *
 * The Talk seat decision (`decideTalkSeat`) runs exactly once, then `messengerArmOf` (`../../../talk/messengerArm.ts`)
 * reads it:
 *
 * - a routed ChatGPT row is the ChatGPT arm: the offer is composed on that row by `./offerComposition.ts`, the very
 *   composition `talk offer --typed` prints, and printed under `offer`;
 * - every row refused (`SEAT_REFUSED`) or no destination at all (`UNROUTED`) is the Claude arm: the owner's visible
 *   Claude Messenger card is opened or reused in the desktop app (`./messengerCardRun.ts`), and its history so far
 *   printed;
 * - a register that would not read (`REGISTER_UNREADABLE`) decides nothing and opens nothing.
 *
 * A ChatGPT row that was routed and then could not be composed is a failure, never a reason to open the Claude card:
 * the owner moves to Claude only when no ChatGPT row may pay. Every effect is a dependency, so that matrix is proved
 * over fakes; {@link productionTalkMessengerDeps} is the one production composition.
 *
 * Under `--json` every post-parse outcome is ONE object on stdout — `{"ok":true,"arm":…}` or `{"ok":false,"error":…}`
 * — and a failure exits 1. A usage error is stderr and exit 2, as every verb's is.
 */
import type { CodexSeatRoute } from "../../../cmux/seatRoute.js";
import type { CodexSeatError } from "../../../codex/seatDecisionErrors.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import type { ConversationRead } from "../../../sessionHarness/conversationWire.js";
import { messengerArmOf } from "../../../talk/messengerArm.js";
import { DEFAULT_TALK_PLAN_VOICE } from "../../../talk/planVoices.js";
import { decideTalkSeat } from "../../../talk/talkSeat.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { type OfferArgs, talkHomeOf } from "./args.js";
import { type MessengerArgs, parseMessengerArgs } from "./messengerArgs.js";
import { type MessengerCardResult, openOrReuseMessengerCard, productionMessengerCardDeps } from "./messengerCardRun.js";
import { type TalkMessengerError, TalkMessengerErrors } from "./messengerErrors.js";
import {
  composePlanOffer,
  type PlanOfferComposed,
  type PlanOfferReport,
  productionOfferReads,
  type TalkOfferCompositionError,
} from "./offerComposition.js";
import { TALK_MESSENGER_USAGE } from "./usage.js";

/** How many argv entries precede the verb's own flags: `[node, bin, "talk", "messenger", ...]`. */
const VERB_ARG_OFFSET = 4;

/** Every effect `talk messenger` has: the one seat decision, the ChatGPT composition, and the Claude card. */
export interface TalkMessengerDeps {
  /** The Talk seat decision, called exactly once per run. */
  readonly decideSeat: (options: { home: string }) => Promise<Result<CodexSeatRoute, CodexSeatError>>;
  /** Compose the typed offer on the routed ChatGPT row. */
  readonly composeOffer: (options: {
    args: OfferArgs;
    home: string;
    routed: CodexSeatRoute;
  }) => Promise<Result<PlanOfferComposed, TalkOfferCompositionError>>;
  /** Open or reuse the Claude Messenger card and read its history. */
  readonly openCard: (options: { home: string }) => Promise<Result<MessengerCardResult, TalkMessengerError>>;
}

/** The Messenger the run settled on. */
export type TalkMessengerSuccess =
  | { readonly arm: "chatgpt"; readonly offer: PlanOfferReport }
  | {
      readonly arm: "claude";
      readonly selectedBecause: { readonly code: "SEAT_REFUSED" | "UNROUTED"; readonly message: string };
      readonly session: MessengerCardResult["session"];
      readonly history: ConversationRead;
    };

/**
 * The production effects: the Talk seat decision on the wall clock, the shared offer composition over the
 * production reads, and the Claude card over the app socket and the recording app launcher.
 *
 * @param explicitHome the state home `--home` named, `undefined` for the environment's own: only an explicit one
 *   confines a new Claude card's own verbs
 * @returns the deps
 */
export function productionTalkMessengerDeps({ explicitHome }: { explicitHome: string | undefined }): TalkMessengerDeps {
  return {
    composeOffer: async ({ args, home, routed }) =>
      composePlanOffer({ args, home, reads: productionOfferReads(), routed }),
    decideSeat: async ({ home }) => decideTalkSeat({ home, nowIso: new Date().toISOString() }),
    openCard: async ({ home }) =>
      openOrReuseMessengerCard({ deps: productionMessengerCardDeps({ explicitHome }), home }),
  };
}

/**
 * The typed offer the ChatGPT arm composes: exactly what `talk offer --typed` parses to, on the owner's own
 * instance — the default plan voice, a fresh mint, no test instance.
 *
 * @param home the state home `--home` named, carried as `talk offer --home` would carry it
 * @returns the offer arguments
 */
export function messengerOfferArgs({ home }: { home: string | undefined }): OfferArgs {
  return {
    carried: false,
    home,
    json: true,
    mode: "fresh",
    planHome: undefined,
    testInstance: undefined,
    typed: true,
    voice: DEFAULT_TALK_PLAN_VOICE,
  };
}

/**
 * Decide the Messenger's provider once, and open it.
 *
 * @param deps every effect the verb has
 * @param args the parsed invocation
 * @param home the resolved state home whose plan register is read and whose runtime directory holds the card's lock
 * @returns the Messenger, or the one failure that left none
 */
export async function talkMessengerOutcome({
  args,
  deps,
  home,
}: {
  args: MessengerArgs;
  deps: TalkMessengerDeps;
  home: string;
}): Promise<Result<TalkMessengerSuccess, TalkMessengerError>> {
  const arm = messengerArmOf({ seat: await deps.decideSeat({ home }) });
  if (arm.isErr()) {
    return err(TalkMessengerErrors.registerUnreadable({ cause: arm.error }));
  }
  const decision = arm.value;
  if (decision.arm === "chatgpt") {
    const composed = await deps.composeOffer({
      args: messengerOfferArgs({ home: args.home }),
      home,
      routed: decision.route,
    });
    if (composed.isErr()) {
      return err(TalkMessengerErrors.chatgptCompositionFailed({ cause: composed.error }));
    }
    return ok({ arm: "chatgpt", offer: composed.value.report });
  }
  const card = await deps.openCard({ home });
  if (card.isErr()) {
    return err(card.error);
  }
  const { code, message } = decision.selectedBecause;
  return ok({
    arm: "claude",
    history: card.value.history,
    selectedBecause: { code, message },
    session: card.value.session,
  });
}

/**
 * The one line `talk messenger --json` prints for an outcome, its keys in the documented order.
 *
 * @param outcome the run's outcome
 * @returns the JSON line
 */
export function talkMessengerJson({ outcome }: { outcome: Result<TalkMessengerSuccess, TalkMessengerError> }): string {
  if (outcome.isErr()) {
    return JSON.stringify({ ok: false, error: outcome.error });
  }
  const success = outcome.value;
  if (success.arm === "chatgpt") {
    return JSON.stringify({ ok: true, arm: "chatgpt", offer: success.offer });
  }
  const { handle, reused, sessionId } = success.session;
  return JSON.stringify({
    ok: true,
    arm: "claude",
    selectedBecause: success.selectedBecause,
    session: { sessionId, handle, reused },
    history: success.history,
  });
}

/**
 * The human lines `talk messenger` prints for a success without `--json`.
 *
 * @param success the Messenger the run settled on
 * @returns the lines
 */
export function talkMessengerLines({ success }: { success: TalkMessengerSuccess }): readonly string[] {
  if (success.arm === "chatgpt") {
    return [
      "talk messenger: ChatGPT typed conversation on the owner's plan, through codex app-server",
      `  backend: ${success.offer.backendModel}`,
    ];
  }
  const { handle, reused } = success.session;
  let opened = "opened";
  if (reused) {
    opened = "reused";
  }
  return [
    `talk messenger: Claude Messenger card ${handle} (${opened}), because ${success.selectedBecause.message}`,
    `  history: ${String(success.history.events.length)} event(s), next after ${String(success.history.nextAfter)}`,
  ];
}

/**
 * Run the `talk messenger` verb.
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export async function runTalkMessenger(argv: readonly string[]): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: TALK_MESSENGER_USAGE });
    return EXIT_OK;
  }
  const parsed = parseMessengerArgs({ rest });
  if (parsed.isErr()) {
    for (const problem of parsed.error) {
      logger.error({ msg: problem });
    }
    logger.error({ msg: TALK_MESSENGER_USAGE });
    return EXIT_USAGE;
  }
  const args = parsed.value;
  const outcome = await talkMessengerOutcome({
    args,
    deps: productionTalkMessengerDeps({ explicitHome: args.home }),
    home: talkHomeOf({ home: args.home }),
  });
  if (args.json) {
    logger.out({ line: talkMessengerJson({ outcome }) });
    return outcome.isOk() ? EXIT_OK : EXIT_ERROR;
  }
  if (outcome.isErr()) {
    logger.error({ msg: `talk messenger: ${outcome.error.message}` });
    return EXIT_ERROR;
  }
  for (const line of talkMessengerLines({ success: outcome.value })) {
    logger.out({ line });
  }
  return EXIT_OK;
}

export const talkMessengerCommand = defineCommand({ run: runTalkMessenger });
