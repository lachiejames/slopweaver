/**
 * The people a merge-queue pull request read names: the approvers, and the author the landing proof hold's
 * dependency-bot exemption is decided by.
 */
import { describe, expect, it } from "vitest";

import { approvedLoginsOf, authorOf } from "../../../../live/github/mergeQueuePeople.js";

describe("authorOf", () => {
  it("reads a Bot author's login and GraphQL type", () => {
    expect(authorOf({ pullRequest: { author: { __typename: "Bot", login: "renovate" } } })).toStrictEqual({
      login: "renovate",
      type: "Bot",
    });
  });

  it("reads a User author the same way, so a person's login is never mistaken for a bot's", () => {
    expect(authorOf({ pullRequest: { author: { __typename: "User", login: "renovate" } } })).toStrictEqual({
      login: "renovate",
      type: "User",
    });
  });

  it("answers undefined for a deleted account, which GitHub reports as a null author", () => {
    expect(authorOf({ pullRequest: { author: null } })).toBeUndefined();
  });

  it("answers undefined when either field is missing, never a partial author", () => {
    expect(authorOf({ pullRequest: { author: { login: "renovate" } } })).toBeUndefined();
    expect(authorOf({ pullRequest: { author: { __typename: "Bot" } } })).toBeUndefined();
  });
});

describe("approvedLoginsOf", () => {
  it("keeps only approvals, in GitHub's order, skipping a review with no login", () => {
    const pullRequest = {
      latestOpinionatedReviews: {
        nodes: [
          { author: { login: "alice" }, state: "APPROVED" },
          { author: { login: "bob" }, state: "CHANGES_REQUESTED" },
          { author: null, state: "APPROVED" },
          { author: { login: "carol" }, state: "APPROVED" },
        ],
      },
    };
    expect(approvedLoginsOf({ pullRequest })).toStrictEqual(["alice", "carol"]);
  });

  it("answers an empty list when the reviews field is absent", () => {
    expect(approvedLoginsOf({ pullRequest: {} })).toStrictEqual([]);
  });
});
