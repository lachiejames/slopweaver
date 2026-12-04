/**
 * Whether the `--branch` a description review names is a branch the commit under review actually sits on.
 *
 * A preparation records its head branch, and a later unit carry reads only that branch's receipts
 * (`./descriptionReviewUnitCarryEvidence.ts`). So the label decides which receipts a review carries from, and an
 * unchecked one re-opens the very shadowing the label exists to close: a review of branch B prepared as
 * `--branch A` would rank A's newer receipt above B's own baseline. Found by a Codex review of that fix
 * (`review-prepare --head feature-b --branch feature-a` was accepted and recorded `feature-a`).
 *
 * The check is exact and local: the named branch, as `refs/heads/<branch>` or `refs/remotes/origin/<branch>` in the
 * checkout being reviewed, must point at the head commit the change set was read at. Either is enough — a seat
 * reviews before it pushes, and a review of a pushed branch may read only the remote ref. It is never derived the
 * other way round, because `--head` may be a commit that several branches hold.
 */

import { err, ok, type Result } from "#lib/result.js";

import { runGitChecked } from "../../codex/gitRun.js";

/** The two refs a named head branch is looked up as, in the order a refusal names them. */
function candidateRefs({ branch }: { branch: string }): readonly string[] {
  return [`refs/heads/${branch}`, `refs/remotes/origin/${branch}`];
}

/** A ref the checkout holds for the named branch, and the commit it points at. */
export interface HeadBranchRef {
  readonly ref: string;
  readonly sha: string;
}

/** The named head branch is not at the commit under review, so a carry would read the wrong branch's receipts. */
export interface DescriptionReviewHeadBranchNotAtHeadError {
  readonly code: "HEAD_BRANCH_NOT_AT_HEAD";
  readonly message: string;
  readonly branch: string;
  readonly headSha: string;
  /** Every candidate ref the checkout does hold, each at a commit other than the head. */
  readonly found: readonly HeadBranchRef[];
}

/** Git could not list the named branch's refs, so whether it is at the head is unknown. */
export interface DescriptionReviewHeadBranchUnreadableError {
  readonly code: "HEAD_BRANCH_UNREADABLE";
  readonly message: string;
  readonly branch: string;
}

/** The two head-branch failures, one arm of `DescriptionReviewError`. */
export type DescriptionReviewHeadBranchError =
  DescriptionReviewHeadBranchNotAtHeadError | DescriptionReviewHeadBranchUnreadableError;

/** The leading digits of a commit, enough for a reader to tell two apart. */
const SHORT = 12;

/** The builders for the two head-branch failures, spread into `DescriptionReviewErrors`. */
export const DescriptionReviewHeadBranchErrors = {
  headBranchUnreadable: ({
    branch,
    detail,
  }: {
    branch: string;
    detail: string;
  }): DescriptionReviewHeadBranchUnreadableError => ({
    branch,
    code: "HEAD_BRANCH_UNREADABLE",
    message: `the refs for --branch ${branch} could not be read, so nothing was prepared: ${detail}`,
  }),
  headBranchNotAtHead: ({
    branch,
    found,
    headSha,
  }: {
    branch: string;
    found: readonly HeadBranchRef[];
    headSha: string;
  }): DescriptionReviewHeadBranchNotAtHeadError => {
    const held =
      found.length === 0
        ? "the checkout holds neither ref"
        : found.map((one) => `${one.ref} is at ${one.sha.slice(0, SHORT)}…`).join(", ");
    return {
      branch,
      code: "HEAD_BRANCH_NOT_AT_HEAD",
      found,
      headSha,
      message:
        `--branch ${branch} is not the branch under review: the head commit ${headSha.slice(0, SHORT)}… is at ` +
        `neither ${candidateRefs({ branch }).join(" nor ")} (${held}). A unit carry reads only the receipts of the ` +
        "branch a preparation records, so this name would carry from another branch's receipts. Name the pull " +
        "request's own head branch, exactly, then prepare again. Nothing was prepared and no review was spent.",
    };
  },
} as const;

/**
 * Decide whether the refs a checkout holds for `branch` put it at `headSha`.
 *
 * @param branch the head branch the preparation would record
 * @param headSha the commit the change set was read at
 * @param refs every candidate ref the checkout holds, with its commit; an absent ref is simply not listed
 * @returns nothing when one candidate ref is at the head, or the refusal naming what each one is at
 */
export function headBranchVerdict({
  branch,
  headSha,
  refs,
}: {
  branch: string;
  headSha: string;
  refs: readonly HeadBranchRef[];
}): Result<void, DescriptionReviewHeadBranchNotAtHeadError> {
  const wanted = new Set(candidateRefs({ branch }));
  const found = refs.filter((one) => wanted.has(one.ref));
  if (found.some((one) => one.sha === headSha)) {
    return ok(undefined);
  }
  return err(DescriptionReviewHeadBranchErrors.headBranchNotAtHead({ branch, found, headSha }));
}

/**
 * Parse `git for-each-ref --format='%(objectname) %(refname)'` output into refs. A ref name holds no space, so
 * the first space on a line is the separator.
 *
 * @param raw the command's whole stdout
 * @returns one entry per non-empty line
 */
export function parseHeadBranchRefs({ raw }: { raw: string }): readonly HeadBranchRef[] {
  return raw
    .split("\n")
    .filter((line) => line.length > 0)
    .map((line) => {
      const space = line.indexOf(" ");
      return { ref: line.slice(space + 1), sha: line.slice(0, space) };
    });
}

/**
 * Read the checkout's refs for `branch` and decide whether one is at `headSha`.
 *
 * @param repoDir the checkout the change set was read in
 * @param branch the head branch the preparation would record
 * @param headSha the commit the change set was read at
 * @returns nothing when the branch is at the head, the refusal when it is not, or why git could not say
 */
export function checkHeadBranchAtHead({
  branch,
  headSha,
  repoDir,
}: {
  branch: string;
  headSha: string;
  repoDir: string;
}): Result<void, DescriptionReviewHeadBranchError> {
  try {
    // `for-each-ref` matches a pattern by whole path components, so `refs/heads/a` also lists `refs/heads/a/b`;
    // the verdict keeps only the exact names.
    const raw = runGitChecked({
      args: ["for-each-ref", "--format=%(objectname) %(refname)", "--end-of-options", ...candidateRefs({ branch })],
      cwd: repoDir,
      label: "git for-each-ref",
    });
    return headBranchVerdict({ branch, headSha, refs: parseHeadBranchRefs({ raw }) });
  } catch (error: unknown) {
    const detail = error instanceof Error ? error.message : String(error);
    return err(DescriptionReviewHeadBranchErrors.headBranchUnreadable({ branch, detail }));
  }
}
