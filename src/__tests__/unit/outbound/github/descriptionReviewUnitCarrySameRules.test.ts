/*
 * The per-unit carry from a source under the same review rules over other evidence: only checks 5 and 6 may carry
 * from one, check 5 on the unit's own id and text, check 6 only when no unit in its section changed (the explainer's
 * section only when no unit changed at all; `descriptionReviewUnitCarryDecide.test.ts` holds the section cases). The carry decision over the
 * same evidence is `descriptionReviewUnitCarry.test.ts`. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { decideUnitCarry, type FreshReviewedUnit } from "../../../../outbound/github/descriptionReviewUnitCarry.js";
import {
  CONTEXT,
  DEPENDENCIES,
  fresh,
  MOVED_PATCH,
  manifestOf,
  REVIEWED_EDIT,
  source,
  stored,
} from "../../../descriptionReviewUnitCarryFixture.js";

/** The edit a source read before a one-file fix moved the change set: other evidence than {@link CONTEXT}'s. */
const MOVED_CHANGE = { entries: [REVIEWED_EDIT], patch: MOVED_PATCH };

describe("decideUnitCarry from a source under the same rules over other evidence", () => {
  it("carries check 5 on a unit's own id and text past a moved change set and a changed line", () => {
    // The shape of the measured pass: a lint fix moved the edit, another line was rewritten, and the explainer
    // sentence a recorded pass held all ok came back broken with its bytes unchanged.
    const sources = [
      source({
        reviewedChange: MOVED_CHANGE,
        units: [
          stored({ id: "title:1", text: "fix: a title" }),
          stored({ id: "body:1", text: "Old sentence." }),
          stored({ id: "body:3", text: "Explainer." }),
        ],
      }),
    ];
    const freshUnits = [
      fresh({ id: "title:1", text: "fix: a title" }),
      fresh({ id: "body:1", text: "New sentence." }),
      fresh({ broken: [5], id: "body:3", text: "Explainer." }),
    ];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect([
      decision.carried.map((one) => `${one.unitId} ${one.carriedChecks.join(",")} ${one.fromReceiptId}`),
      decision.verdict,
    ]).toStrictEqual([["body:3 5 R_1"], "CLEAN"]);
  });

  it("never carries check 5 to a moved line from a source over other evidence", () => {
    const sources = [
      source({
        manifest: manifestOf({ body: "older body", changeDigest: "d".repeat(64) }),
        reviewedChange: MOVED_CHANGE,
        units: [stored({ id: "body:3", text: "Kept." })],
      }),
    ];
    const freshUnits = [fresh({ id: "body:1", text: "Added." }), fresh({ broken: [5], id: "body:5", text: "Kept." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect([decision.sourceReceiptId, decision.carried, decision.verdict]).toStrictEqual(["R_1", [], "BROKEN"]);
  });

  it("carries check 6 on the explainer's section from a source over other evidence only when no unit changed", () => {
    const moved = manifestOf({ body: "older body", changeDigest: "d".repeat(64) });
    const units = [stored({ id: "title:1", text: "fix: a title" }), stored({ id: "body:1", text: "Kept." })];
    const carriedWith = ({
      freshUnits,
    }: {
      freshUnits: readonly FreshReviewedUnit[];
    }): readonly (readonly number[])[] =>
      decideUnitCarry({
        context: CONTEXT,
        freshUnits,
        sources: [source({ manifest: moved, reviewedChange: MOVED_CHANGE, units })],
        dependencies: DEPENDENCIES,
      }).carried.map((one) => one.carriedChecks);
    expect([
      carriedWith({
        freshUnits: [
          fresh({ id: "title:1", text: "fix: a title" }),
          fresh({ broken: [6], id: "body:1", text: "Kept." }),
        ],
      }),
      carriedWith({
        freshUnits: [
          fresh({ id: "title:1", text: "fix: another" }),
          fresh({ broken: [6], id: "body:1", text: "Kept." }),
        ],
      }),
    ]).toStrictEqual([[[6]], []]);
  });

  it("never carries checks 1, 2 or 4 from a source over other evidence, though no unit changed", () => {
    const sources = [
      source({
        manifest: manifestOf({ body: "older body", changeDigest: "d".repeat(64) }),
        reviewedChange: MOVED_CHANGE,
        units: [stored({ id: "body:1", text: "Kept." })],
      }),
    ];
    const freshUnits = [fresh({ broken: [1, 2, 4], id: "body:1", text: "Kept." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect([decision.sourceReceiptId, decision.carried, decision.verdict]).toStrictEqual(["R_1", [], "BROKEN"]);
  });
});
