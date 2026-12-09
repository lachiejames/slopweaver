/**
 * `hand line-retire`'s own typed failures — a union of its own rather than more `HandStepError` variants, because these
 * are branched on by one verb only and a caller of the register never meets them.
 */

/** The register itself would not read, or the store refused the write. */
export interface LineRetireRegisterError {
  readonly code: "REGISTER_UNREADABLE";
  readonly message: string;
}

/** The register changed since the preview whose digest the apply carried. */
export interface LineRetireSourceChangedError {
  readonly code: "SOURCE_CHANGED";
  readonly message: string;
  readonly expected: string;
  readonly actual: string;
}

/** The apply found no line it could prove settled. */
export interface LineRetireNothingEligibleError {
  readonly code: "NOTHING_ELIGIBLE";
  readonly message: string;
}

/** The register as it would stand after the retirements still reports a line the apply retired. */
export interface LineRetireGapPersistsError {
  readonly code: "GAP_PERSISTS";
  readonly message: string;
  readonly lineNumbers: readonly number[];
}

/** Every way `hand line-retire` fails. */
export type LineRetireError =
  LineRetireRegisterError | LineRetireSourceChangedError | LineRetireNothingEligibleError | LineRetireGapPersistsError;

/** Constructors for {@link LineRetireError}. */
export const LineRetireErrors = {
  gapPersists: ({ lineNumbers }: { lineNumbers: readonly number[] }): LineRetireGapPersistsError => ({
    code: "GAP_PERSISTS",
    lineNumbers,
    message: `with the retirements recorded, line(s) ${lineNumbers.join(", ")} would still read as unparsed — the reader does not honour them, so nothing was written and the gap stands`,
  }),
  nothingEligible: (): LineRetireNothingEligibleError => ({
    code: "NOTHING_ELIGIBLE",
    message: "no unreadable line of the register is provably settled, so nothing was retired",
  }),
  registerUnreadable: ({ cause }: { cause: string }): LineRetireRegisterError => ({
    code: "REGISTER_UNREADABLE",
    message: `the hand-step register could not be read or written: ${cause}`,
  }),
  sourceChanged: ({ expected, actual }: { expected: string; actual: string }): LineRetireSourceChangedError => ({
    actual,
    code: "SOURCE_CHANGED",
    expected,
    message: `the register changed since the preview (preview ${expected}, now ${actual}) — nothing was retired; preview again and apply that digest`,
  }),
} as const;
