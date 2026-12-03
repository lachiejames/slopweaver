/*
 * The sentences a schema-10 description review audits one by one: each listed under its unit as `<unit id>#<n>`, split
 * by the packet from what a reader sees, so a ledger line per sentence can be demanded and a skipped one is INCOMPLETE.
 */
import { describe, expect, it } from "vitest";
import { parseReviewEvidenceLedger } from "../../../../codex/reviewEvidenceLedger.js";
import { unwrap, unwrapErr } from "../../../../lib/result.js";
import {
  bodyLineSentences,
  isSentenceUnitId,
  sentenceAuditUnits,
  sentenceParentId,
} from "../../../../outbound/github/descriptionReviewSentences.js";
import { descriptionUnitSources } from "../../../../outbound/github/descriptionReviewUnits.js";
import {
  type ProofHoverInput,
  problemHover,
  proofHover,
  REASON_HOVER_PREFIXES,
} from "../../../../outbound/github/tooltips.js";

const IMAGE = {
  file: "images/1.png",
  proves: "The page loads.",
  receiptId: "upload-1",
  sha256: "a".repeat(64),
  url: "https://github.com/user-attachments/assets/1",
};

describe("sentenceAuditUnits", () => {
  it("lists each unit's sentences directly under it, and none under an image", () => {
    const sources = descriptionUnitSources({
      comments: [{ body: "💡 Read this first. It sets the order.", line: 4, path: "src/a.ts" }],
      images: [IMAGE],
    });
    const units = sentenceAuditUnits({
      body: "It refuses a packed comment. Nothing is spent.\n\nOne more.",
      sources,
      title: "fix: refuse a packed comment",
    });
    expect(units.map((unit) => unit.id)).toStrictEqual([
      "title:1",
      "title:1#1",
      "body:1",
      "body:1#1",
      "body:1#2",
      "body:3",
      "body:3#1",
      "comment:1",
      "comment:1#1",
      "comment:1#2",
      "image:1",
    ]);
    expect(units.filter((unit) => unit.id.includes("#")).map((unit) => unit.text)).toStrictEqual([
      "fix: refuse a packed comment",
      "It refuses a packed comment.",
      "Nothing is spent.",
      "One more.",
      "💡 Read this first.",
      "It sets the order.",
    ]);
  });

  it("gives a heading and every line of a code fence no sentence, while each stays a unit", () => {
    const sources = descriptionUnitSources({ comments: [], images: [] });
    const units = sentenceAuditUnits({ body: "## Checks\n```\nyarn test. done.\n```\nAfter.", sources, title: "t" });
    expect(units.map((unit) => unit.id)).toStrictEqual([
      "title:1",
      "title:1#1",
      "body:1",
      "body:2",
      "body:3",
      "body:4",
      "body:5",
      "body:5#1",
    ]);
  });

  it("keeps a fence open past a shorter or different run, closing it only on its own delimiter", () => {
    const sources = descriptionUnitSources({ comments: [], images: [] });
    const body = "````\n```\nStill code.\n~~~~\n````\nProse.";
    const units = sentenceAuditUnits({ body, sources, title: "t" });
    expect(units.filter((unit) => unit.id.includes("#")).map((unit) => `${unit.id} ${unit.text}`)).toStrictEqual([
      "title:1#1 t",
      "body:6#1 Prose.",
    ]);
  });

  it("gives a comment's fenced code and its headings no sentence", () => {
    const body = "💡 Explanation.\n```\nFake sentence.\n```\n### Aside\nAfter the fence.";
    const sources = descriptionUnitSources({ comments: [{ body, line: 1, path: "src/a.ts" }], images: [] });
    const units = sentenceAuditUnits({ body: "", sources, title: "t" });
    expect(
      units.filter((unit) => unit.id.startsWith("comment:1#")).map((unit) => `${unit.id} ${unit.text}`),
    ).toStrictEqual(["comment:1#1 💡 Explanation.", "comment:1#2 After the fence."]);
  });
});

describe("bodyLineSentences", () => {
  it("reads a badge's hover first, then the text with its tags removed and its entities decoded", () => {
    expect(
      bodyLineSentences({
        line: '<img alt="risk" title="Low. Nothing &amp; nobody depends on it." src="x"> Ships <b>today</b>. Done.',
      }),
    ).toStrictEqual(["Low.", "Nothing & nobody depends on it.", "Ships today.", "Done."]);
  });

  it("never welds two list items into one sentence, and drops a bullet's marker", () => {
    expect(bodyLineSentences({ line: "<ul><li>First item</li><li>Second item</li></ul>" })).toStrictEqual([
      "First item",
      "Second item",
    ]);
    expect(bodyLineSentences({ line: "- A bullet point." })).toStrictEqual(["A bullet point."]);
  });

  it("keeps a fold label and a Not-checked item's subject as fragments to audit", () => {
    expect([
      bodyLineSentences({ line: "<li>A real dispatch. The workflow is not on the default branch yet.</li>" }),
      bodyLineSentences({ line: "<summary>Re-run</summary>" }),
    ]).toStrictEqual([["A real dispatch.", "The workflow is not on the default branch yet."], ["Re-run"]]);
  });

  it("drops a fragment carrying no letter", () => {
    expect(bodyLineSentences({ line: "| --- | --- |" })).toStrictEqual([]);
  });

  it("leaves no tag behind when one is nested inside another", () => {
    expect(bodyLineSentences({ line: "A <<b>i>nested</i> tag." })).toStrictEqual(["A i>nested tag."]);
  });

  it("reads ordinary inline tags as before", () => {
    expect(
      bodyLineSentences({ line: 'Ships <b>today</b> with <code>yarn</code> <em>and</em> <a href="x">a link</a>.' }),
    ).toStrictEqual(["Ships today with yarn and a link."]);
  });
});

