/**
 * Reads across the WHOLE slot ledger for one row — every firing it has, rather than the one firing
 * `./slotLedger.ts` reads, judges and writes under its lock.
 *
 * Split from the ledger along that seam: nothing here takes the lock or writes, and every caller is on a
 * release or seated path, never a tick. A scan that found a row is evidence to act on under the ledger's
 * own compare-and-set, never a verdict.
 *
 * A row that will not decode is skipped here, exactly as an unreadable file was: it cannot be an attempt a release
 * or a seated run could act on, and the locked read that follows refuses it by name. A store outage is NOT skipped —
 * an empty answer there would read as "nothing is held", so it refuses.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { RecipeSlotAttempt } from "./slotAttempt.js";
import type { RecipeSlotAttemptError } from "./slotAttemptErrors.js";
import type { RecipeSlotAttemptPort } from "./slotAttemptPort.js";

/**
 * The OPEN attempt on one row, whichever firing it belongs to — what a release has to find.
 *
 * A release names a ROW, because that is the surface every caller has; the attempt it is releasing belongs
 * to a FIRING, and the two come apart exactly when it matters. A run claimed for the 12:00 firing that
 * finishes at 13:00:05 is being released while the row's currently-due firing is 13:00, so deriving the
 * firing from the clock would look up an attempt that does not exist and release nothing — silently, which
 * is the failure this whole ledger exists to remove. Measured against exactly that case.
 *
 * It is a SCAN of the register rather than an index, and the trade is stated rather than hidden: an index
 * would be a second record that can disagree with the first, which is the two-mechanism defect one layer
 * down. The scan pages the register and runs only on the release path — a hand-typed
 * `automation claim --release` and a seat whose session never opened — never on a tick.
 *
 * **The ledger grows with time and nothing prunes it yet.** That is a real follow-up rather than an
 * oversight: a settled row is readable evidence of one firing and there is no rule yet for when it stops
 * being worth keeping. Until there is, this scan's cost grows with the number of firings the install has
 * ever had.
 *
 * @param slotAttempts the slot ledger's port
 * @param home the state home the ledger belongs to
 * @param recipeId the row being asked about
 * @returns the open attempt, `null` when this row has none, or why the ledger could not be read
 */
export async function findOpenSlotAttempt({
  slotAttempts,
  home,
  recipeId,
}: {
  readonly slotAttempts: RecipeSlotAttemptPort;
  readonly home: string;
  readonly recipeId: string;
}): Promise<Result<RecipeSlotAttempt | null, RecipeSlotAttemptError>> {
  return firstOpenAttempt({ home, matches: () => true, recipeId, slotAttempts });
}

/**
 * The OPEN attempt one TOKEN holds on a row, whichever firing it belongs to — what a seated run has to find
 * when the firing its token was minted for is no longer the one the row is due for.
 *
 * `automation seat` takes the row's due firing and hands its token to the session it opens, and the attempt's
 * lease is the row's own next firing (`./definitionClaim.ts` says why no other expiry is allowed). MEASURED:
 * a seat just before a firing boundary took `resync-corpus-fathom`'s previous firing with a lease ending at that
 * boundary — 114 seconds — and the session it opened ran the row a minute after the boundary, by which time the
 * row was due for the next firing and nothing held THAT firing. Looking the due firing up found no row and nothing ran. The token is the
 * thing the session actually has, so this looks the attempt up by it: a never-started one is what
 * `cli/commands/automation/runDue.ts#carrySeatForward` gives back before taking the firing the row is due for.
 *
 * The same scan as {@link findOpenSlotAttempt}, with the same stated trade, and it runs only on the seated
 * path after the due firing's own row has already refused — at most once per seated row, never on a tick.
 *
 * @param slotAttempts the slot ledger's port
 * @param home the state home the ledger belongs to
 * @param recipeId the row being asked about
 * @param holderToken the token the seat minted for the session asking
 * @returns the open attempt that token holds, `null` when none on this row carries it, or why the ledger failed
 */
export async function findAttemptHeldBy({
  slotAttempts,
  home,
  recipeId,
  holderToken,
}: {
  readonly slotAttempts: RecipeSlotAttemptPort;
  readonly home: string;
  readonly recipeId: string;
  readonly holderToken: string;
}): Promise<Result<RecipeSlotAttempt | null, RecipeSlotAttemptError>> {
  return firstOpenAttempt({
    home,
    matches: (attempt) => attempt.holderToken === holderToken,
    recipeId,
    slotAttempts,
  });
}

/** The first OPEN attempt on one row that `matches`, in the register's key order. */
async function firstOpenAttempt({
  slotAttempts,
  home,
  matches,
  recipeId,
}: {
  slotAttempts: RecipeSlotAttemptPort;
  home: string;
  matches: (attempt: RecipeSlotAttempt) => boolean;
  recipeId: string;
}): Promise<Result<RecipeSlotAttempt | null, RecipeSlotAttemptError>> {
  const scanned = await slotAttempts.scan({ home });
  if (scanned.isErr()) {
    return err(scanned.error);
  }
  for (const row of scanned.value) {
    if (row.attempt.isErr()) {
      continue;
    }
    const attempt = row.attempt.value;
    if (attempt.recipeId === recipeId && attempt.outcome === null && matches(attempt)) {
      return ok(attempt);
    }
  }
  return ok(null);
}
