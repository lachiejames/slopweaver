/**
 * The effectful half of the boot-refusal wake (`../transcripts/bootRefusalWake.ts`): find the oldest open register
 * card the chair has not been woken for, CLAIM it, read the plans register again to learn why it does not read, type
 * the one line through the courier's own typist, and release the claim when the register read or nothing was typed.
 *
 * ## At most once per card, claimed before the keystroke
 *
 * A follower, a `talk courier --once` backstop and an old courier mid re-exec can all run this pass at once
 * (`skills/supervisor/reference/relay-courier.md`), so a record written AFTER the typing would let two of them type it.
 * The claim is one row per card in the store's `talk-boot-refusal-claims` register (`./bootRefusalClaimStore.ts`),
 * inserted create-once before anything is typed: one inserter wins. It is removed — a compare-and-delete at the
 * revision this pass inserted, never retried — only after a delivery that provably typed nothing (`skipped`, `failed` —
 * the owner's own half-typed words in the composer, cmux unreachable), so the next pass tries again; it stays after
 * `typed`, `queued`, `stranded` or `unconfirmed`, because the keystroke may have landed. A process that dies between the
 * claim and the keystroke loses this one wake; the tick's own BOOTS REFUSED line is the backstop for that
 * (`../supervisor/digestBootsRefused.ts`). A claim register that cannot be read or written is `unreadable`, and nothing
 * is typed: never a file in its place.
 *
 * The claim comes BEFORE the register read, so only one pass reads per card and two passes never act on two reads
 * taken at different moments. The register is read only while a register card is open and unclaimed,
 * never on a healthy pass. A card whose register reads is released, not kept, ON PURPOSE: the store
 * fault's card is keyed by its code alone, so a store that breaks again before the monitor settles the card raises no
 * new card, and a kept claim would leave that second outage silent. The cost is one local store read per follower
 * pass while such a card stands, at most until the next measured `claude-plan-unusable` pass settles it
 * (`../monitor/claudePlanUnusable.ts`, `claudeRegisterFaultKey`).
 *
 * The fresh read opens the store like every spawn and every monitor pass does, so it gets `connectStore`'s guarded
 * catch-up (`../store/client.ts`: local, landed on `origin/main`, additive only) and nothing more. That is no new
 * migration path, and a store it catches up has stopped refusing boots, so typing nothing is right. Every other `behind` store still refuses, and the investigator judges it.
 *
 * **Residue, stated:** the store is outside this process, so it can heal between the read and the keystroke, and the
 * line then arrives a moment late. That is harmless by construction: the line tells the chair to
 * read before it acts (`skills/supervisor/reference/boots-refused.md` step 2), and a spawn on a healed store boots.
 *
 * Never throws and never fails the courier's pass: every outcome is a value the follower prints.
 */
import type { Result } from "#lib/result.js";

import type { HandRegisterPort } from "../hand/registerPort.js";
import { readOpenHandSteps } from "../hand/store.js";
import type { PlanRegisterError } from "../plans/errors.js";
import { type BootRefusalCause, bootRefusalWakeLine, nextUnwokenCard } from "../transcripts/bootRefusalWake.js";

import type { BootRefusalClaimHandle, BootRefusalClaimPort } from "./bootRefusalClaimStore.js";
import type { Delivery } from "./deliveryOutcome.js";

/** What one pass did about boot refusals. */
export type BootRefusalWakeOutcome =
  | { readonly kind: "none" }
  | { readonly kind: "residue"; readonly cardId: string }
  | { readonly kind: "lost-race"; readonly cardId: string }
  | { readonly kind: "unreadable"; readonly why: string }
  | {
      readonly kind: "woke";
      readonly cardId: string;
      readonly cause: BootRefusalCause;
      readonly delivery: Delivery;
      /** Why a claim on a delivery that typed nothing could not be released, or `undefined` when none was owed or it was. */
      readonly unreleased: string | undefined;
    };

/** Whether the line may have reached the chat, so typing it again would say it twice. */
function mayHaveLanded({ delivery }: { delivery: Delivery }): boolean {
  return delivery.kind !== "skipped" && delivery.kind !== "failed";
}

/**
 * Why every boot refuses, from a fresh register read: undefined when it reads, which makes the card residue.
 *
 * @param read the register read's result
 * @returns the cause, or undefined when the register read
 */
export function bootRefusalCauseOf({
  read,
}: {
  read: Result<unknown, PlanRegisterError>;
}): BootRefusalCause | undefined {
  if (read.isOk()) {
    return undefined;
  }
  const { error } = read;
  if (error.code === "REGISTER_STORE_UNAVAILABLE" && error.staleStore === true) {
    return "stale-store";
  }
  return "register-unreadable";
}

