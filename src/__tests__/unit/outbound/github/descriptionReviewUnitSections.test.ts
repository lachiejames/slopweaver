/*
 * Which fresh units sit in a check-6 scope no edit touched since the carry source: sections split at `## ` headings,
 * the title and each comment alone, and the badges-and-explainer section, the Checks section and every image held at
 * whole-description scope. Synthetic values only.
 */
import { describe, expect, it } from "vitest";

import { compareDescriptionReviewSections } from "../../../../outbound/github/descriptionReviewUnitSections.js";

/** A ledger's units from `[id, text]` pairs. */
function units({ pairs }: { pairs: readonly (readonly [string, string])[] }): readonly { id: string; text: string }[] {
  return pairs.map(([id, text]) => ({ id, text }));
}

const SOURCE = units({
  pairs: [
    ["title:1", "fix: a title"],
    ["body:1", "badges"],
    ["body:3", "Explainer."],
    ["body:5", '## <a name="proof-of-the-problem"></a>Proof of the problem'],
    ["body:7", "On main, the export is short."],
    ["body:9", '## <a name="proof-of-the-solution"></a>Proof of the solution'],
    ["body:11", "On this branch, the export is whole."],
    ["body:13", '## <a name="checks"></a>Checks'],
    ["body:15", "<li>The export keeps its last row.</li>"],
    ["comment:1", "First comment."],
    ["comment:2", "Second comment."],
    ["image:1", "an image"],
  ],
});

/** The source with one unit's text replaced. */
function editing({ id, text }: { id: string; text: string }): readonly { id: string; text: string }[] {
  return SOURCE.map((unit) => (unit.id === id ? { id, text } : unit));
}

/** The fresh unit ids whose check-6 scope is unchanged, in ledger order. */
function unchangedIds({ fresh }: { fresh: readonly { id: string; text: string }[] }): readonly string[] {
  const comparison = compareDescriptionReviewSections({ fresh, source: SOURCE });
  return fresh.map((unit) => unit.id).filter((id) => comparison.unchangedCheckSixScopeUnitIds.has(id));
}

describe("compareDescriptionReviewSections", () => {
  it("holds every unit unchanged, description-scoped ones included, when no unit changed", () => {
    const comparison = compareDescriptionReviewSections({ fresh: SOURCE, source: SOURCE });
    expect(comparison.descriptionUnchanged).toBe(true);
    expect([...comparison.unchangedCheckSixScopeUnitIds]).toHaveLength(SOURCE.length);
  });

  it("keeps an ordinary section, the title and both comments when another section changed", () => {
    expect(unchangedIds({ fresh: editing({ id: "body:11", text: "On this branch, every row is kept." }) })).toEqual([
      "title:1",
      "body:5",
      "body:7",
      "comment:1",
      "comment:2",
    ]);
  });

  it("drops the badges-and-explainer section, the Checks section and every image after any edit", () => {
    const ids = unchangedIds({ fresh: editing({ id: "comment:2", text: "Second comment, reworded." }) });
    expect(ids).toEqual(["title:1", "body:5", "body:7", "body:9", "body:11", "comment:1"]);
  });

  it("drops every unit of a section, its heading included, when one line inside it changed", () => {
    const ids = unchangedIds({ fresh: editing({ id: "body:7", text: "On main, two rows go missing." }) });
    expect(ids).toEqual(["title:1", "body:9", "body:11", "comment:1", "comment:2"]);
  });

  it("matches a section by its text when an edit above moved every line number in it", () => {
    const fresh = units({
      pairs: [
        ["title:1", "fix: a title"],
        ["body:1", "badges"],
        ["body:3", "Explainer, longer now."],
        ["body:4", "A second explainer line."],
        ["body:6", '## <a name="proof-of-the-problem"></a>Proof of the problem'],
        ["body:8", "On main, the export is short."],
        ["body:10", '## <a name="proof-of-the-solution"></a>Proof of the solution'],
        ["body:12", "On this branch, the export is whole."],
        ["body:14", '## <a name="checks"></a>Checks'],
        ["body:16", "<li>The export keeps its last row.</li>"],
      ],
    });
    expect(unchangedIds({ fresh })).toEqual(["title:1", "body:6", "body:8", "body:10", "body:12"]);
  });

  it("carries no body section once a heading is renamed, added or removed, so a line never moves sections", () => {
    const renamed = editing({ id: "body:5", text: "## Proof of the problem, renamed" });
    const removed = SOURCE.filter((unit) => !["body:9", "body:11"].includes(unit.id));
    expect([unchangedIds({ fresh: renamed }), unchangedIds({ fresh: removed })]).toStrictEqual([
      ["title:1", "comment:1", "comment:2"],
      ["title:1", "comment:1", "comment:2"],
    ]);
  });

  it("never lets two identical sections trade verdicts by swapping places with a third", () => {
    const sectioned = ({ order }: { order: readonly string[] }): readonly { id: string; text: string }[] =>
      units({
        pairs: [
          ["body:1", "badges"],
          ...order.flatMap((name, index): (readonly [string, string])[] => [
            [`body:${String(10 + index * 2)}`, `## ${name}`],
            [`body:${String(11 + index * 2)}`, `${name} note.`],
          ]),
        ],
      });
    const comparison = compareDescriptionReviewSections({
      fresh: sectioned({ order: ["Notes", "Other", "Notes"] }),
      source: sectioned({ order: ["Notes", "Notes", "Other"] }),
    });
    expect([...comparison.unchangedCheckSixScopeUnitIds]).toEqual([]);
  });

  it("never lets two identical comments on one side borrow the one comment the source held", () => {
    const fresh = [...SOURCE, { id: "comment:3", text: "First comment." }];
    const comparison = compareDescriptionReviewSections({ fresh, source: SOURCE });
    expect(["comment:1", "comment:3"].map((id) => comparison.unchangedCheckSixScopeUnitIds.has(id))).toEqual([
      false,
      false,
    ]);
  });

  it("never lets two identical sections on one side borrow the one section the source held", () => {
    const fresh = units({
      pairs: [
        ["title:1", "fix: a title"],
        ["body:1", "badges"],
        ["body:3", "Explainer."],
        ["body:5", "## Notes"],
        ["body:7", "A note."],
        ["body:9", "## Notes"],
        ["body:11", "A note."],
      ],
    });
    const source = units({
      pairs: [
        ["title:1", "fix: a title"],
        ["body:1", "badges"],
        ["body:3", "Explainer."],
        ["body:5", "## Notes"],
        ["body:7", "A note."],
      ],
    });
    const comparison = compareDescriptionReviewSections({ fresh, source });
    expect([...comparison.unchangedCheckSixScopeUnitIds]).toEqual(["title:1"]);
  });

  it("reads a section headed Checks with no anchor tag as the Checks section too", () => {
    const fresh = units({
      pairs: [
        ["body:1", "badges"],
        ["body:3", "## Checks"],
        ["body:5", "<li>A check.</li>"],
        ["comment:1", "Changed."],
      ],
    });
    const source = units({
      pairs: [
        ["body:1", "badges"],
        ["body:3", "## Checks"],
        ["body:5", "<li>A check.</li>"],
        ["comment:1", "Original."],
      ],
    });
    const comparison = compareDescriptionReviewSections({ fresh, source });
    expect([comparison.descriptionUnchanged, [...comparison.unchangedCheckSixScopeUnitIds]]).toStrictEqual([false, []]);
  });
});
