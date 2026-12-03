/*
 * The reviewers a description-review world hands its verbs: a Codex pass record or a Claude fallback receipt built over
 * a prepared packet's own commits, each answering with a ledger over the units the packet committed
 * (`./prDescriptionReviewWorld.ts` stores them behind the deps seam).
 */
import type { ClaudeFallbackReviewReceipt } from "../../../../../codex/fallbackReview.js";
import type { CodexArtifactRecord } from "../../../../../codex/types.js";
import { unwrap } from "../../../../../lib/result.js";
import { isSentenceUnitId } from "../../../../../outbound/github/descriptionReviewSentences.js";
import { PACKET_UNITS_PATH, packetCommitFacts } from "../../../../../outbound/github/descriptionReviewStore.js";
import {
  DESCRIPTION_REVIEW_PROPERTY_ID,
  SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY,
  type StoredDescriptionReviewPreparation,
} from "../../../../../outbound/github/descriptionReviewTypes.js";
import { parseDescriptionReviewUnits } from "../../../../../outbound/github/descriptionReviewUnits.js";
import { FIXTURE_REVIEW_SCOPE, fixtureCodexRecord, fixtureFallbackReceipt } from "../../../../pageReviewFixture.js";
import { gitInTemp } from "../../../../tempGitRepo.js";

/** The property every reviewer here answers. */
const PROPERTY = {
  id: DESCRIPTION_REVIEW_PROPERTY_ID,
  statement: SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY,
};

/** A packet the writing session prepared, and what it wrote. */
export interface PreparedPacket {
  readonly exit: number;
  readonly preparation: StoredDescriptionReviewPreparation;
  readonly repoRoot: string;
}

/** One check a BROKEN reviewer marks broken on one unit, by the unit's text. */
export interface BrokenCheck {
  readonly text: string;
  readonly check: number;
}

/** The commits and diff digest a reviewer of this packet would record. */
function scopeOf({ preparation, repoRoot }: PreparedPacket): { baseSha: string; diffSha256: string; headSha: string } {
  const { baseSha, headSha } = preparation;
  const facts = unwrap(packetCommitFacts({ baseSha, headSha, repoRoot }));
  return { baseSha, diffSha256: facts.diffSha256, headSha };
}

/**
 * One ledger line: a sentence id answers its fact count and four rulings, all ok, and a unit answers all six checks,
 * `broken` marked broken with a reason. A broken check 1 needs no sentence ruling broken beside it.
 */
function ledgerLine({ id, broken }: { id: string; broken: number | undefined }): string {
  if (isSentenceUnitId({ id })) {
    return `${id} facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok`;
  }
  const checks = [1, 2, 3, 4, 5, 6].map((check) => `${String(check)}:${check === broken ? "broken" : "ok"}`).join(" ");
  return broken === undefined ? `${id} ${checks}` : `${id} ${checks} -- the claim is not in change/`;
}

/**
 * The evidence a reviewer of this packet owes: a ledger naming every unit in its committed `description/units.txt`,
 * each answering all six checks. A BROKEN one breaks the check `brokenAt` names on the unit carrying that text, else
 * check 1 of the first unit.
 */
function ledgerOver({
  preparation,
  repoRoot,
  verdict,
  brokenAt,
}: PreparedPacket & { verdict: "CLEAN" | "BROKEN"; brokenAt?: BrokenCheck }): string {
  const text = gitInTemp({ args: ["cat-file", "blob", `${preparation.headSha}:${PACKET_UNITS_PATH}`], cwd: repoRoot });
  const units = unwrap(parseDescriptionReviewUnits({ text: `${text}\n` }));
  return units
    .map((unit, index) => {
      if (verdict === "CLEAN") {
        return ledgerLine({ broken: undefined, id: unit.id });
      }
      if (brokenAt === undefined) {
        return ledgerLine({ broken: index === 0 ? 1 : undefined, id: unit.id });
      }
      // A sentence can carry its unit's exact text, so only a unit line takes the broken check.
      const named = unit.text === brokenAt.text && !isSentenceUnitId({ id: unit.id });
      return ledgerLine({ broken: named ? brokenAt.check : undefined, id: unit.id });
    })
    .join("\n");
}

/**
 * A Codex pass record over the packet, answering the verdict asked for with a ledger over its units.
 *
 * @param packet the prepared packet, the artifact id to store under, the verdict to answer, and for a BROKEN one
 *   optionally which check of which unit it breaks
 * @returns the pass record
 */
export function codexPassRecord(
  packet: PreparedPacket & { artifactId: string; verdict: "CLEAN" | "BROKEN"; brokenAt?: BrokenCheck },
): CodexArtifactRecord {
  const { baseSha, diffSha256, headSha } = scopeOf(packet);
  const scope = { ...FIXTURE_REVIEW_SCOPE, baseRef: baseSha, baseSha, diffSha256, headSha, property: PROPERTY };
  const answer = {
    counterexample: packet.verdict === "BROKEN" ? "1. a unit breaks a check: the claim is not in change/" : "",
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
