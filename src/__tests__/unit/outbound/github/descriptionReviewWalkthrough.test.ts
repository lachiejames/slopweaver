/*
 * Whether `github pr review-prepare` may build a packet posting no walkthrough: decided before any review is spent.
 * Pure; synthetic values only.
 */
import { describe, expect, it } from "vitest";

import type { TreeDeltaEntry } from "../../../../outbound/github/descriptionChangeDigest.js";
import type { ExistingPullRequestComment } from "../../../../outbound/github/descriptionReviewTypes.js";
import {
  isDocumentationPath,
  reviewPrepareSelfReviewError,
  type WalkthroughStanding,
} from "../../../../outbound/github/descriptionReviewWalkthrough.js";

/** One change-set entry at `path` with `status`. */
function entry({ path, status = "M" }: { path: string; status?: string }): TreeDeltaEntry {
  return { newBlob: "b".repeat(40), newMode: "100644", oldBlob: "a".repeat(40), oldMode: "100644", path, status };
}

/** One open inline comment in thread `threadId`. */
function inline({ threadId }: { threadId: string }): ExistingPullRequestComment {
  return {
    authorLogin: "quillfeather",
    body: "a walkthrough line",
    createdAtIso: "2026-11-17T00:00:00Z",
    id: `c-${threadId}`,
    kind: "review-comment",
    originalLine: 3,
    path: "src/a.ts",
    supersededByThisWrite: false,
    threadId,
    threadResolved: false,
    updatedAtIso: "2026-11-17T00:00:00Z",
    url: `https://github.com/acme/widgets/pull/7#discussion_${threadId}`,
  };
}

const NEW: WalkthroughStanding = { kind: "new" };
const WALKTHROUGH = { body: "💡 The counter reads each widget once.", line: 1, path: "src/count.ts" };

/** The refusal's code, or `none` when the prepare may go ahead. */
function decide({
  comments = [],
  entries,
  standing,
}: {
  comments?: readonly (typeof WALKTHROUGH)[];
  entries: readonly TreeDeltaEntry[];
  standing: WalkthroughStanding;
}): string {
  const refusal = reviewPrepareSelfReviewError({ comments, entries, standing });
  if (refusal === undefined) {
    return "none";
  }
  return refusal.code;
}

describe("isDocumentationPath", () => {
  it("reads only a lowercase .md suffix as documentation", () => {
    const paths = ["docs/guide.md", "README.MD", "src/a.ts", "notes.md.ts", "docs/md"];
    expect(paths.map((path) => isDocumentationPath({ path }))).toStrictEqual([true, false, false, false, false]);
  });
});

describe("reviewPrepareSelfReviewError", () => {
  it("refuses [] over a code change on a pull request not yet opened", () => {
    expect(decide({ entries: [entry({ path: "src/a.ts" })], standing: NEW })).toBe("SELF_REVIEW_REQUIRED");
  });

  it("allows [] over a change set touching only documentation, whatever the standing", () => {
    const docs = [entry({ path: "docs/guide.md" }), entry({ path: "README.md", status: "A" })];
    const standings: WalkthroughStanding[] = [
      NEW,
      { existing: [], kind: "open", ownedThreadIds: [] },
      { detail: "the record is not JSON", kind: "unreadable" },
    ];
    expect(standings.map((standing) => decide({ entries: docs, standing }))).toStrictEqual(["none", "none", "none"]);
  });

  it("allows a write carrying its walkthrough, whatever the change set or the standing", () => {
    const code = [entry({ path: "src/a.ts" })];
    const standings: WalkthroughStanding[] = [
      NEW,
      { existing: [], kind: "open", ownedThreadIds: [] },
      { detail: "the record is not JSON", kind: "unreadable" },
    ];
    expect(standings.map((standing) => decide({ comments: [WALKTHROUGH], entries: code, standing }))).toStrictEqual([
      "none",
      "none",
      "none",
    ]);
  });

  it("refuses [] on an open pull request whose record holds no round", () => {
    const standing: WalkthroughStanding = {
      existing: [inline({ threadId: "T_PEER" })],
      kind: "open",
      ownedThreadIds: [],
    };
    expect(decide({ entries: [entry({ path: "src/a.ts" })], standing })).toBe("SELF_REVIEW_REQUIRED");
  });

  it("refuses [] when the record's round owns no thread GitHub returned", () => {
    const standing: WalkthroughStanding = {
      existing: [inline({ threadId: "T_PEER" })],
      kind: "open",
      ownedThreadIds: ["T_GONE"],
    };
    expect(decide({ entries: [entry({ path: "src/a.ts" })], standing })).toBe("SELF_REVIEW_REQUIRED");
  });

  it("allows [] on an open pull request where the record's own round stands", () => {
    const standing: WalkthroughStanding = {
      existing: [inline({ threadId: "T_PEER" }), inline({ threadId: "T_OURS" })],
      kind: "open",
      ownedThreadIds: ["T_OURS"],
    };
    expect(decide({ entries: [entry({ path: "src/a.ts" })], standing })).toBe("none");
  });

  it("refuses [] when the record cannot be read, never falling through to allow", () => {
    const standing: WalkthroughStanding = { detail: "the record is not JSON", kind: "unreadable" };
    const refusal = reviewPrepareSelfReviewError({ comments: [], entries: [entry({ path: "src/a.ts" })], standing })!;
    expect(refusal.code).toBe("SELF_REVIEW_REQUIRED");
    expect(refusal.message).toContain(
      "the self-review record cannot be read, so no round can be shown to stand: the record is not JSON.",
    );
  });

  it("judges both halves of a rename, and counts an uppercase .MD as code", () => {
    const renamed = [entry({ path: "docs/old.md", status: "D" }), entry({ path: "src/new.ts", status: "A" })];
    const shouting = [entry({ path: "README.MD" })];
    expect([decide({ entries: renamed, standing: NEW }), decide({ entries: shouting, standing: NEW })]).toStrictEqual([
      "SELF_REVIEW_REQUIRED",
      "SELF_REVIEW_REQUIRED",
    ]);
  });

  it("names the non-documentation paths sorted and once, the first three, and how many more", () => {
    const entries = ["src/e.ts", "docs/a.md", "src/b.ts", "src/d.ts", "src/c.ts", "src/b.ts"].map((path) =>
      entry({ path }),
    );
    const refusal = reviewPrepareSelfReviewError({ comments: [], entries, standing: NEW })!;
    expect(refusal).toStrictEqual({
      code: "SELF_REVIEW_REQUIRED",
      message:
        "this write posts no inline walkthrough, and the change set touches files that are not documentation " +
        "(src/b.ts, src/c.ts, src/d.ts and 1 more): the pull request is not opened yet. A pull request carries a " +
        "self-review round, so the review would refuse this packet. Run the write verb again with " +
        "`--self-review <form>` (`stack push`, `pr update` or `push`), whose refusal prints this prepare over a " +
        "non-empty --comments file. Nothing was prepared and no review was spent.",
      paths: ["src/b.ts", "src/c.ts", "src/d.ts", "src/e.ts"],
    });
  });
});