/**
 * One pass: wake the chair for the oldest open register card nobody has claimed yet.
 *
 * @param deliver types one line into the pinned chair — the courier's `chairDeliverer`
 * @param readRegister reads the plans register afresh — `planRegisterPort().read` from the verb
 * @param handRegister the hand register's door
 * @param claimRegister the store's boot-refusal claims — `bootRefusalClaimPort()` from the verb
 * @param nowIso the instant a claim records as taken
 * @param home the Slopweaver home the hand register and the claims answer for
 * @returns what the pass did
 */
export async function wakeChairForBootRefusal({
  deliver,
  readRegister,
  handRegister,
  claimRegister,
  nowIso,
  home,
}: {
  deliver: (options: { line: string }) => Promise<Delivery>;
  readRegister: () => Promise<Result<unknown, PlanRegisterError>>;
  handRegister: HandRegisterPort;
  claimRegister: BootRefusalClaimPort;
  nowIso: () => string;
  home: string;
}): Promise<BootRefusalWakeOutcome> {
  const register = await readOpenHandSteps({ home, register: handRegister });
  if (register.isErr()) {
    return { kind: "unreadable", why: `the hand register could not be read: ${register.error.message}` };
  }
  const openCardIds = register.value.steps.map((step) => step.id);
  // Read only while a card that could be one is open, so a healthy pass costs no claim read.
  if (nextUnwokenCard({ claimed: () => false, openCardIds }) === undefined) {
    return { kind: "none" };
  }
  const claimedIds = await claimRegister.claimedCardIds({ home });
  if (claimedIds.isErr()) {
    return { kind: "unreadable", why: claimedIds.error.message };
  }
  const cardId = nextUnwokenCard({ claimed: (id) => claimedIds.value.has(id), openCardIds });
  if (cardId === undefined) {
    return { kind: "none" };
  }
  const claimed = await claimRegister.claim({ cardId, claimedAtIso: nowIso(), home });
  if (claimed.isErr()) {
    return { kind: "unreadable", why: claimed.error.message };
  }
  if (claimed.value.kind === "taken") {
    return { cardId, kind: "lost-race" };
  }
  const { handle } = claimed.value;
  // Only the claimer reads, so two passes never act on two different reads of the same card.
  const cause = bootRefusalCauseOf({ read: await readRegister() });
  if (cause === undefined) {
    const unreleased = await release({ claimRegister, handle, home });
    return unreleased === undefined ? { cardId, kind: "residue" } : { kind: "unreadable", why: unreleased };
  }
  const delivery = await deliver({ line: bootRefusalWakeLine({ cardId, cause })! });
  const unreleased = mayHaveLanded({ delivery }) ? undefined : await release({ claimRegister, handle, home });
  return { cardId, cause, delivery, kind: "woke", unreleased };
}

/**
 * Remove this pass's own claim, so a later pass may wake for its card. One compare-and-delete, never retried.
 *
 * @returns why it could not be removed, or undefined when it was
 */
async function release({
  claimRegister,
  handle,
  home,
}: {
  claimRegister: BootRefusalClaimPort;
  handle: BootRefusalClaimHandle;
  home: string;
}): Promise<string | undefined> {
  const released = await claimRegister.release({ handle, home });
  if (released.isOk()) {
    return undefined;
  }
  return `the claim on ${handle.cardId} could not be released, so this card wakes nobody again: ${released.error.message}`;
}

/**
 * The line the courier prints for one pass, or none for a pass with nothing to say.
 *
 * @param outcome what the pass did
 * @returns the line, or undefined when no unclaimed register card is open
 */
export function bootRefusalWakeReportLine({ outcome }: { outcome: BootRefusalWakeOutcome }): string | undefined {
  switch (outcome.kind) {
    case "none":
    case "lost-race":
      return undefined;
    case "residue":
      return `talk courier: ${outcome.cardId} is open, and the plans register reads — no wake typed`;
    case "unreadable":
      return `talk courier: could not tell whether boots are refused — ${outcome.why}`;
    case "woke": {
      const unreleased = outcome.unreleased === undefined ? "" : ` (${outcome.unreleased})`;
      return `talk courier: boots refused on ${outcome.cardId} (${outcome.cause}) — chair wake ${outcome.delivery.kind}: ${outcome.delivery.detail}${unreleased}`;
    }
  }
}
