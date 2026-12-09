/**
 * The fingerprint of the statements the guard phase runs (`./migrate.ts` `postMigrationStatements`), written out as
 * a literal so two things can read it without running this checkout's code.
 *
 * - **A landing shows it.** `src/__tests__/unit/store/guardPhase.test.ts` fails until this line equals the computed
 *   fingerprint, so a pull request that changes a guard statement also changes this line, and the diff says a store
 *   push is owed. The landing that added the Queue's notify triggers changed the guard phase with no such sign.
 * - **The door reads it from `origin/main`** (`./guardPhaseStore.ts` `readLandedGuardFingerprint`), and re-applies a
 *   behind guard phase on its own only when the landed literal equals the running code's fingerprint, so a branch's
 *   unlanded guards never reach the shared local store unasked.
 *
 * Never edit it by hand to anything but what that test prints.
 */

/** The guard phase's fingerprint, `sha256:<64 lowercase hex>`. */
export const LANDED_GUARD_PHASE_FINGERPRINT = "sha256:c2938722a55ed778e2d323ce8f219ab9794070bfbc4fdba9dd256cac11970ea4";
