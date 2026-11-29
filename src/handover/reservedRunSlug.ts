/**
 * The run-slug prefix the repository reserves for fixtures, and the one predicate every reader of it asks.
 *
 * `acme` is the synthetic organisation every test names, so the transient-references gate allows a cited run
 * slug opening `acme-` in a fixture string and in JSON (`../devLint/transientReferencePatterns.ts`). That
 * exemption is only honest while no REAL run can take the form, so `handover register` refuses to mint one and
 * `handover start` refuses to open one (`../cli/commands/handover/registerWrite.ts`, `startUnderLock.ts`). The
 * gate and both verbs read this module, so the prefix cannot drift between them.
 *
 * It is deliberately NOT part of `isSafeSlug` (`./runStore.ts`): that is a filename rule every reader holds, and
 * a home can already carry rows in this form from before the reservation. Those stay readable, resumable,
 * finishable and settleable; only a new cycle is refused.
 */

/** The reserved prefix, exact and case-sensitive: `acme-run` is reserved, `close-acme-run` and `Acme-run` are not. */
export const RESERVED_RUN_SLUG_PREFIX = "acme-";

/**
 * Whether a run slug sits in the form the repository reserves for fixtures.
 *
 * @param slug a handover row's slug, as its doc and journal name it
 * @returns true when it opens with {@link RESERVED_RUN_SLUG_PREFIX}
 */
export function isReservedRunSlug({ slug }: { slug: string }): boolean {
  return slug.startsWith(RESERVED_RUN_SLUG_PREFIX);
}

/**
 * Why a run may not be opened or registered under a reserved slug, and what to do instead.
 *
 * @param slug the reserved slug a caller tried to use
 * @returns one line naming the slug, the reservation and the correction
 */
export function reservedRunSlugRefusal({ slug }: { slug: string }): string {
  return (
    `"${slug}" opens ${RESERVED_RUN_SLUG_PREFIX}, the run-slug form reserved for fixtures; ` +
    `register the work under a --slug without it`
  );
}
