/**
 * What `slopweaver fleet resume` was asked to do, decided from its parsed arguments alone: the whole pass, one named
 * seat, or a preview of either. Pure, so every refusal here is a unit test rather than a run.
 *
 * `--episode` belongs to the desktop's launch of the WHOLE pass — the tab it names is closed once that pass is
 * journalled finished — so it is refused beside a seat or a dry run rather than given a second meaning.
 */

/** One `fleet resume` invocation, or the usage problem that refuses it before anything is read. */
export type FleetResumeInvocation =
  | {
      readonly kind: "run";
      /** The seat named, or `undefined` for every resumable seat. */
      readonly seat: string | undefined;
      readonly dryRun: boolean;
    }
  | { readonly kind: "usage"; readonly problem: string };

/**
 * Decide a `fleet resume` invocation.
 *
 * @param positionals the words after `fleet resume` that are not flags
 * @param dryRun whether `--dry-run` was passed
 * @param episode the `--episode` the desktop named, when it launched the pass
 * @returns the invocation, or the usage problem
 */
export function resumeInvocation({
  positionals,
  dryRun,
  episode,
}: {
  positionals: readonly string[];
  dryRun: boolean;
  episode: string | undefined;
}): FleetResumeInvocation {
  if (positionals.length > 1) {
    return { kind: "usage", problem: `takes at most one seat (got ${positionals.join(" ")})` };
  }
  const seat = positionals[0];
  if (seat?.trim().length === 0) {
    return { kind: "usage", problem: "a seat name cannot be empty" };
  }
  if (episode !== undefined && seat !== undefined) {
    return { kind: "usage", problem: "--episode is the desktop's whole-fleet pass, so it cannot name one seat" };
  }
  if (episode !== undefined && dryRun) {
    return { kind: "usage", problem: "--episode is the desktop's whole-fleet pass, so it cannot be a dry run" };
  }
  return { dryRun, kind: "run", seat };
}
