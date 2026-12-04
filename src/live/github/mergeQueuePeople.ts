/**
 * The people a merge-queue pull request read names: who approved it, and who authored it. Pure parsers over the
 * GraphQL `pullRequest` node `mergeQueue.ts` reads, split out because both read an `author { … }` object and
 * neither has anything to do with the queue's own state.
 */
import { optStr } from "../../corpus/slack/shape.js";
import { isRecord } from "../../lib/parsers.js";

/**
 * The logins whose latest opinionated review is an approval, in the order GitHub returned them.
 *
 * @param pullRequest the GraphQL pull request node, carrying `latestOpinionatedReviews`
 * @returns the approving logins; empty when the field is absent or malformed
 */
export function approvedLoginsOf({ pullRequest }: { pullRequest: Record<string, unknown> }): readonly string[] {
  const reviews = pullRequest["latestOpinionatedReviews"];
  const nodes = isRecord(reviews) ? reviews["nodes"] : undefined;
  if (!Array.isArray(nodes)) {
    return [];
  }
  return nodes
    .filter((node): node is Record<string, unknown> => isRecord(node) && node["state"] === "APPROVED")
    .map((node) => {
      const author = node["author"];
      return isRecord(author) ? optStr({ value: author["login"] }) : undefined;
    })
    .filter((login): login is string => login !== undefined);
}

/**
 * The pull request's author, read off `author { __typename login }`.
 *
 * @param pullRequest the GraphQL pull request node
 * @returns the login and GraphQL type (`Bot`, `User`, …), or `undefined` when GitHub reports none (a deleted account)
 *   or a shape missing either field — which can only ever read as "not a dependency bot", the refusing direction
 */
export function authorOf({
  pullRequest,
}: {
  pullRequest: Record<string, unknown>;
}): { readonly login: string; readonly type: string } | undefined {
  const author = pullRequest["author"];
  if (!isRecord(author)) {
    return undefined;
  }
  const login = optStr({ value: author["login"] });
  const type = optStr({ value: author["__typename"] });
  if (login === undefined || type === undefined) {
    return undefined;
  }
  return { login, type };
}
