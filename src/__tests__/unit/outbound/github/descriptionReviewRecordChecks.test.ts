/*
 * What `review-record` reads back from a packet's head commit before writing a receipt: a ledger held to the packet's
 * own units, every unit as a schema-8 ledger answered it with the README's digest, and the existing comments
 * re-hashed against the manifest. Over a real committed packet repository.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { patchIdentitySha256 } from "../../../../codex/patchIdentity.js";
import { unwrap, unwrapErr } from "../../../../lib/result.js";
import type { TreeDeltaEntry } from "../../../../outbound/github/descriptionChangeDigest.js";
import { textSha256 } from "../../../../outbound/github/descriptionReview.js";
import { existingCommentsMatching } from "../../../../outbound/github/descriptionReviewCommentShapes.js";
import { existingCommentsDigestText } from "../../../../outbound/github/descriptionReviewCommentText.js";
import {
  readReviewedComments,
  readReviewedPatchEvidence,
  requirePacketLedger,
} from "../../../../outbound/github/descriptionReviewRecordChecks.js";
import {
  PACKET_DIFF_PATH,
  PACKET_EXISTING_COMMENTS_PATH,
  PACKET_README_PATH,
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
const README = "# A pull-request description review\n\nAnswer all six.\n";

/** A schema-8 packet whose head commits a README, two units and one existing comment. */
function packet(): { preparation: DescriptionReviewPreparation; repoRoot: string } {
  const { home } = reapWorld();
  const { preparation, repoRoot } = writeReapPreparation({ home, preparationId: "prep-checks" });
  for (const [path, text] of [
    [PACKET_README_PATH, README],
    [PACKET_UNITS_PATH, 'title:1\t"fix: a title"\nbody:1\t"Counts once."\n'],
    [PACKET_EXISTING_COMMENTS_PATH, JSON.stringify([COMMENT])],
  ] as const) {
    mkdirSync(dirname(join(repoRoot, path)), { recursive: true });
    writeFileSync(join(repoRoot, path), text);
  }
  gitInTemp({ args: ["add", "-A"], cwd: repoRoot });
  gitInTemp({
    args: ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "units"],
    cwd: repoRoot,
  });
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
  verdict: evidence.includes("broken") ? "BROKEN" : "CLEAN",
});

afterEach(() => {
  releaseReapFixtures();
});

const FIVE_OK = "1:ok 2:ok 3:ok 4:ok 5:ok";
const SIX_OK = "1:ok 2:ok 3:ok 4:ok 5:ok 6:ok";

