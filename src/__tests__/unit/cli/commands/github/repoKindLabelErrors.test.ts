import { describe, expect, it } from "vitest";

import { githubRepoKindLabelErrorFactories } from "../../../../../cli/commands/github/repoKindLabelErrors.js";

describe("githubRepoKindLabelErrorFactories", () => {
  it("names what was confirmed, what was not attempted and GitHub's words on a stopped run", () => {
    const error = githubRepoKindLabelErrorFactories.kindLabelsIncomplete({
      causes: ["HTTP 502"],
      failed: "refactor",
      fullName: "acme/widget",
      landed: ["bug fix", "feature"],
      notAttempted: ["tests"],
    });

    expect(error).toEqual({
      code: "WRITE_UNCONFIRMED",
      message:
        'defining the kind labels on acme/widget stopped at "refactor" (confirmed: bug fix, feature; not ' +
        "attempted: tests). Nothing is rolled back; preview again for a fresh digest over what is there now, never " +
        "re-send the old approval. GitHub said: HTTP 502",
      subject: "acme/widget",
    });
  });

  it("says nothing was confirmed and omits the empty halves when a run stops at its only label", () => {
    const error = githubRepoKindLabelErrorFactories.kindLabelsIncomplete({
      causes: [],
      failed: "docs",
      fullName: "acme/widget",
      landed: [],
      notAttempted: [],
    });

    expect(error.message).toBe(
      'defining the kind labels on acme/widget stopped at "docs" (nothing was confirmed). Nothing is rolled back; ' +
        "preview again for a fresh digest over what is there now, never re-send the old approval",
    );
  });

  it("names both repository ids when the address answered a different repository mid-read", () => {
    expect(
      githubRepoKindLabelErrorFactories.kindLabelsRepositoryMoved({ address: "acme/widget", after: 202, before: 101 }),
    ).toEqual({
      code: "STATE_CHANGED",
      message:
        "acme/widget was repository id 101 when its labels were read and is id 202 now, so the labels read cannot " +
        "be trusted as its own; nothing was sent. Preview again",
      subject: "acme/widget",
    });
  });
});
