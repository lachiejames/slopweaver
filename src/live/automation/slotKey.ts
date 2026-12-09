/**
 * The derived identity of one cadence firing — the key its slot-ledger row, its posting and its delivery live under.
 * PURE, and its own module so the store port (`./slotAttemptPort.ts`) and the ledger (`./slotLedger.ts`) share it
 * without importing each other.
 *
 * ## The key is derived from `slotIso`, and deliberately not from `recipeSlotHash`
 *
 * `./identity.ts#recipeSlotHash` digests `(recipeId, localDate, localTime)` — the LOCAL pair the retired
 * work-console generation log is keyed by. Everything on the definition-store path speaks `slotIso` instead:
 * `definitionDue.ts` chooses one, `definitionRunStore.ts` stamps one, a claim leases one. Keying this ledger
 * off the local pair would mean deriving one naming from the other at every call site, and the whole point
 * of a derived id is that two dispatchers cannot disagree about it.
 *
 * It is a DIGEST rather than the tuple itself for the reason `identity.ts` gives: a recipe id is free text off an
 * ungated definition, and a key built from one straight is a key that definition gets to choose.
 */
import { createHash } from "node:crypto";

/**
 * The stable per-slot key — a lowercase SHA-256 hex digest of the canonical `[recipeId, slotIso]` tuple.
 *
 * Derived, never minted, so every dispatcher on the machine computes the same key for the same firing with
 * nothing to agree about. That is the whole idempotency property, and it is why this is a function rather
 * than a field on anything.
 *
 * @param recipeId the row this firing belongs to
 * @param slotIso the cadence firing, as `./definitionDue.ts` chose it
 * @returns the lowercase hex digest
 */
export function slotAttemptKey({ recipeId, slotIso }: { readonly recipeId: string; readonly slotIso: string }): string {
  return createHash("sha256")
    .update(JSON.stringify([recipeId, slotIso]), "utf8")
    .digest("hex");
}

/**
 * The idempotency key a DESTINATION is handed so it can refuse a second delivery of one firing.
 *
 * Prefixed and human-readable on purpose: it lands in an outbound door's reservation, where an operator
 * reading a refusal has to be able to tell what refused and why. The digest half is what keeps a raw recipe
 * id off the wire.
 *
 * @param recipeId the row this firing belongs to
 * @param slotIso the cadence firing
 * @returns the key to hand the destination
 */
export function slotDeliveryKey({
  recipeId,
  slotIso,
}: {
  readonly recipeId: string;
  readonly slotIso: string;
}): string {
  return `recipe-slot:${slotAttemptKey({ recipeId, slotIso })}`;
}
