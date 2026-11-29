/**
 * The two flags that put one `codex review` property under the unit-ledger contract, read off the parsed flag
 * values without a filesystem (`./reviewContract.ts` reads the units file and claims the attempt). Pure.
 */

/** The ledger contract's flag names, as `codex review`'s parser declares them. */
export const REVIEW_CONTRACT_FLAGS: readonly string[] = ["evidence-units-file", "retry-after-incomplete"];

/** The contract's half of `codex review`'s options. */
export interface ReviewContractOptions {
  /**
   * The units file whose every unit the answer's evidence ledger must name (`../../../codex/reviewEvidenceLedger.ts`);
   * set only with one inline property, and it puts the pass under the shared two-attempt register.
   */
  readonly evidenceUnitsFile: string | undefined;
  /** The INCOMPLETE attempt this pass retries, the only way a second attempt over the same packet is admitted. */
  readonly retryAfterIncomplete: string | undefined;
}

/**
 * The contract options, and what its two flags refuse: a units file beside a properties file, whose properties would
 * not all owe the ledger, and a retry with no units file, which no INCOMPLETE could have come from.
 *
 * @param values the parsed string flags
 * @param inline whether one inline property was named
 * @returns the options, and every refusal (empty when the flags fit)
 */
export function reviewContractOptionsOf({
  values,
  inline,
}: {
  values: Readonly<Record<string, string>>;
  inline: boolean;
}): { readonly options: ReviewContractOptions; readonly errors: readonly string[] } {
  const errors: string[] = [];
  const units = values["evidence-units-file"];
  const retriedAttempt = values["retry-after-incomplete"];
  if (units !== undefined && !inline) {
    errors.push("--evidence-units-file holds ONE inline property to its ledger; it cannot ride a --properties-file");
  }
  if (retriedAttempt !== undefined && units === undefined) {
    errors.push("--retry-after-incomplete retries a ledger review, so it needs the same --evidence-units-file");
  }
  return { errors, options: { evidenceUnitsFile: units, retryAfterIncomplete: retriedAttempt } };
}
