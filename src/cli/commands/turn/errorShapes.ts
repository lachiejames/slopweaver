/*
 * The two shapes every `turn` verb failure is built from, in a leaf both factory modules import: `./errors.ts`,
 * which owns the union, and `./reviewErrors.ts`, which owns the review verb's own factories.
 */

/** A failure whose whole content is its sentence. */
export interface Plain<C extends string> {
  readonly code: C;
  readonly message: string;
}

/** A failure that is a list of same-shaped problems, one line each. */
export interface Listed<C extends string> extends Plain<C> {
  readonly reasons: readonly string[];
}

/**
 * One list-carrying variant, its message the lines joined the way the `string[]` it replaced was.
 *
 * @param code the variant's code
 * @param reasons one problem per line
 * @returns the variant
 */
export function listed<C extends string>({ code, reasons }: { code: C; reasons: readonly string[] }): Listed<C> {
  return { code, message: reasons.join("; "), reasons };
}
