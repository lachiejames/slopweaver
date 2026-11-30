/**
 * One live read of a pull request as `github pr review-status` needs it: the exact title and body bytes on GitHub,
 * its base and head, and every comment already on it, all from ONE call to the typed live reader.
 *
 * The comments come from the same node through {@link existingDescriptionCommentsOf}, the parser the write verbs'
 * own check uses, so the status and a write hash the same conversation the same way. A second read for the head or the
 * body would let a push or an edit land between them and pair one moment's head with another's description.
 */
import { isRecord } from "#lib/parsers.js";
import { err, type Result } from "#lib/result.js";

import { githubToken } from "../../config.js";
import { githubReadGraphql, readGithubObject } from "../../live/github/read.js";
import { DESCRIPTION_COMMENTS_READ_LIMIT, existingDescriptionCommentsOf } from "./descriptionReviewComments.js";
import { type DescriptionReviewError, DescriptionReviewErrors } from "./descriptionReviewErrors.js";
import type { ExistingPullRequestComment } from "./descriptionReviewTypes.js";

/** A pull request's description as it stands on GitHub, with the head and comments read in the same call. */
export interface LiveDescription {
  /** The exact title bytes on GitHub. */
  readonly title: string;
  /** The exact body bytes on GitHub, any trailing block a bot appended included; `""` for an empty body. */
  readonly body: string;
  readonly baseBranch: string;
  readonly headBranch: string;
  /** The head commit GitHub reports, the commit the description describes unless a caller names another. */
  readonly headSha: string;
  readonly draft: boolean;
  /** Every conversation and inline review comment, none marked superseded: a status posts no round. */
  readonly comments: readonly ExistingPullRequestComment[];
}

/** Reads one pull request's live description. Production reads GitHub; a test passes a plain function. */
export type LiveDescriptionReader = (args: {
  home: string;
  owner: string;
  repo: string;
  number: number;
}) => Promise<Result<LiveDescription, DescriptionReviewError>>;

/** The head commit's sha from `commits(last: 1)`, or undefined when the node carries none. */
function headShaOf({ commits }: { commits: unknown }): string | undefined {
  if (!isRecord(commits) || !Array.isArray(commits["nodes"])) {
    return undefined;
  }
  const node: unknown = commits["nodes"][0];
  if (!isRecord(node) || !isRecord(node["commit"])) {
    return undefined;
  }
  const oid = node["commit"]["oid"];
  return typeof oid === "string" && /^[0-9a-f]{40}$/.test(oid) ? oid : undefined;
}

/**
 * A pull request's live description from the node the typed live reader selected.
 *
 * GitHub answers an empty body as `""` or `null`; both read as `""`, the bytes a write of an empty body sends.
 *
 * @param data the pull-request node `readGithubObject` answered (its document's `data`)
 * @returns the description, head and comments, or which field did not read
 */
export function liveDescriptionOf({ data }: { data: unknown }): Result<LiveDescription, DescriptionReviewError> {
  if (!isRecord(data)) {
    return err(
      DescriptionReviewErrors.pullRequestReadFailed({ detail: "the pull request read back is not an object" }),
    );
  }
  const { title, body, baseRefName, headRefName, isDraft } = data;
  if (typeof title !== "string" || typeof baseRefName !== "string" || typeof headRefName !== "string") {
    return err(
      DescriptionReviewErrors.pullRequestReadFailed({
        detail: "its title, baseRefName or headRefName is not a string",
      }),
    );
  }
  if (body !== null && typeof body !== "string") {
    return err(DescriptionReviewErrors.pullRequestReadFailed({ detail: "its body is neither a string nor null" }));
  }
  if (typeof isDraft !== "boolean") {
    return err(DescriptionReviewErrors.pullRequestReadFailed({ detail: "its isDraft is not a boolean" }));
  }
  const headSha = headShaOf({ commits: data["commits"] });
  if (headSha === undefined) {
    return err(DescriptionReviewErrors.pullRequestReadFailed({ detail: "it carries no head commit sha" }));
  }
  return existingDescriptionCommentsOf({ data }).map(({ comments }) => ({
    baseBranch: baseRefName,
    body: typeof body === "string" ? body : "",
    comments,
    draft: isDraft,
    headBranch: headRefName,
    headSha,
    title,
  }));
}

/**
 * The production reader: the pull request read once through the typed live reader, under the home's GitHub token.
 *
 * @returns the live description, head and comments, or why they could not be read
 */
export const readLiveDescription: LiveDescriptionReader = async ({ home, owner, repo, number }) => {
  const read = await readGithubObject({
    address: `https://github.com/${owner}/${repo}/pull/${String(number)}`,
    graphql: githubReadGraphql({ token: githubToken({ home }) }),
    limit: DESCRIPTION_COMMENTS_READ_LIMIT,
    nowIso: () => new Date().toISOString(),
  });
  if (read.isErr()) {
    return err(DescriptionReviewErrors.pullRequestReadFailed({ detail: read.error.message }));
  }
  return liveDescriptionOf({ data: read.value.data });
};
