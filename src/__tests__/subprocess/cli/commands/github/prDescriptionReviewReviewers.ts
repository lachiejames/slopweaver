/*
 * The reviewers a description-review world hands its verbs: a Codex pass record or a Claude fallback receipt built over
 * a prepared packet's own commits, each answering with a ledger over the units the packet committed
 * (`./prDescriptionReviewWorld.ts` stores them behind the deps seam).
 */
import type { ClaudeFallbackReviewReceipt } from "../../../../../codex/fallbackReview.js";
import type { CodexArtifactRecord } from "../../../../../codex/types.js";
import { unwrap } from "../../../../../lib/result.js";
import { PACKET_UNITS_PATH, packetCommitFacts } from "../../../../../outbound/github/descriptionReviewStore.js";
import {
  DESCRIPTION_REVIEW_PROPERTY_ID,
  OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY,
  type StoredDescriptionReviewPreparation,
} from "../../../../../outbound/github/descriptionReviewTypes.js";
import { parseDescriptionReviewUnits } from "../../../../../outbound/github/descriptionReviewUnits.js";
import { FIXTURE_REVIEW_SCOPE, fixtureCodexRecord, fixtureFallbackReceipt } from "../../../../pageReviewFixture.js";
import { gitInTemp } from "../../../../tempGitRepo.js";

/** The property every reviewer here answers. */
const PROPERTY = { id: DESCRIPTION_REVIEW_PROPERTY_ID, statement: OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY };

/** A packet the writing session prepared, and what it wrote. */
export interface PreparedPacket {
  readonly exit: number;
  readonly preparation: StoredDescriptionReviewPreparation;
  readonly repoRoot: string;
}

/** The commits and diff digest a reviewer of this packet would record. */
function scopeOf({ preparation, repoRoot }: PreparedPacket): { baseSha: string; diffSha256: string; headSha: string } {
  const { baseSha, headSha } = preparation;
  const facts = unwrap(packetCommitFacts({ baseSha, headSha, repoRoot }));
  return { baseSha, diffSha256: facts.diffSha256, headSha };
}

/**
 * The evidence a reviewer of this packet owes: a ledger naming every unit in its committed `description/units.txt`,
 * each answering all five checks, the first unit breaking check 1 when the verdict is BROKEN.
 */
function ledgerOver({ preparation, repoRoot, verdict }: PreparedPacket & { verdict: "CLEAN" | "BROKEN" }): string {
  const text = gitInTemp({ args: ["cat-file", "blob", `${preparation.headSha}:${PACKET_UNITS_PATH}`], cwd: repoRoot });
  const units = unwrap(parseDescriptionReviewUnits({ text: `${text}\n` }));
  return units
    .map((unit, index) =>
      verdict === "BROKEN" && index === 0
        ? `${unit.id} 1:broken 2:ok 3:ok 4:ok 5:ok -- the claim is not in change/`
        : `${unit.id} 1:ok 2:ok 3:ok 4:ok 5:ok`,
    )
    .join("\n");
}

/**
 * A Codex pass record over the packet, answering the verdict asked for with a ledger over its units.
 *
 * @param packet the prepared packet, the artifact id to store under, and the verdict to answer
 * @returns the pass record
 */
export function codexPassRecord(
  packet: PreparedPacket & { artifactId: string; verdict: "CLEAN" | "BROKEN" },
): CodexArtifactRecord {
  const { baseSha, diffSha256, headSha } = scopeOf(packet);
  const scope = { ...FIXTURE_REVIEW_SCOPE, baseRef: baseSha, baseSha, diffSha256, headSha, property: PROPERTY };
  const answer = {
    counterexample: packet.verdict === "BROKEN" ? "1. title:1 breaks check 1: the claim is not in change/" : "",
    evidence: ledgerOver(packet),
    propertyId: DESCRIPTION_REVIEW_PROPERTY_ID,
    summary: `the description is ${packet.verdict}.`,
    verdict: packet.verdict,
  };
  const outcome = { answer, kind: "answered" as const, rawFinalResponse: "{}" };
  return { ...fixtureCodexRecord({ artifactId: packet.artifactId, outcome, scope }), repoRoot: packet.repoRoot };
}

/**
 * A Claude fallback receipt over the packet.
 *
 * @param packet the prepared packet and the receipt id to mint
 * @returns the receipt, its evidence a ledger over the packet's units
 */
export function fallbackReceiptOver(packet: PreparedPacket & { receiptId: string }): ClaudeFallbackReviewReceipt {
  const base = fixtureFallbackReceipt({ receiptId: packet.receiptId, requestId: `${packet.receiptId}-request` });
  const { baseSha, diffSha256, headSha } = scopeOf(packet);
  const request = { ...base.request, baseRef: baseSha, baseSha, diffSha256, headSha, property: PROPERTY };
  return {
    ...base,
    answer: {
      ...base.answer,
      evidence: ledgerOver({ ...packet, verdict: base.answer.verdict }),
      propertyId: DESCRIPTION_REVIEW_PROPERTY_ID,
    },
    request: { ...request, repoRoot: packet.repoRoot },
  };
}