describe("a derived hover's reason opening", () => {
  const ONE_FACT = "It needs a live account";
  const TWO_FACTS = "It needs a live account and the export runs weekly";
  const SOLUTION_SHOWN = "A screenshot of the solution from a real run by an agent.";
  const PROBLEM_SHOWN = "A screenshot of the problem from a real run by an agent.";
  const KINDS = [
    {
      hover: ({ reason }: { reason: string }): ProofHoverInput => ({
        kind: "solution-only",
        problemReason: reason,
        solutionBy: "agent",
      }),
      kind: "solution-only",
      opening: [SOLUTION_SHOWN],
    },
    {
      hover: ({ reason }: { reason: string }): ProofHoverInput => ({
        kind: "problem-only",
        problemBy: "agent",
        solutionReason: reason,
      }),
      kind: "problem-only",
      opening: [PROBLEM_SHOWN],
    },
    {
      hover: ({ reason }: { reason: string }): ProofHoverInput => ({ kind: "not-run", solutionReason: reason }),
      kind: "not-run",
      opening: [],
    },
  ];
  const lineOf = ({ input }: { input: ProofHoverInput }): string =>
    `<img alt="proof" title="${proofHover({ input, layout: 2 })}" src="x">`;
  const SIX_OK = "1:ok 2:ok 3:ok 4:ok 5:ok 6:ok";
  const RULINGS_OK = "facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok";

  it("covers every opening the renderer joins to a reason", () => {
    expect(KINDS.length).toBe(REASON_HOVER_PREFIXES.length);
  });

  it.each(KINDS)(
    "lists a $kind hover's one-fact reason alone, and a two-fact reason still breaks",
    ({ hover, opening }) => {
      expect(bodyLineSentences({ line: lineOf({ input: hover({ reason: ONE_FACT }) }) })).toStrictEqual([
        ...opening,
        `${ONE_FACT}.`,
      ]);

      const units = sentenceAuditUnits({
        body: lineOf({ input: hover({ reason: TWO_FACTS }) }),
        sources: descriptionUnitSources({ comments: [], images: [] }),
        title: "t",
      });
      const reasonId = units.find((unit) => unit.text === `${TWO_FACTS}.`)!.id;
      const clean = units
        .map((unit) => `${unit.id} ${isSentenceUnitId({ id: unit.id }) ? RULINGS_OK : SIX_OK}`)
        .join("\n");
      const broken = clean
        .replace(`body:1 ${SIX_OK}`, "body:1 1:ok 2:ok 3:ok 4:ok 5:broken 6:ok -- the reason states two facts")
        .replace(
          `${reasonId} ${RULINGS_OK}`,
          `${reasonId} facts:2 one-fact:broken mechanism-last:ok taxonomy:ok arithmetic:ok -- two facts`,
        );
      const ledger = unwrap(
        parseReviewEvidenceLedger({ evidence: broken, lineShape: "sentence-audit-v4", units, verdict: "BROKEN" }),
      );
      expect(ledger.brokenCount).toBe(1);
      const unitStillOk = clean.replace(
        `${reasonId} ${RULINGS_OK}`,
        `${reasonId} facts:2 one-fact:broken mechanism-last:ok taxonomy:ok arithmetic:ok -- two facts`,
      );
      expect(
        unwrapErr(
          parseReviewEvidenceLedger({ evidence: unitStillOk, lineShape: "sentence-audit-v4", units, verdict: "CLEAN" }),
        ),
      ).toStrictEqual([`${reasonId} breaks one-fact, but body:1 does not mark check 5 broken`]);
    },
  );
});

describe("the seen hover's day opening", () => {
  it("lists the authored `what` alone, never the renderer's word and typed day, and still audits it whole", () => {
    const seen = {
      by: "agent",
      kind: "seen",
      on: "2026-12-02",
      what: "one description failed five review passes",
    } as const;
    expect(bodyLineSentences({ line: `<img alt="problem" title="${problemHover({ seen })}" src="x">` })).toStrictEqual([
      "one description failed five review passes.",
      "An agent ran it.",
    ]);
  });
});

describe("isSentenceUnitId and sentenceParentId", () => {
  it("names a sentence of a title, body or comment unit, and nothing else", () => {
    expect(
      ["body:25#2", "comment:3#1", "title:1#1", "image:1#1", "body:25", "body:25#0"].map((id) => [
        isSentenceUnitId({ id }),
        sentenceParentId({ id }),
      ]),
    ).toStrictEqual([
      [true, "body:25"],
      [true, "comment:3"],
      [true, "title:1"],
      [false, undefined],
      [false, undefined],
      [false, undefined],
    ]);
  });
});
