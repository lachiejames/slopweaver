/**
 * The witness journal's settle failure domain — why `witness settle` refused or failed — beside the journal's
 * and dispatch's unions in `./errors.ts`, per `.claude/rules/error-handling.md`. A missing `--posted-ts` or an
 * already-settled witness is a fact about the call or the state, never a policy refusal with an escape hatch.
 */
import type { WitnessJournalError } from "./errors.js";
import type { WitnessKey, WitnessOutcome } from "./types.js";

/** Why `witness settle` refused or failed. */
export type WitnessSettleError =
  | { readonly code: "WITNESS_UNKNOWN"; readonly message: string; readonly witnessId: string }
  | { readonly code: "ALREADY_SETTLED"; readonly message: string; readonly witnessId: string }
  | { readonly code: "POSTED_TS_REQUIRED"; readonly message: string }
  | { readonly code: "POSTED_TS_FORBIDDEN"; readonly message: string; readonly outcome: WitnessOutcome }
  | { readonly code: "WHY_REQUIRED"; readonly message: string; readonly outcome: WitnessOutcome }
  | { readonly code: "NOT_DISPATCHED"; readonly message: string; readonly key: WitnessKey }
  | { readonly code: "JOURNAL"; readonly message: string; readonly cause: WitnessJournalError }
  | { readonly code: "CLEANUP_FAILED"; readonly message: string; readonly witnessId: string }
  | { readonly code: "SETTLE_LOCKED"; readonly message: string };

/** Factories for {@link WitnessSettleError}. */
export const WitnessSettleErrors = {
  alreadySettled: ({ outcome, witnessId }: { outcome: WitnessOutcome; witnessId: string }) =>
    ({
      code: "ALREADY_SETTLED",
      message: `witness ${witnessId} is already settled (${outcome}) — each attempt has exactly one terminal`,
      witnessId,
    }) as const satisfies WitnessSettleError,
  cleanupFailed: ({ reason, witnessId, workspaceRef }: { reason: string; witnessId: string; workspaceRef: string }) =>
    ({
      code: "CLEANUP_FAILED",
      message: `witness ${witnessId} is settled, but its workspace ${workspaceRef} could not be closed: ${reason}`,
      witnessId,
    }) as const satisfies WitnessSettleError,
  journal: ({ cause }: { cause: WitnessJournalError }) =>
    ({ cause, code: "JOURNAL", message: cause.message }) as const satisfies WitnessSettleError,
  locked: ({ reason }: { reason: string }) =>
    ({
      code: "SETTLE_LOCKED",
      message: `a witness dispatch or settle is in progress on this home, so nothing was recorded — run it again once that finishes: ${reason}`,
    }) as const satisfies WitnessSettleError,
  notDispatched: ({ key, outcome }: { key: WitnessKey; outcome: WitnessOutcome }) =>
    ({
      code: "NOT_DISPATCHED",
      key,
      message:
        `no worker was ever dispatched for ${key.channel}/${key.messageTs}, so it cannot end ${outcome} — only ` +
        "nothing-checkable settles a witness that never had a worker",
    }) as const satisfies WitnessSettleError,
  postedTsForbidden: ({ outcome }: { outcome: WitnessOutcome }) =>
    ({
      code: "POSTED_TS_FORBIDDEN",
      message: `--posted-ts is only for --as posted; a ${outcome} witness posted nothing`,
      outcome,
    }) as const satisfies WitnessSettleError,
  postedTsRequired: () =>
    ({
      code: "POSTED_TS_REQUIRED",
      message: "--as posted needs --posted-ts <ts>: the ts slack reply printed for the witness form",
    }) as const satisfies WitnessSettleError,
  unknown: ({ witnessId }: { witnessId: string }) =>
    ({
      code: "WITNESS_UNKNOWN",
      message: `no witness ${witnessId} in the journal — slopweaver witness list shows the ones this home holds`,
      witnessId,
    }) as const satisfies WitnessSettleError,
  whyRequired: ({ outcome }: { outcome: WitnessOutcome }) =>
    ({
      code: "WHY_REQUIRED",
      message: `--as ${outcome} needs --why "<what was checked>" — silence must still say what it rests on`,
      outcome,
    }) as const satisfies WitnessSettleError,
} as const;
