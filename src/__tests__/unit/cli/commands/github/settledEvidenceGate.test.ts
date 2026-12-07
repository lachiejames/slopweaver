/**
 * The settled-evidence DECISION past its refusal: a rewrite losing evidence a settled ask named passes under a live
 * grant saying what it waived, and is clear when no settled ask is on the board. The refusal case stays beside the
 * loss cases in `settledEvidenceCore.test.ts`.
 */
import { describe, expect, it } from "vitest";
import { settledEvidenceDecision } from "../../../../../cli/commands/github/settledEvidenceGate.js";
import { LOST_SHOT, row, SHOT } from "./settledEvidenceFixtures.js";

describe("settledEvidenceDecision", () => {
  const lost = LOST_SHOT;

  it("passes under a live grant and says what it waived", () => {
    expect(settledEvidenceDecision({ docs: [row({})], hatchIsOpen: true, ...lost })).toStrictEqual({
      kind: "overridden",
      notice: `OVERRIDDEN via the journalled pr-evidence-loss grant — dropping evidence a settled ask named (settled owner rows: acme-admin-17564-gets-before-and-after-proof; lost: ${SHOT}). Say so in the pull request.`,
    });
  });

  it("is clear when no settled ask is on the board, however much is lost", () => {
    expect(settledEvidenceDecision({ docs: [], hatchIsOpen: false, ...lost })).toStrictEqual({ kind: "clear" });
  });
});
