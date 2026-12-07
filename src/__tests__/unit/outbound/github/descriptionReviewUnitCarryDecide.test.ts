/*
 * The carry decision over one branch's receipts: which checks of which unchanged units carry from the newest eligible
 * source, and which never do. Choosing that source, the head branch's own cases and the receipt the decision writes
 * are `descriptionReviewUnitCarry.test.ts`. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { decideUnitCarry } from "../../../../outbound/github/descriptionReviewUnitCarry.js";
import type { UnitLedgerSource } from "../../../../outbound/github/descriptionReviewUnitCarryEvidence.js";
import {
  CONTEXT,
  DEPENDENCIES,
  fresh,
  MOVED_PATCH,
  manifestOf,
  source,
  stored,
} from "../../../descriptionReviewUnitCarryFixture.js";

describe("decideUnitCarry", () => {
  it("leaves the fresh ledger alone when no source is eligible", () => {
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Line." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources: [], dependencies: DEPENDENCIES });
    expect(decision).toEqual({
      carried: [],
      sourceReceiptId: null,
      units: [{ checks: ["ok", "ok", "ok", "ok", "broken", "ok"], id: "body:1", text: "Line." }],
      verdict: "BROKEN",
    });
  });

  it("carries a unit-local check on unchanged text past a changed line, and the verdict turns CLEAN", () => {
    const sources = [
      source({
        units: [stored({ broken: [5], id: "body:1", text: "Old sentence." }), stored({ id: "body:3", text: "Kept." })],
      }),
    ];
    const freshUnits = [
      fresh({ id: "body:1", text: "New sentence." }),
      fresh({ broken: [5], id: "body:3", text: "Kept." }),
    ];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.verdict).toBe("CLEAN");
    expect(decision.carried).toEqual([
      {
        carriedChecks: [5],
        freshChecks: ["ok", "ok", "ok", "ok", "broken", "ok"],
        freshReason: "reason for body:3",
        fromReceiptId: "R_1",
        unitId: "body:3",
      },
    ]);
  });

  it("never carries checks 3, 4 or 6 when another unit changed, and carries 1, 2 and 5 beside them", () => {
    const sources = [
      source({ units: [stored({ id: "body:1", text: "Old sentence." }), stored({ id: "body:3", text: "Kept." })] }),
    ];
    const freshUnits = [
      fresh({ id: "body:1", text: "New sentence." }),
      fresh({ broken: [1, 2, 3, 4, 5, 6], id: "body:3", text: "Kept." }),
    ];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.units[1]!.checks).toEqual(["ok", "ok", "broken", "broken", "ok", "broken"]);
    expect(decision.carried[0]!.carriedChecks).toEqual([1, 2, 5]);
    expect(decision.verdict).toBe("BROKEN");
  });

  it("never carries check 1 for an unchanged unit when the source read other evidence", () => {
    const sources = [
      source({
        reviewedChange: { ...CONTEXT.change, patch: MOVED_PATCH },
        units: [stored({ id: "body:1", text: "Old sentence." }), stored({ id: "body:3", text: "Kept." })],
      }),
    ];
    const freshUnits = [
      fresh({ id: "body:1", text: "New sentence." }),
      fresh({ broken: [1, 5], id: "body:3", text: "Kept." }),
    ];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.carried[0]!.carriedChecks).toEqual([5]);
    expect(decision.units[1]!.checks).toEqual(["broken", "ok", "ok", "ok", "ok", "ok"]);
  });

  it("never carries check 3, even over the same evidence with no unit changed", () => {
    const units = [stored({ id: "title:1", text: "fix: a title" }), stored({ id: "body:1", text: "Kept." })];
    const freshUnits = [
      fresh({ id: "title:1", text: "fix: a title" }),
      fresh({ broken: [3], id: "body:1", text: "Kept." }),
    ];
    const decision = decideUnitCarry({
      context: CONTEXT,
      freshUnits,
      sources: [source({ units })],
      dependencies: DEPENDENCIES,
    });
    expect([decision.sourceReceiptId, decision.carried, decision.verdict]).toStrictEqual(["R_1", [], "BROKEN"]);
  });

  it("carries checks 1, 4 and 6 when no unit changed over the same evidence", () => {
    const units = [stored({ id: "title:1", text: "fix: a title" }), stored({ id: "body:1", text: "Kept." })];
    const freshUnits = [
      fresh({ id: "title:1", text: "fix: a title" }),
      fresh({ broken: [1, 4, 6], id: "body:1", text: "Kept." }),
    ];
    const decision = decideUnitCarry({
      context: CONTEXT,
      freshUnits,
      sources: [source({ units })],
      dependencies: DEPENDENCIES,
    });
    expect(decision.carried[0]!.carriedChecks).toEqual([1, 4, 6]);
    expect(decision.verdict).toBe("CLEAN");
  });

  it("matches a body line by its text when an edit above moved its line number", () => {
    const sources = [source({ units: [stored({ id: "body:3", text: "Kept." })] })];
    const freshUnits = [fresh({ id: "body:1", text: "Added." }), fresh({ broken: [5], id: "body:5", text: "Kept." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.carried.map((one) => one.unitId)).toEqual(["body:5"]);
  });

  it("never carries changed text under the same id, or the same text under another kind", () => {
    const sources = [
      source({ units: [stored({ id: "body:1", text: "Was." }), stored({ id: "title:1", text: "Same." })] }),
    ];
    const freshUnits = [
      fresh({ broken: [5], id: "body:1", text: "Is." }),
      fresh({ broken: [5], id: "body:2", text: "Same." }),
    ];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.carried).toEqual([]);
    expect(decision.verdict).toBe("BROKEN");
  });

  it("carries a check the source held on a unit it broke on another check, and never the check it broke", () => {
    const sources = [source({ units: [stored({ broken: [5], id: "body:1", text: "Kept." })] })];
    const freshUnits = [fresh({ broken: [2, 5], id: "body:1", text: "Kept." }), fresh({ id: "body:2", text: "New." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.carried.map((one) => one.carriedChecks)).toEqual([[2]]);
    expect(decision.units[0]!.checks).toEqual(["ok", "ok", "ok", "ok", "broken", "ok"]);
  });

  it("never lets a passing duplicate stand in for a failing one", () => {
    const mixed = [stored({ id: "body:1", text: "Same." }), stored({ broken: [5], id: "body:2", text: "Same." })];
    const passing = [stored({ id: "body:1", text: "Same." }), stored({ id: "body:2", text: "Same." })];
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Same." }), fresh({ id: "body:3", text: "New." })];
    const context = CONTEXT;
    expect(
      decideUnitCarry({ context, freshUnits, sources: [source({ units: mixed })], dependencies: DEPENDENCIES }).carried,
    ).toEqual([]);
    expect(
      decideUnitCarry({ context, freshUnits, sources: [source({ units: passing })], dependencies: DEPENDENCIES })
        .carried.length,
    ).toBe(1);
  });

  it("never reaches behind the newest eligible source to an older one that held the unit", () => {
    const sources = [
      source({
        receiptId: "R_old",
        recordedAtIso: "2026-11-30T01:00:00Z",
        units: [stored({ id: "body:1", text: "Kept." })],
      }),
      source({
        receiptId: "R_new",
        recordedAtIso: "2026-11-30T02:00:00Z",
        units: [stored({ broken: [5], id: "body:1", text: "Kept." })],
      }),
    ];
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Kept." }), fresh({ id: "body:2", text: "New." })];
    const decision = decideUnitCarry({ context: CONTEXT, freshUnits, sources, dependencies: DEPENDENCIES });
    expect(decision.sourceReceiptId).toBe("R_new");
    expect(decision.carried).toEqual([]);
  });

  it("never carries a check the newest review over other evidence in the same repository failed on that text", () => {
    const older = source({ receiptId: "R_old", units: [stored({ id: "body:1", text: "Kept." })] });
    const later = ({ broken, repository }: { broken: number[]; repository: string }): UnitLedgerSource =>
      source({
        manifest: manifestOf({ changeDigest: "d".repeat(64), repository }),
        receiptId: "R_new",
        recordedAtIso: "2026-11-30T02:00:00Z",
        units: [stored({ broken, id: "body:1", text: "Kept." })],
      });
    const freshUnits = [fresh({ broken: [5], id: "body:1", text: "Kept." }), fresh({ id: "body:2", text: "New." })];
    const carriedFrom = (newer: UnitLedgerSource): readonly string[] =>
      decideUnitCarry({
        context: CONTEXT,
        freshUnits,
        sources: [older, newer],
        dependencies: DEPENDENCIES,
      }).carried.map((one) => one.fromReceiptId);
    expect([
      carriedFrom(later({ broken: [5], repository: "acme/widgets" })),
      carriedFrom(later({ broken: [3], repository: "acme/widgets" })),
      carriedFrom(later({ broken: [], repository: "acme/widgets" })),
      carriedFrom(later({ broken: [5], repository: "acme/gadgets" })),
    ]).toStrictEqual([[], ["R_new"], ["R_new"], ["R_old"]]);
  });
});

describe("decideUnitCarry — check 6 carries per section", () => {
  /** The stored ledger every case starts from: the explainer, a proof section, a Checks section and two comments. */
  const SECTIONED = [
    stored({ id: "body:1", text: "Explainer." }),
    stored({ id: "body:3", text: "## Proof of the problem" }),
    stored({ id: "body:5", text: "On main, the export is short." }),
    stored({ id: "body:7", text: "## Checks" }),
    stored({ id: "body:9", text: "<li>The export keeps its last row.</li>" }),
    stored({ id: "comment:1", text: "First comment." }),
    stored({ id: "comment:2", text: "Second comment." }),
  ];

  /** The fresh ledger: `SECTIONED` with one unit's text edited and every unit's check 6 broken. */
  function freshEditing({ id, text }: { id: string; text: string }): ReturnType<typeof fresh>[] {
    return SECTIONED.map((unit) => fresh({ broken: [6], id: unit.id, text: unit.id === id ? text : unit.text }));
  }

  it("carries check 6 on an unchanged comment and an unchanged section when a sibling comment changed", () => {
    const decision = decideUnitCarry({
      context: CONTEXT,
      dependencies: DEPENDENCIES,
      freshUnits: freshEditing({ id: "comment:2", text: "Second comment, reworded." }),
      sources: [source({ units: SECTIONED })],
    });
    expect(decision.carried.map((one) => one.unitId)).toEqual(["body:3", "body:5", "comment:1"]);
  });

  it("carries it from a source under the same rules only, over another change set", () => {
    const decision = decideUnitCarry({
      context: CONTEXT,
      dependencies: DEPENDENCIES,
      freshUnits: freshEditing({ id: "comment:2", text: "Second comment, reworded." }),
      sources: [source({ reviewedChange: { ...CONTEXT.change, patch: MOVED_PATCH }, units: SECTIONED })],
    });
    expect(decision.carried.map((one) => [one.unitId, one.carriedChecks])).toEqual([
      ["body:3", [6]],
      ["body:5", [6]],
      ["comment:1", [6]],
    ]);
  });

  it("never carries it inside the section an edit touched, nor in the explainer or Checks sections", () => {
    const decision = decideUnitCarry({
      context: CONTEXT,
      dependencies: DEPENDENCIES,
      freshUnits: freshEditing({ id: "body:5", text: "On main, two rows go missing." }),
      sources: [source({ units: SECTIONED })],
    });
    expect(decision.carried.map((one) => one.unitId)).toEqual(["comment:1", "comment:2"]);
    expect(decision.verdict).toBe("BROKEN");
  });

  it("never carries check 4 past an edit, though check 6 carries beside it", () => {
    const freshUnits = SECTIONED.map((unit) =>
      fresh({ broken: [4, 6], id: unit.id, text: unit.id === "comment:2" ? "Reworded." : unit.text }),
    );
    const decision = decideUnitCarry({
      context: CONTEXT,
      dependencies: DEPENDENCIES,
      freshUnits,
      sources: [source({ units: SECTIONED })],
    });
    expect(decision.units.find((unit) => unit.id === "comment:1")!.checks).toEqual([
      "ok",
      "ok",
      "ok",
      "broken",
      "ok",
      "ok",
    ]);
  });

  it("never carries it on a text the newest receipt on the branch failed check 6 on", () => {
    const later = source({
      receiptId: "R_later",
      recordedAtIso: "2026-11-30T02:00:00Z",
      units: SECTIONED.map((unit) =>
        unit.id === "comment:1" ? stored({ broken: [6], id: unit.id, text: unit.text }) : unit,
      ),
    });
    const decision = decideUnitCarry({
      context: CONTEXT,
      dependencies: DEPENDENCIES,
      freshUnits: freshEditing({ id: "comment:2", text: "Second comment, reworded." }),
      sources: [source({ units: SECTIONED }), later],
    });
    expect(decision.carried.map((one) => one.unitId)).toEqual(["body:3", "body:5"]);
  });
});
