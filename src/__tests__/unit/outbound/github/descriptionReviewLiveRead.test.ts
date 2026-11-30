/*
 * A pull request's live description, head and comments, parsed from the one node the typed live reader selected — or
 * refused naming the field that did not read.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { liveDescriptionOf } from "../../../../outbound/github/descriptionReviewLiveRead.js";

const HEAD = "0123456789abcdef0123456789abcdef01234567";

/** A whole connection over some nodes. */
function connection({ nodes }: { nodes: unknown[] }): unknown {
  return { nodes, pageInfo: { endCursor: null, hasNextPage: false }, totalCount: nodes.length };
}

const CONVERSATION = {
  author: { login: "quillfeather" },
  body: "Does this hold for a work account too?",
  createdAt: "2026-11-17T00:00:00Z",
  id: "IC_1",
  updatedAt: "2026-11-17T00:05:00Z",
  url: "https://github.com/acme/widgets/pull/7#issuecomment-1",
};

/** A pull-request node with one conversation comment, with any field replaced. */
function pullRequest(over: Record<string, unknown> = {}): unknown {
  return {
    baseRefName: "main",
    body: "The body.\n",
    comments: connection({ nodes: [CONVERSATION] }),
    commits: { nodes: [{ commit: { oid: HEAD } }] },
    headRefName: "feature",
    id: "PR_1",
    isDraft: true,
    reviewThreads: connection({ nodes: [] }),
    title: "fix(widgets): count every widget once",
    ...over,
  };
}

describe("liveDescriptionOf", () => {
  it("reads the title, body, base, head and comments of one node", () => {
    expect(unwrap(liveDescriptionOf({ data: pullRequest() }))).toStrictEqual({
      baseBranch: "main",
      body: "The body.\n",
      comments: [
        {
          authorLogin: "quillfeather",
          body: "Does this hold for a work account too?",
          createdAtIso: "2026-11-17T00:00:00Z",
          id: "IC_1",
          kind: "issue-comment",
          updatedAtIso: "2026-11-17T00:05:00Z",
          url: "https://github.com/acme/widgets/pull/7#issuecomment-1",
        },
      ],
      draft: true,
      headBranch: "feature",
      headSha: HEAD,
      title: "fix(widgets): count every widget once",
    });
  });

  it("reads a null body as the empty body a write of one sends", () => {
    expect(unwrap(liveDescriptionOf({ data: pullRequest({ body: null }) })).body).toBe("");
  });

  it("refuses a node with no head commit sha", () => {
    const error = unwrapErr(liveDescriptionOf({ data: pullRequest({ commits: { nodes: [] } }) }));
    expect([error.code, error.message]).toStrictEqual([
      "PULL_REQUEST_READ_FAILED",
      "the pull request could not be read for its description review status: it carries no head commit sha",
    ]);
  });

  it("refuses an abbreviated head sha rather than judge the change set at a guess", () => {
    const short = { nodes: [{ commit: { oid: HEAD.slice(0, 12) } }] };
    expect(unwrapErr(liveDescriptionOf({ data: pullRequest({ commits: short }) })).code).toBe(
      "PULL_REQUEST_READ_FAILED",
    );
  });

  it("refuses a body that is neither a string nor null", () => {
    const error = unwrapErr(liveDescriptionOf({ data: pullRequest({ body: 7 }) }));
    expect(error.message).toContain("its body is neither a string nor null");
  });

  it("refuses a missing title", () => {
    const error = unwrapErr(liveDescriptionOf({ data: pullRequest({ title: undefined }) }));
    expect(error.message).toContain("its title, baseRefName or headRefName is not a string");
  });

  it("refuses a node that is not an object", () => {
    expect(unwrapErr(liveDescriptionOf({ data: null })).message).toContain("is not an object");
  });

  it("passes a truncated comment read through as the comments parser's own refusal", () => {
    const truncated = { ...(connection({ nodes: [CONVERSATION] }) as object), pageInfo: { hasNextPage: true } };
    expect(unwrapErr(liveDescriptionOf({ data: pullRequest({ comments: truncated }) })).code).toBe(
      "COMMENTS_READ_FAILED",
    );
  });
});
