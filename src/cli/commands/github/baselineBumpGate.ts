/**
 * The ratchet-bump witness as both landing verbs' last check before their mutation (`github enqueue` and
 * `github merge --admin`), rendered once so the two can never word the hold differently.
 *
 * `baseline-bump-unwitnessed` is a HOLD, not a finding: no `--acknowledge` subject and no `--acknowledge-all`
 * reaches it, because the owner's rule is that loosening a ratchet against main needs an
 * independent Codex witness and never the implementing session's own word. So nothing here reads the
 * invocation's acknowledgements, and the last line says there is no override and what to do instead.
 *
 * A clear read can still have SET ASIDE a CURRENT BROKEN review, because CLEAN-witnessed records cover every row
 * its record declares (`../../../codex/baselineBumpCoverage.ts`). That is the rule's call, not the caller's, so it
 * is no waiver; but it is never silent either: both verbs print each line here and record it on the door request.
 */

import { BASELINE_BUMP_SUBJECT, baselineBumpHoldLine } from "../../../codex/baselineBumpWitness.js";
import type { BaselineBumpWitnessReader } from "../../../codex/baselineBumpWitnessRun.js";
import type { PullRequestHead } from "../../../codex/landingGate.js";

/** What the bump witness says about one landing: why it is refused, or which BROKEN reviews it set aside. */
export interface BaselineBumpGateOutcome {
  /** The refusal lines, each for the verb to print behind its own `refused: ` prefix; empty when it may land. */
  readonly refusal: readonly string[];
  /** One line per CURRENT BROKEN review set aside, naming both records and both passes; empty when none was. */
  readonly setAside: readonly string[];
}

/**
 * Read the witness for one pull request and render its refusal, or the reviews it set aside.
 *
 * @param cwd the checkout the verb runs in
 * @param head the pull request being landed, its base commit included
 * @param home the state home holding the pass records
 * @param landingBranch the branch a native stack lands on when it is not this pull request's own base, so the
 *   read judges against that branch's tip; `undefined` judges against the pull request's own base
 * @param read the verb's witness seam
 * @returns the refusal lines, or none and the set-aside lines when every bump manifest is witnessed
 */
export async function baselineBumpRefusal({
  cwd,
  head,
  home,
  landingBranch,
  read,
}: {
  cwd: string;
  head: PullRequestHead;
  home: string;
  landingBranch: string | undefined;
  read: BaselineBumpWitnessReader;
}): Promise<BaselineBumpGateOutcome> {
  const verdict = await read({ cwd, head, home, landingBranch });
  if (verdict.kind === "clear") {
    return { refusal: [], setAside: verdict.setAside };
  }
  return {
    refusal: [...verdict.details.map((detail) => `${BASELINE_BUMP_SUBJECT}: ${detail}`), baselineBumpHoldLine()],
    setAside: [],
  };
}

/**
 * The line a landing verb prints for one set-aside review, so both verbs word it alike. Pure.
 *
 * @param line one set-aside line from {@link baselineBumpRefusal}
 * @returns the printed notice
 */
export function bumpSetAsideNotice({ line }: { line: string }): string {
  return `note: ${BASELINE_BUMP_SUBJECT}: ${line}`;
}