describe("requirePacketLedger", () => {
  it("hands back every unit of a schema-8 ledger and the README's digest", () => {
    const { preparation: written, repoRoot } = packet();
    const preparation = { ...written, schemaVersion: 8 as const };
    const evidence = `title:1 ${SIX_OK}\nbody:1 1:ok 2:ok 3:ok 4:ok 5:broken 6:ok -- two facts in one sentence`;
    expect(unwrap(requirePacketLedger({ candidate: candidate({ evidence }), preparation, repoRoot }))).toStrictEqual({
      freshUnits: [
        { checks: ["ok", "ok", "ok", "ok", "ok", "ok"], id: "title:1", text: "fix: a title", why: null },
        {
          checks: ["ok", "ok", "ok", "ok", "broken", "ok"],
          id: "body:1",
          text: "Counts once.",
          why: "two facts in one sentence",
        },
      ],
      kind: "six-check",
      packetReadmeSha256: textSha256({ text: README }),
      preparationSchemaVersion: 8,
    });
  });

  it("holds a schema-9 packet to the same six checks and names schema 9 as the one its review answered", () => {
    const { preparation, repoRoot } = packet();
    const exactAddress = { ...preparation, schemaVersion: 9 as const };
    const sixCheck = candidate({ evidence: `title:1 ${SIX_OK}\nbody:1 ${SIX_OK}` });
    const fiveCheck = candidate({ evidence: `title:1 ${FIVE_OK}\nbody:1 ${FIVE_OK}` });
    expect(unwrap(requirePacketLedger({ candidate: sixCheck, preparation: exactAddress, repoRoot }))).toMatchObject({
      kind: "six-check",
      preparationSchemaVersion: 9,
    });
    expect(unwrapErr(requirePacketLedger({ candidate: fiveCheck, preparation: exactAddress, repoRoot })).code).toBe(
      "REVIEW_WRONG_PACKET",
    );
  });

  // The shape is the packet's, never the answer's: a schema-7 packet is read exactly as before the six-check shape
  // existed and stores no unit, and a schema-8 packet admits no five-check ledger.
  it("holds a schema-7 packet to five checks and stores nothing, and a schema-8 packet refuses five", () => {
    const { preparation, repoRoot } = packet();
    const fiveCheck = candidate({ evidence: `title:1 ${FIVE_OK}\nbody:1 ${FIVE_OK}` });
    const legacy = { ...preparation, schemaVersion: 7 as const };
    const sixCheckPacket = { ...preparation, schemaVersion: 8 as const };
    expect(unwrap(requirePacketLedger({ candidate: fiveCheck, preparation: legacy, repoRoot }))).toStrictEqual({
      kind: "none",
    });
    expect(unwrapErr(requirePacketLedger({ candidate: fiveCheck, preparation: sixCheckPacket, repoRoot })).code).toBe(
      "REVIEW_WRONG_PACKET",
    );
  });

  it("holds a schema-5 packet to one verdict per unit, and a schema-6 packet refuses one", () => {
    const { preparation, repoRoot } = packet();
    const oneVerdict = candidate({ evidence: "title:1 ok\nbody:1 ok" });
    expect(
      unwrap(
        requirePacketLedger({ candidate: oneVerdict, preparation: { ...preparation, schemaVersion: 5 }, repoRoot }),
      ),
    ).toStrictEqual({ kind: "none" });
    expect(
      unwrapErr(
        requirePacketLedger({
          candidate: candidate({ evidence: `title:1 ${FIVE_OK}\nbody:1 ${FIVE_OK}` }),
          preparation: { ...preparation, schemaVersion: 5 },
          repoRoot,
        }),
      ).code,
    ).toBe("REVIEW_WRONG_PACKET");
    expect(
      unwrapErr(
        requirePacketLedger({ candidate: oneVerdict, preparation: { ...preparation, schemaVersion: 6 }, repoRoot }),
      ).code,
    ).toBe("REVIEW_WRONG_PACKET");
  });

  it("refuses a ledger over other units as a review of another packet", () => {
    const { preparation, repoRoot } = packet();
    const failure = unwrapErr(
      requirePacketLedger({ candidate: candidate({ evidence: `title:1 ${SIX_OK}` }), preparation, repoRoot }),
    );
    expect(failure.code).toBe("REVIEW_WRONG_PACKET");
    expect(failure.message).toBe(
      `review pass-1 is not a review of this packet: its evidence ledger does not account for this packet's ${PACKET_UNITS_PATH} (the ledger leaves out 1 unit(s): body:1), so it was run over other units`,
    );
  });

  it("holds a schema-4 packet to no ledger", () => {
    const { preparation, repoRoot } = packet();
    const legacy = { ...preparation, schemaVersion: 4 as const };
    expect(
      unwrap(requirePacketLedger({ candidate: candidate({ evidence: "" }), preparation: legacy, repoRoot })),
    ).toStrictEqual({ kind: "none" });
  });
});

describe("readReviewedPatchEvidence", () => {
  const DIFF = [
    "diff --git a/src/a.ts b/src/a.ts",
    "index 1111111..2222222 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    "@@ -1 +1 @@",
    "-export const a = 1;",
    "+export const a = 2;",
    "",
  ].join("\n");
  const ENTRY: TreeDeltaEntry = {
    newBlob: "2".repeat(40),
    newMode: "100644",
    oldBlob: "1".repeat(40),
    oldMode: "100644",
    path: "src/a.ts",
    status: "M",
  };

  /** The packet above with `diff` committed as the patch its reviewer read. */
  function packetWithDiff({ diff }: { diff: string }): {
    preparation: DescriptionReviewPreparation;
    repoRoot: string;
  } {
    const { preparation, repoRoot } = packet();
    mkdirSync(dirname(join(repoRoot, PACKET_DIFF_PATH)), { recursive: true });
    writeFileSync(join(repoRoot, PACKET_DIFF_PATH), diff);
    gitInTemp({ args: ["add", "-A"], cwd: repoRoot });
    gitInTemp({
      args: ["-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "diff"],
      cwd: repoRoot,
    });
    const headSha = gitInTemp({ args: ["rev-parse", "HEAD"], cwd: repoRoot }).trim();
    return { preparation: { ...preparation, headSha }, repoRoot };
  }

  it("reads the patch the packet committed and binds its identity over the reviewed delta", () => {
    const { preparation, repoRoot } = packetWithDiff({ diff: DIFF });
    expect(unwrap(readReviewedPatchEvidence({ preparation, repoRoot, reviewedTreeDelta: [ENTRY] }))).toStrictEqual({
      binaryPaths: [],
      patchIdentitySha256: patchIdentitySha256({ diffText: DIFF }),
    });
  });

  it("refuses a patch that names no file over a delta that touches one, naming the packet file", () => {
    const { preparation, repoRoot } = packetWithDiff({ diff: "" });
    const failure = unwrapErr(readReviewedPatchEvidence({ preparation, repoRoot, reviewedTreeDelta: [ENTRY] }));
    expect([failure.code, failure.message.includes(`${PACKET_DIFF_PATH}: the patch names no file`)]).toStrictEqual([
      "PREPARATION_FAILED",
      true,
    ]);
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
