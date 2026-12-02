/**
 * Which provider the owner's typed Messenger runs on, decided once from the Talk seat decision. Pure.
 *
 * ChatGPT first: a seat that routes is the ChatGPT arm, on exactly the row `talk offer --typed` would have taken.
 * Claude is the fallback, and only where the seat decision said no Codex row may take this conversation — every
 * row refused by the owner's thresholds (`SEAT_REFUSED`), or ranking named no destination at all (`UNROUTED`, whatever
 * its route code). A register that would not even decode (`REGISTER_UNREADABLE`) is a store fault, never a reason to
 * open a different provider's card: the owner would be moved to Claude by a broken file rather than by a plan
 * that cannot pay. The switch is exhaustive, so a new seat error fails to compile here rather than falling through.
 */
import { err, ok, type Result } from "#lib/result.js";
import type { CodexSeatRoute } from "../cmux/seatRoute.js";
import type {
  CodexSeatError,
  CodexSeatRefusedError,
  CodexSeatRegisterUnreadableError,
  CodexSeatUnroutedError,
} from "../codex/seatDecisionErrors.js";

/** The Messenger's provider: the routed ChatGPT row, or the seat refusal that sent it to the Claude card. */
export type MessengerArmDecision =
  | { readonly arm: "chatgpt"; readonly route: CodexSeatRoute }
  | { readonly arm: "claude"; readonly selectedBecause: CodexSeatRefusedError | CodexSeatUnroutedError };

/**
 * The Messenger's provider for one seat decision.
 *
 * @param seat what `decideTalkSeat` answered: the routed row, or why no row may pay
 * @returns the arm, or the unreadable register that decides nothing
 */
export function messengerArmOf({
  seat,
}: {
  seat: Result<CodexSeatRoute, CodexSeatError>;
}): Result<MessengerArmDecision, CodexSeatRegisterUnreadableError> {
  if (seat.isOk()) {
    return ok({ arm: "chatgpt", route: seat.value });
  }
  const refusal = seat.error;
  switch (refusal.code) {
    case "REGISTER_UNREADABLE":
      return err(refusal);
    case "SEAT_REFUSED":
    case "UNROUTED":
      return ok({ arm: "claude", selectedBecause: refusal });
    default: {
      const unreachable: never = refusal;
      return unreachable;
    }
  }
}
