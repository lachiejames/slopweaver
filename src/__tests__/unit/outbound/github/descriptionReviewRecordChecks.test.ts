/*
 * What `review-record` reads back from a packet's head commit before writing a receipt: a ledger held to the packet's
 * own units, and the existing comments re-hashed against the manifest. Over a real committed packet repository.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { textSha256 } from "../../../../outbound/github/descriptionReview.js";
import { existingCommentsMatching } from "../../../../outbound/github/descriptionReviewCommentShapes.js";
import { existingCommentsDigestText } from "../../../../outbound/github/descriptionReviewCommentText.js";
import {
  readReviewedComments,
  requirePacketLedger,
} from "../../../../outbound/github/descriptionReviewRecordChecks.js";
import {
  PACKET_EXISTING_COMMENTS_PATH,
  PACKET_UNITS_PATH,
} from "../../../../outbound/github/descriptionReviewStore.js";
import type {
  DescriptionReviewPreparation,
  ExistingPullRequestComment,
} from "../../../../outbound/github/descriptionReviewTypes.js";
import type { PageReviewCandidate } from "../../../../pages/review.js";
import { reapWorld, releaseReapFixtures, writeReapPreparation } from "../../../descriptionReviewReapFixture.js";
import { gitInTemp } from "../../../tempGitRepo.js";

const COMMENT: ExistingPullRequestComment = {
  authorLogin: "zorvane",
  body: "Does this count a widget twice?",
  createdAtIso: "2026-11-17T00:30:00Z",
  id: "IC_1",
  kind: "issue-comment",
  updatedAtIso: "2026-11-17T00:30:00Z",
  url: "https://github.com/acme/widgets/pull/7#issuecomment-1",
};
const DIGEST = textSha256({ text: existingCommentsDigestText({ comments: [COMMENT] }) });

/** A schema-6 packet whose head commits two units and one existing comment. */
function packet(): { preparation: DescriptionReviewPreparation; repoRoot: string } {
  const { home } = reapWorld();
  const { preparation, repoRoot } = writeReapPreparation({ home, preparationId: "prep-checks" });
  for (const [path, text] of [
    [PACKET_UNITS_PATH, 'title:1\t"fix: a title"\nbody:1\t"Counts once."\n'],
    [PACKET_EXISTING_COMMENTS_PATH, JSON.stringify([COMMENT])],
  ] as const) {
    mkdirSync(dirname(join(repoRoot, path)), { recursive: true });
    writeFileSync(join(repoRoot, path), text);
  }
  gitInTemp({ args: ["add", "-A"], cwd: repoRoot });
  gitInTemp({ args: ["commit", "-qm", "units"], cwd: repoRoot });
  const headSha = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: repoRoot }).trim();
  const manifest = { ...preparation.manifest, existingCommentsSha256: DIGEST };
  return { preparation: { ...preparation, headSha, manifest }, repoRoot };
}

/** A review of the packet answering `evidence`. */
const candidate = ({ evidence }: { evidence: string }): PageReviewCandidate => ({
  baseSha: "1".repeat(40),
  completedAtIso: "2026-11-28T01:05:00.000Z",
  diffSha256: "d".repeat(64),
  evidence,
  headSha: "2".repeat(40),
  id: "pass-1",
  pass: "r1",
  property: { id: "p", statement: "s" },
  repoRoot: "/unused",
  reviewer: "codex",
  summary: "a summary",
  verdict: "CLEAN",
});

afterEach(() => {
  releaseReapFixtures();
});

const EVERY_CHECK_OK = "1:ok 2:ok 3:ok 4:ok 5:ok";

describe("requirePacketLedger", () => {
  it("accepts a schema-6 ledger answering every check of exactly the packet's units", () => {
    const { preparation, repoRoot } = packet();
    const evidence = `title:1 ${EVERY_CHECK_OK}\nbody:1 ${EVERY_CHECK_OK}`;
    expect(unwrap(requirePacketLedger({ candidate: candidate({ evidence }), preparation, repoRoot }))).toBe(true);
  });

  // The shape is the packet's, never the answer's: a schema-5 receipt-to-be is read exactly as it was before the
  // per-check shape existed, and a schema-6 packet admits no one-verdict ledger.
  it("holds a schema-5 packet to one verdict per unit, and a schema-6 packet refuses one", () => {
    const { preparation, repoRoot } = packet();
    const oneVerdict = candidate({ evidence: "title:1 ok\nbody:1 ok" });
    const legacy = { ...preparation, schemaVersion: 5 as const };
    expect(unwrap(requirePacketLedger({ candidate: oneVerdict, preparation: legacy, repoRoot }))).toBe(true);
    expect(
      unwrapErr(
        requirePacketLedger({
          candidate: candidate({ evidence: `title:1 ${EVERY_CHECK_OK}\nbody:1 ${EVERY_CHECK_OK}` }),
          preparation: legacy,
          repoRoot,
        }),
      ).code,
    ).toBe("REVIEW_WRONG_PACKET");
    expect(unwrapErr(requirePacketLedger({ candidate: oneVerdict, preparation, repoRoot })).code).toBe(
      "REVIEW_WRONG_PACKET",
    );
  });

  it("refuses a ledger over other units as a review of another packet", () => {
    const { preparation, repoRoot } = packet();
    const failure = unwrapErr(
      requirePacketLedger({ candidate: candidate({ evidence: `title:1 ${EVERY_CHECK_OK}` }), preparation, repoRoot }),
    );
    expect(failure.code).toBe("REVIEW_WRONG_PACKET");
    expect(failure.message).toBe(
      `review pass-1 is not a review of this packet: its evidence ledger does not account for this packet's ${PACKET_UNITS_PATH} (the ledger leaves out 1 unit(s): body:1), so it was run over other units`,
    );
  });

  it("holds a schema-4 packet to no ledger", () => {
    const { preparation, repoRoot } = packet();
    const legacy = { ...preparation, schemaVersion: 4 as const };
    expect(unwrap(requirePacketLedger({ candidate: candidate({ evidence: "" }), preparation: legacy, repoRoot }))).toBe(
      true,
    );
  });
});

describe("readReviewedComments and existingCommentsMatching", () => {
  it("reads back the comments the manifest hashed", () => {
    const { preparation, repoRoot } = packet();
    expect(unwrap(readReviewedComments({ preparation, repoRoot }))).toStrictEqual([COMMENT]);
  });

  it("refuses comments that do not hash to the manifest's digest", () => {
    const { preparation, repoRoot } = packet();
    const moved = { ...preparation, manifest: { ...preparation.manifest, existingCommentsSha256: "0".repeat(64) } };
    expect(unwrapErr(readReviewedComments({ preparation: moved, repoRoot })).message).toContain(
      "the existing comments do not hash to the manifest's existingCommentsSha256",
    );
  });

  it("refuses a list holding something that is not a comment", () => {
    const notComments = {
      code: "PREPARATION_FAILED",
      message:
        "description review packet: listed: the existing comments are not a list of conversation and inline comments",
    };
    expect(
      unwrapErr(
        existingCommentsMatching({
          existingCommentsSha256: DIGEST,
          source: "listed",
          value: [{ ...COMMENT, kind: "review-comment" }],
        }),
      ),
    ).toStrictEqual(notComments);
    expect(
      unwrapErr(existingCommentsMatching({ existingCommentsSha256: DIGEST, source: "listed", value: {} })),
    ).toStrictEqual(notComments);
  });
});
