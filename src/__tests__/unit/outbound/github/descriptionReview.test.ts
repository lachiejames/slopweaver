/*
 * The description review's pure half: what one review is bound to, whether a cited review judged this packet,
 * and the receipt it writes. Whether its reviewer was fresh is `./descriptionReviewFreshness.test.ts`; which receipt
 * opens a write is `./descriptionReviewWriteMatch.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { isTreeDeltaEntry, parseTreeDelta } from "../../../../outbound/github/descriptionChangeDigest.js";
import {
  bindDescriptionReview,
  descriptionReceiptOf,
  manifestDifferences,
  manifestSha256Of,
  nearestReceipt,
  rulesSha256Of,
  textSha256,
} from "../../../../outbound/github/descriptionReview.js";
import { isDescriptionReviewReceipt } from "../../../../outbound/github/descriptionReviewShapes.js";
import {
  DESCRIPTION_REVIEW_PROPERTY,
  DESCRIPTION_REVIEW_PROPERTY_ID,
  EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY,
  type ExistingPullRequestComment,
  OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY,
  SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY,
  UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY,
} from "../../../../outbound/github/descriptionReviewTypes.js";
import {
  candidate,
  DELTA,
  IMAGE_A,
  IMAGE_B,
  manifest,
  OTHER_SESSION,
  preparation,
  receipt,
} from "../../../descriptionReviewReceiptFixture.js";

const FACTS = {
  bodySha256: manifest().bodySha256,
  commentsSha256: manifest().commentsSha256,
  diffSha256: "d".repeat(64),
  titleSha256: manifest().titleSha256,
};

describe("buildDescriptionManifest", () => {
  it("binds the exact title and body bytes by digest", () => {
    const built = manifest();
    expect(built.titleSha256).toBe(textSha256({ text: "fix(outlook): keep the session after consent" }));
    expect(built.bodySha256).toBe(textSha256({ text: "Outlook connect failed after consent for a personal account." }));
  });

  it("is the same packet whatever order the images are given in", () => {
    const forwards = manifestSha256Of({ manifest: manifest({ images: [IMAGE_A, IMAGE_B] }) });
    const backwards = manifestSha256Of({ manifest: manifest({ images: [IMAGE_B, IMAGE_A] }) });
    expect(backwards).toBe(forwards);
    expect(manifest({ images: [IMAGE_B, IMAGE_A] }).images.map((image) => image.receiptId)).toStrictEqual([
      "upload-a",
      "upload-b",
    ]);
  });

  it("is a different packet when one byte of the body changes", () => {
    const before = manifestSha256Of({ manifest: manifest() });
    const after = manifestSha256Of({
      manifest: manifest({ body: "Outlook connect failed after consent for a personal account!" }),
    });
    expect(after).not.toBe(before);
  });

  it("is a different packet when an image's proves line changes", () => {
    const reworded = { ...IMAGE_A, proves: "The connect page loads." };
    expect(manifestSha256Of({ manifest: manifest({ images: [reworded, IMAGE_B] }) })).not.toBe(
      manifestSha256Of({ manifest: manifest() }),
    );
  });
});

describe("isDescriptionReviewReceipt", () => {
  it("takes a receipt that binds the comments", () => {
    expect(isDescriptionReviewReceipt(receipt({ of: manifest() }))).toBe(true);
  });

  it("records the threads its reviewer was told are history, copied from the packet", () => {
    const built = manifest();
    const recorded = descriptionReceiptOf({
      candidate: candidate(),
      preparation: preparation({ historicalReviewThreadIds: ["PRRT_1", "PRRT_2"] }),
      receiptId: "receipt-h",
      recordedAtIso: "2026-11-17T01:06:00.000Z",
      recordedBy: OTHER_SESSION,
      reviewedExistingComments: [],
      reviewedTreeDelta: DELTA,
    });
    expect(recorded.schemaVersion).toBe(5);
    expect(recorded.reviewedExistingComments).toStrictEqual([]);
    expect(recorded.historicalReviewThreadIds).toStrictEqual(["PRRT_1", "PRRT_2"]);
    expect(recorded.reviewedTreeDelta).toStrictEqual(DELTA);
    expect(recorded.manifestSha256).toBe(manifestSha256Of({ manifest: built }));
    expect(isDescriptionReviewReceipt(recorded)).toBe(true);
  });

  it("refuses a schema-5 receipt whose comments are missing or are not the ones its manifest binds", () => {
    const current = receipt({ of: manifest() });
    const { reviewedExistingComments: _comments, ...commentFree } = current;
    const stray: ExistingPullRequestComment = {
      authorLogin: "quillfeather",
      body: "Does this hold for a work account too?",
      createdAtIso: "2026-11-17T00:00:00Z",
      id: "IC_1",
      kind: "issue-comment",
      updatedAtIso: "2026-11-17T00:00:00Z",
      url: "https://github.com/acme/widgets/pull/7#issuecomment-1",
    };
    expect(isDescriptionReviewReceipt(commentFree)).toBe(false);
    expect(isDescriptionReviewReceipt({ ...current, reviewedExistingComments: [stray] })).toBe(false);
    expect(isDescriptionReviewReceipt({ ...commentFree, schemaVersion: 4 })).toBe(true);
    expect(isDescriptionReviewReceipt({ ...current, schemaVersion: 4 })).toBe(false);
  });

  it("refuses a schema-5 receipt whose delta is missing, malformed, or not the change set its manifest binds", () => {
    const current = receipt({ of: manifest() });
    const { reviewedTreeDelta: _delta, ...deltaFree } = current;
    const otherBlob = [{ ...DELTA[0]!, newBlob: "a".repeat(40) }];
    const extraField = [{ ...DELTA[0]!, similarity: "100" }];
    expect(isDescriptionReviewReceipt(deltaFree)).toBe(false);
    expect(isDescriptionReviewReceipt({ ...current, reviewedTreeDelta: otherBlob })).toBe(false);
    expect(isDescriptionReviewReceipt({ ...current, reviewedTreeDelta: extraField })).toBe(false);
    expect(isDescriptionReviewReceipt({ ...current, reviewedTreeDelta: [{ ...DELTA[0]!, status: "R" }] })).toBe(false);
    expect(isDescriptionReviewReceipt({ ...current, reviewedTreeDelta: "M src/outlook/connect.ts" })).toBe(false);
  });

  it("still takes a schema-3 receipt, which stores no delta, and ignores a stray delta field as it always did", () => {
    const { reviewedTreeDelta: _delta, reviewedExistingComments: _comments, ...fields } = receipt({ of: manifest() });
    expect(isDescriptionReviewReceipt({ ...fields, schemaVersion: 3 })).toBe(true);
    expect(isDescriptionReviewReceipt({ ...fields, reviewedTreeDelta: "not a delta", schemaVersion: 3 })).toBe(true);
  });

  it("still takes a schema-2 receipt, recorded before history was shown, which carries no history field", () => {
    const {
      historicalReviewThreadIds: _history,
      reviewedTreeDelta: _delta,
      reviewedExistingComments: _comments,
      ...fields
    } = receipt({ of: manifest() });
    expect(isDescriptionReviewReceipt({ ...fields, schemaVersion: 2 })).toBe(true);
    expect(isDescriptionReviewReceipt({ ...fields, historicalReviewThreadIds: [], schemaVersion: 2 })).toBe(false);
  });

  it("refuses a receipt whose history names a thread twice, or names none at all", () => {
    const current = receipt({ of: manifest() });
    const { historicalReviewThreadIds: _history, ...fields } = current;
    expect(isDescriptionReviewReceipt({ ...current, historicalReviewThreadIds: ["PRRT_1", "PRRT_1"] })).toBe(false);
    expect(isDescriptionReviewReceipt({ ...current, historicalReviewThreadIds: [""] })).toBe(false);
    expect(isDescriptionReviewReceipt(fields)).toBe(false);
  });

  it("refuses a schema-1 receipt, which never certified any comment", () => {
    const current = receipt({ of: manifest() });
    const { commentsSha256: _posted, existingCommentsSha256: _existing, ...legacyManifest } = current.manifest;
    const legacy = { ...current, manifest: { ...legacyManifest, schemaVersion: 1 }, schemaVersion: 1 };
    expect(isDescriptionReviewReceipt(legacy)).toBe(false);
  });
});

describe("rulesSha256Of", () => {
  it("moves when one rule file's bytes move, and not otherwise", () => {
    const files = [
      { contents: "rule one\n", path: "skills/github/reference/pull-requests.md" },
      { contents: "rule two\n", path: ".claude/rules/area-outbound.md" },
    ];
    const same = rulesSha256Of({ files: files.map((file) => ({ ...file })) });
    const edited = rulesSha256Of({ files: [files[0]!, { ...files[1]!, contents: "rule two, amended\n" }] });
    expect(rulesSha256Of({ files })).toBe(same);
    expect(edited).not.toBe(same);
  });
});

describe("manifestDifferences", () => {
  it("names every part that differs and nothing else", () => {
    const want = manifest({ body: "a new body", changeDigest: "e".repeat(64) });
    expect(manifestDifferences({ have: manifest(), want })).toStrictEqual([
      "the body changed",
      "the change set's content changed",
    ]);
  });

  it("names the title, images and rules", () => {
    const want = manifest({ images: [IMAGE_A], rulesSha256: "s".repeat(64), title: "fix(outlook): another title" });
    expect(manifestDifferences({ have: manifest(), want })).toStrictEqual([
      "the title changed",
      "the images changed",
      "the written rules changed",
    ]);
  });

  it("is empty for the same packet", () => {
    expect(manifestDifferences({ have: manifest(), want: manifest() })).toStrictEqual([]);
  });
});

describe("bindDescriptionReview", () => {
  it("binds a review whose commits, diff, title and body are the packet's", () => {
    const bound = unwrap(bindDescriptionReview({ candidate: candidate(), facts: FACTS, preparation: preparation() }));
    expect(bound.candidate.id).toBe("pass-1");
    expect(bound.preparation.preparationId).toBe("prep-1");
  });

  // A schema-5 packet was prepared under the one-verdict ledger, so a review of it answers that property and no
  // other, and a schema-6 packet the per-check one: neither packet binds the other's property.
  it("binds a schema-5 packet's review to the one-verdict property, and refuses the per-check one", () => {
    const stored = { ...preparation(), schemaVersion: 5 as const };
    const oneVerdict = candidate({
      property: { id: DESCRIPTION_REVIEW_PROPERTY_ID, statement: UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY },
    });
    expect(
      unwrap(bindDescriptionReview({ candidate: oneVerdict, facts: FACTS, preparation: stored })).preparation
        .schemaVersion,
    ).toBe(5);
    expect(unwrapErr(bindDescriptionReview({ candidate: candidate(), facts: FACTS, preparation: stored })).code).toBe(
      "REVIEW_WRONG_PACKET",
    );
    expect(
      unwrapErr(bindDescriptionReview({ candidate: oneVerdict, facts: FACTS, preparation: preparation() })).code,
    ).toBe("REVIEW_WRONG_PACKET");
  });

  // A schema-6 packet was prepared before check 3 expected the pull request's own repository, so a review of it
  // answers the unqualified property, and a schema-7 packet only the qualified one.
  it("binds a schema-6 packet's review to the unqualified property, and refuses the schema-7 one", () => {
    const stored = { ...preparation(), schemaVersion: 6 as const };
    const unqualified = candidate({
      property: { id: DESCRIPTION_REVIEW_PROPERTY_ID, statement: DESCRIPTION_REVIEW_PROPERTY },
    });
    expect(
      unwrap(bindDescriptionReview({ candidate: unqualified, facts: FACTS, preparation: stored })).preparation
        .schemaVersion,
    ).toBe(6);
    expect(unwrapErr(bindDescriptionReview({ candidate: candidate(), facts: FACTS, preparation: stored })).code).toBe(
      "REVIEW_WRONG_PACKET",
    );
    expect(
      unwrapErr(bindDescriptionReview({ candidate: unqualified, facts: FACTS, preparation: preparation() })).code,
    ).toBe("REVIEW_WRONG_PACKET");
  });

  // A schema-7 packet was prepared before the rules check split in two, so a review of it answers the five-check
  // property it printed, and a schema-8 packet only the six-check one.
  it("binds a schema-7 packet's review to the five-check property, and refuses the six-check one", () => {
    const stored = { ...preparation(), schemaVersion: 7 as const };
    const fiveCheck = candidate({
      property: { id: DESCRIPTION_REVIEW_PROPERTY_ID, statement: OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY },
    });
    expect(
      unwrap(bindDescriptionReview({ candidate: fiveCheck, facts: FACTS, preparation: stored })).preparation
        .schemaVersion,
    ).toBe(7);
    expect(unwrapErr(bindDescriptionReview({ candidate: candidate(), facts: FACTS, preparation: stored })).code).toBe(
      "REVIEW_WRONG_PACKET",
    );
    expect(
      unwrapErr(bindDescriptionReview({ candidate: fiveCheck, facts: FACTS, preparation: preparation() })).code,
    ).toBe("REVIEW_WRONG_PACKET");
  });

  // A schema-9 packet's check 3 expects only the repository's exact address, so a review of it answers that property,
  // and a schema-8 packet, whose check 3 expected the bare owner or name, keeps the property it printed.
  it("binds a schema-9 packet's review to the exact-address property, and refuses the schema-8 one either way", () => {
    const exactAddress = candidate({
      property: {
        id: DESCRIPTION_REVIEW_PROPERTY_ID,
        statement: EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY,
      },
    });
    const sixCheck = candidate({
      property: { id: DESCRIPTION_REVIEW_PROPERTY_ID, statement: SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY },
    });
    const legacy = { ...preparation(), schemaVersion: 8 as const };
    expect([
      unwrap(bindDescriptionReview({ candidate: exactAddress, facts: FACTS, preparation: preparation() })).preparation
        .schemaVersion,
      unwrap(bindDescriptionReview({ candidate: sixCheck, facts: FACTS, preparation: legacy })).preparation
        .schemaVersion,
      unwrapErr(bindDescriptionReview({ candidate: sixCheck, facts: FACTS, preparation: preparation() })).code,
      unwrapErr(bindDescriptionReview({ candidate: exactAddress, facts: FACTS, preparation: legacy })).code,
    ]).toStrictEqual([9, 8, "REVIEW_WRONG_PACKET", "REVIEW_WRONG_PACKET"]);
  });

  it("refuses a review that answered a narrower property", () => {
    const narrow = candidate({ property: { id: DESCRIPTION_REVIEW_PROPERTY_ID, statement: "the title is short" } });
    const failure = unwrapErr(bindDescriptionReview({ candidate: narrow, facts: FACTS, preparation: preparation() }));
    expect(failure.code).toBe("REVIEW_WRONG_PACKET");
    expect(failure.message).toContain("not the property `review-prepare` printed for this packet");
  });

  it("refuses a review that answered the six questions without owing every violation", () => {
    const beforeEveryViolation = SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY.slice(
      0,
      SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY.indexOf(" For this property: "),
    );
    const stale = candidate({ property: { id: DESCRIPTION_REVIEW_PROPERTY_ID, statement: beforeEveryViolation } });
    const failure = unwrapErr(bindDescriptionReview({ candidate: stale, facts: FACTS, preparation: preparation() }));
    expect(
      beforeEveryViolation.endsWith("so open each one images.json names in the repository the review names."),
    ).toBe(true);
    expect(failure.code).toBe("REVIEW_WRONG_PACKET");
  });

  it("refuses a new review of a schema-2 packet, whose evidence sits outside the diff, naming the re-prepare", () => {
    const { historicalReviewThreadIds: _history, ...historyFree } = preparation();
    const stored = { ...historyFree, schemaVersion: 2 as const };
    const failure = unwrapErr(bindDescriptionReview({ candidate: candidate(), facts: FACTS, preparation: stored }));
    expect(failure.code).toBe("REVIEW_WRONG_PACKET");
    expect(failure.message).toContain(
      "its packet prep-1 keeps its evidence at the base commit, outside the diff; run `github pr review-prepare` again",
    );
  });

  it("refuses a new review of a schema-3 packet, which showed no thread's history, naming the re-prepare", () => {
    const { historicalReviewThreadIds: _history, ...historyFree } = preparation();
    const stored = { ...historyFree, schemaVersion: 3 as const };
    const failure = unwrapErr(bindDescriptionReview({ candidate: candidate(), facts: FACTS, preparation: stored }));
    expect(failure.code).toBe("REVIEW_WRONG_PACKET");
    expect(failure.message).toContain(
      "its packet prep-1 shows no review thread's history, so a resolved comment reads as live; run `github pr review-prepare` again",
    );
  });

  it("refuses a review of other commits", () => {
    const other = candidate({ headSha: "3".repeat(40) });
    const failure = unwrapErr(bindDescriptionReview({ candidate: other, facts: FACTS, preparation: preparation() }));
    expect(failure.message).toContain("are not the ones `github pr review-prepare` committed");
  });

  it("refuses a review whose diff does not reproduce from the commits", () => {
    const facts = { ...FACTS, diffSha256: "9".repeat(64) };
    const failure = unwrapErr(bindDescriptionReview({ candidate: candidate(), facts, preparation: preparation() }));
    expect(failure.message).toContain("the packet was edited before the review ran");
  });

  it("refuses a head commit whose comments are not the prepared ones", () => {
    const facts = { ...FACTS, commentsSha256: "7".repeat(64) };
    const failure = unwrapErr(bindDescriptionReview({ candidate: candidate(), facts, preparation: preparation() }));
    expect(failure.code).toBe("REVIEW_WRONG_PACKET");
    expect(failure.message).toContain("the comments at its head commit are not the ones that were prepared");
  });

  it("refuses a head commit whose body is not the prepared description", () => {
    const facts = { ...FACTS, bodySha256: "8".repeat(64) };
    const failure = unwrapErr(bindDescriptionReview({ candidate: candidate(), facts, preparation: preparation() }));
    expect(failure.message).toContain("is not the description that was prepared");
  });
});

describe("nearestReceipt", () => {
  it("prefers a review of the same text over a newer review of other text", () => {
    const want = manifest({ changeDigest: "e".repeat(64) });
    const sameText = receipt({ of: manifest(), receiptId: "same-text", recordedAtIso: "2026-11-17T01:00:00.000Z" });
    const newer = receipt({
      of: manifest({ body: "other" }),
      receiptId: "newer",
      recordedAtIso: "2026-11-17T02:00:00.000Z",
    });
    expect(nearestReceipt({ receipts: [newer, sameText], want })!.receiptId).toBe("same-text");
  });

  it("ignores another repository's reviews", () => {
    const foreign = receipt({ of: { ...manifest(), repository: "acme/other" } });
    expect(nearestReceipt({ receipts: [foreign], want: manifest() })).toBe(undefined);
  });
});

describe("parseTreeDelta and isTreeDeltaEntry", () => {
  const raw =
    `:100644 100644 ${"1".repeat(40)} ${"2".repeat(40)} M\0src/a.ts\0` +
    `:000000 100755 ${"0".repeat(40)} ${"3".repeat(40)} A\0bin/run\0`;

  it("refuses a record it cannot read rather than skipping it", () => {
    const failure = unwrapErr(parseTreeDelta({ raw: ":100644 100644 short short R100\0a\0b\0" }));
    expect(failure.code).toBe("CHANGE_DIGEST_FAILED");
    expect(failure.message).toContain("unreadable tree-delta record");
  });

  it("takes as a stored entry only a path a delta line could carry, so no line terminator passes", () => {
    const entry = unwrap(parseTreeDelta({ raw }))[0]!;
    const paths = ["src/a.ts", "docs/\rguide.md", "docs/ guide.md", "docs/\nguide.md", ""];
    expect(paths.map((path) => isTreeDeltaEntry({ ...entry, path }))).toStrictEqual([true, false, false, false, false]);
  });
});
