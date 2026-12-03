/*
 * The per-unit carry once the push posted the round a source reviewed: the comments it read as outgoing are now
 * existing ones, and nothing else about them may differ. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import type {
  DescriptionReviewComment,
  ExistingPullRequestComment,
} from "../../../../outbound/github/descriptionReviewTypes.js";
import {
  decideUnitCarry,
  newestUnitCarrySource,
  type UnitCarryContext,
  type UnitLedgerSource,
} from "../../../../outbound/github/descriptionReviewUnitCarry.js";
import { CONTEXT, fresh, manifestOf, source, stored, UNIT_LOCAL } from "../../../descriptionReviewUnitCarryFixture.js";
import { inline, OPEN, postedWalkthrough, REMARK, WALKTHROUGH } from "./commentCarryFixtures.js";

describe("newestUnitCarrySource after the push posted the round a source reviewed", () => {
  const units = [stored({ id: "body:1", text: "Line." })];
  /** A source that read `reviewed` already on the pull request and the walkthrough as the write's own. */
  const before = ({ reviewed = [] }: { reviewed?: readonly ExistingPullRequestComment[] } = {}): UnitLedgerSource =>
    source({
      manifest: manifestOf({ body: "older body", comments: WALKTHROUGH, existingComments: reviewed }),
      reviewedExistingComments: reviewed,
      units,
    });
  /** The fresh review once the pull request holds `existing`, posting `outgoing` (none unless given). */
  const after = ({
    existing,
    outgoing = [],
  }: {
    existing: readonly ExistingPullRequestComment[];
    outgoing?: readonly DescriptionReviewComment[];
  }): UnitCarryContext => ({
    ...CONTEXT,
    existingComments: existing,
    manifest: manifestOf({ body: "fresh body", comments: outgoing, existingComments: existing }),
  });
  const pick = ({
    context,
    from,
  }: {
    context: UnitCarryContext;
    from: UnitLedgerSource;
  }): UnitLedgerSource | undefined => newestUnitCarrySource({ context, sources: [from] });

  it("takes a source when its reviewed outgoing round is now one posted GitHub review", () => {
    expect(pick({ context: after({ existing: postedWalkthrough() }), from: before() })!.receiptId).toBe("R_1");
  });

  it("carries an unchanged unit's check over the posted round, and the verdict turns CLEAN", () => {
    const from = source({
      manifest: manifestOf({ body: "older body", comments: WALKTHROUGH }),
      units: [stored({ id: "body:1", text: "Old sentence." }), stored({ id: "body:2", text: "Kept." })],
    });
    const freshUnits = [
      fresh({ id: "body:1", text: "New sentence." }),
      fresh({ broken: [5], id: "body:2", text: "Kept." }),
    ];
    const decision = decideUnitCarry({
      context: after({ existing: postedWalkthrough() }),
      freshUnits,
      sources: [from],
      unitLocalChecks: UNIT_LOCAL,
    });
    expect([decision.sourceReceiptId, decision.carried.map((one) => one.unitId), decision.verdict]).toStrictEqual([
      "R_1",
      ["body:2"],
      "CLEAN",
    ]);
  });

  it("takes a source when a comment it read only became resolved beside the posted round", () => {
    const resolved = inline({ id: "RC_1", threadResolved: true });
    const context = after({ existing: [resolved, ...postedWalkthrough()] });
    expect(pick({ context, from: before({ reviewed: [OPEN] }) })!.receiptId).toBe("R_1");
  });

  it("refuses a live comment added beside the posted round", () => {
    expect(pick({ context: after({ existing: [...postedWalkthrough(), REMARK] }), from: before() })).toBe(undefined);
  });

  it("refuses a comment it read that was edited and then resolved beside the posted round", () => {
    const edited = inline({ body: "an edited comment", id: "RC_1", threadResolved: true });
    const context = after({ existing: [edited, ...postedWalkthrough()] });
    expect(pick({ context, from: before({ reviewed: [OPEN] }) })).toBe(undefined);
  });

  it("refuses a reworded posted round", () => {
    const [first, second] = postedWalkthrough();
    const reworded = { ...second!, body: "a reworded walkthrough comment" };
    expect(pick({ context: after({ existing: [first!, reworded] }), from: before() })).toBe(undefined);
  });

  it("refuses two GitHub reviews that each reproduce the reviewed round", () => {
    const again = WALKTHROUGH.map((comment, index) =>
      inline({
        body: comment.body,
        id: `RC_Q${String(index)}`,
        originalLine: comment.line,
        path: comment.path,
        pullRequestReviewId: "PRR_10",
      }),
    );
    expect(pick({ context: after({ existing: [...postedWalkthrough(), ...again] }), from: before() })).toBe(undefined);
  });

  it("refuses when the fresh write posts the reviewed round again", () => {
    const context = after({ existing: postedWalkthrough(), outgoing: WALKTHROUGH });
    expect(pick({ context, from: before() })).toBe(undefined);
  });
});
