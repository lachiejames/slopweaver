/*
 * The unit ledger a contracted review answer's evidence must be: every unit named once, the verdict agreeing, and
 * every problem reported at once, each prefixed so a pass reads INCOMPLETE rather than invalid.
 */
import { describe, expect, it } from "vitest";

import {
  checkReviewEvidenceContract,
  INCOMPLETE_LEDGER_PREFIX,
  isIncompleteLedger,
  ledgerGrammarOf,
  parseReviewEvidenceLedger,
} from "../../../codex/reviewEvidenceLedger.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

const UNITS = [{ id: "title:1" }, { id: "body:1" }, { id: "body:3" }];
const V1 = "unit-verdict-v1";
const V2 = "per-check-v2";

describe("parseReviewEvidenceLedger", () => {
  it("reads a CLEAN ledger naming every unit once, in any order, with a final newline", () => {
    const ledger = unwrap(
      parseReviewEvidenceLedger({
        evidence: "body:3 ok\ntitle:1 ok\nbody:1 ok\n",
        lineShape: V1,
        units: UNITS,
        verdict: "CLEAN",
      }),
    );
    expect(ledger.brokenCount).toBe(0);
    expect(ledger.lines.map((line) => line.unitId)).toStrictEqual(["body:3", "title:1", "body:1"]);
  });

  it("reads a broken line's check and reason", () => {
    const evidence = "title:1 ok\nbody:1 broken 2 the count is not in change/\nbody:3 ok";
    const ledger = unwrap(parseReviewEvidenceLedger({ evidence, lineShape: V1, units: UNITS, verdict: "BROKEN" }));
    expect(ledger.brokenCount).toBe(1);
    expect(ledger.lines[1]).toStrictEqual({
      check: 2,
      kind: "broken",
      unitId: "body:1",
      why: "the count is not in change/",
    });
  });

  it("reads the check written bare or after the placeholder's word, and refuses any other word there", () => {
    const evidence = "title:1 broken check 5 two facts in one sentence\nbody:1 broken 5 two facts\nbody:3 ok";
    const ledger = unwrap(parseReviewEvidenceLedger({ evidence, lineShape: V1, units: UNITS, verdict: "BROKEN" }));
    expect(ledger.lines.slice(0, 2)).toStrictEqual([
      { check: 5, kind: "broken", unitId: "title:1", why: "two facts in one sentence" },
      { check: 5, kind: "broken", unitId: "body:1", why: "two facts" },
    ]);
    const other = "title:1 broken rule 5 two facts\nbody:1 ok\nbody:3 ok";
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence: other, lineShape: V1, units: UNITS, verdict: "BROKEN" }))[0],
    ).toBe(
      'ledger line 1 is not "<unit id> ok" or "<unit id> broken <check 1-5> <why>": "title:1 broken rule 5 two facts"',
    );
  });

  it("reports every problem at once: a bad line, a repeat, an invented unit, a missing one and the verdict", () => {
    const evidence = "title:1 ok\ntitle:1 ok\nbody:9 ok\nbody:1 broken 6 no such check";
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence, lineShape: V1, units: UNITS, verdict: "BROKEN" })),
    ).toStrictEqual([
      'ledger line 4 is not "<unit id> ok" or "<unit id> broken <check 1-5> <why>": "body:1 broken 6 no such check"',
      "the ledger names title:1 more than once",
      "the ledger names body:9, which is not a unit in units.txt",
      "the ledger leaves out 2 unit(s): body:1, body:3",
      "verdict BROKEN, but no ledger line is broken",
    ]);
  });

  it("refuses a CLEAN verdict over a broken line", () => {
    const evidence = "title:1 ok\nbody:1 broken 1 not in change/\nbody:3 ok";
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence, lineShape: V1, units: UNITS, verdict: "CLEAN" })),
    ).toStrictEqual(["verdict CLEAN, but 1 ledger line(s) are broken"]);
  });

  it("refuses a contract naming no units", () => {
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence: "title:1 ok", lineShape: V1, units: [], verdict: "CLEAN" })),
    ).toStrictEqual(["the contract names no units, so no ledger can account for the review"]);
  });
});

// The per-check shape answers each of the five checks on every line, so an `ok` claims every check was asked. A
// one-verdict line is a parse failure under it, and a per-check line one under the old shape: neither shape admits
// the other's answer.
describe("parseReviewEvidenceLedger, per-check", () => {
  const clean = "title:1 1:ok 2:ok 3:ok 4:ok 5:ok\nbody:1 1:ok 2:ok 3:ok 4:ok 5:ok\nbody:3 1:ok 2:ok 3:ok 4:ok 5:ok";

  it("reads a CLEAN ledger answering every check of every unit", () => {
    const ledger = unwrap(
      parseReviewEvidenceLedger({ evidence: clean, lineShape: V2, units: UNITS, verdict: "CLEAN" }),
    );
    expect(ledger.brokenCount).toBe(0);
    expect(ledger.lines[0]).toStrictEqual({
      checks: ["ok", "ok", "ok", "ok", "ok"],
      kind: "checked",
      unitId: "title:1",
      why: null,
    });
  });

  it("reads a line breaking two checks, and counts a unit once however many checks it breaks", () => {
    const evidence =
      "title:1 1:ok 2:broken 3:ok 4:ok 5:broken -- the count is not in change/ and two facts share a sentence\n" +
      "body:1 1:ok 2:ok 3:ok 4:ok 5:ok\nbody:3 1:broken 2:ok 3:ok 4:ok 5:ok -- names an organisation";
    const ledger = unwrap(parseReviewEvidenceLedger({ evidence, lineShape: V2, units: UNITS, verdict: "BROKEN" }));
    expect(ledger.brokenCount).toBe(2);
    expect(ledger.lines[0]).toStrictEqual({
      checks: ["ok", "broken", "ok", "ok", "broken"],
      kind: "checked",
      unitId: "title:1",
      why: "the count is not in change/ and two facts share a sentence",
    });
  });

  it("refuses a broken check with no reason, and a reason on an all-ok line", () => {
    const evidence =
      "title:1 1:ok 2:broken 3:ok 4:ok 5:ok\nbody:1 1:ok 2:ok 3:ok 4:ok 5:ok -- looked fine\nbody:3 1:ok 2:ok 3:ok 4:ok 5:ok";
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence, lineShape: V2, units: UNITS, verdict: "BROKEN" })),
    ).toStrictEqual([
      'ledger line 1 marks a check broken but gives no " -- <why>": "title:1 1:ok 2:broken 3:ok 4:ok 5:ok"',
      'ledger line 2 marks every check ok but gives a reason: "body:1 1:ok 2:ok 3:ok 4:ok 5:ok -- looked fine"',
      "the ledger leaves out 2 unit(s): title:1, body:1",
      "verdict BROKEN, but no ledger line is broken",
    ]);
  });

  it("refuses a line missing a check, naming an unknown one, or answering them out of order", () => {
    const evidence =
      "title:1 1:ok 2:ok 3:ok 4:ok\nbody:1 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok\nbody:3 2:ok 1:ok 3:ok 4:ok 5:ok";
    const grammar =
      '"<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok", with any check broken as "<n>:broken" and the line ending " -- <why>"';
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence, lineShape: V2, units: UNITS, verdict: "CLEAN" })),
    ).toStrictEqual([
      `ledger line 1 is not ${grammar}: "title:1 1:ok 2:ok 3:ok 4:ok"`,
      `ledger line 2 is not ${grammar}: "body:1 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok"`,
      `ledger line 3 is not ${grammar}: "body:3 2:ok 1:ok 3:ok 4:ok 5:ok"`,
      "the ledger leaves out 3 unit(s): title:1, body:1, body:3",
    ]);
  });

  it("refuses a CLEAN verdict over a broken check", () => {
    const evidence = clean.replace("body:3 1:ok", "body:3 1:broken").concat(" -- not in change/");
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence, lineShape: V2, units: UNITS, verdict: "CLEAN" })),
    ).toStrictEqual(["verdict CLEAN, but 1 ledger line(s) are broken"]);
  });

  it("refuses a one-verdict ledger, and the one-verdict shape refuses a per-check one", () => {
    const v1 = "title:1 ok\nbody:1 ok\nbody:3 ok";
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence: v1, lineShape: V2, units: UNITS, verdict: "CLEAN" })),
    ).toHaveLength(4);
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence: clean, lineShape: V1, units: UNITS, verdict: "CLEAN" })),
    ).toHaveLength(4);
  });
});

// The six-check shape is the per-check one over a property whose rules check split in two: exactly six statuses in
// order, and neither it nor the five-check shape admits the other's line.
describe("parseReviewEvidenceLedger, six checks", () => {
  const V3 = "six-check-v3";
  const clean =
    "title:1 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok\nbody:1 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok\nbody:3 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok";

  it("reads a line breaking check 6 alone, with its reason", () => {
    const evidence = clean.replace(
      "body:1 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok",
      "body:1 1:ok 2:ok 3:ok 4:ok 5:ok 6:broken -- sits above the badges",
    );
    const ledger = unwrap(parseReviewEvidenceLedger({ evidence, lineShape: V3, units: UNITS, verdict: "BROKEN" }));
    expect([ledger.brokenCount, ledger.lines[1]]).toStrictEqual([
      1,
      {
        checks: ["ok", "ok", "ok", "ok", "ok", "broken"],
        kind: "checked",
        unitId: "body:1",
        why: "sits above the badges",
      },
    ]);
  });

  it("refuses a five-check line, and the five-check shape refuses a six-check one", () => {
    const five = "title:1 1:ok 2:ok 3:ok 4:ok 5:ok\nbody:1 1:ok 2:ok 3:ok 4:ok 5:ok\nbody:3 1:ok 2:ok 3:ok 4:ok 5:ok";
    const grammar =
      '"<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok", with any check broken as "<n>:broken" and the line ending " -- <why>"';
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence: five, lineShape: V3, units: UNITS, verdict: "CLEAN" }))[0],
    ).toBe(`ledger line 1 is not ${grammar}: "title:1 1:ok 2:ok 3:ok 4:ok 5:ok"`);
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence: clean, lineShape: V2, units: UNITS, verdict: "CLEAN" })),
    ).toHaveLength(4);
  });
});

// The sentence-audit shape: every unit as six checks, plus every listed sentence answering its facts count and four
// rulings, each broken ruling carried by its unit's check 5 or 6.
describe("parseReviewEvidenceLedger, sentence audit", () => {
  const V4 = "sentence-audit-v4";
  const SENTENCE_UNITS = [{ id: "title:1" }, { id: "title:1#1" }, { id: "comment:1" }, { id: "comment:1#1" }];
  const TITLE = "title:1 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok";
  const TITLE_SENTENCE = "title:1#1 facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok";
  const COMMENT = "comment:1 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok";
  const COMMENT_SENTENCE = "comment:1#1 facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok";
  const clean = [TITLE, TITLE_SENTENCE, COMMENT, COMMENT_SENTENCE].join("\n");

  it("reads a CLEAN ledger with a line per unit and per sentence", () => {
    const ledger = unwrap(
      parseReviewEvidenceLedger({ evidence: clean, lineShape: V4, units: SENTENCE_UNITS, verdict: "CLEAN" }),
    );
    expect([ledger.brokenCount, ledger.lines[1]]).toStrictEqual([
      0,
      {
        facts: 1,
        kind: "sentence",
        parentId: "title:1",
        rulings: { arithmetic: "ok", "mechanism-last": "ok", "one-fact": "ok", taxonomy: "ok" },
        unitId: "title:1#1",
        why: null,
      },
    ]);
  });

  it("reads a CLEAN ledger whose listed fragment counts zero facts as complete, the zero kept", () => {
    const evidence = clean.replace(
      COMMENT_SENTENCE,
      "comment:1#1 facts:0 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok",
    );
    const ledger = unwrap(
      parseReviewEvidenceLedger({ evidence, lineShape: V4, units: SENTENCE_UNITS, verdict: "CLEAN" }),
    );
    expect([ledger.brokenCount, ledger.lines.length, ledger.lines[3]]).toStrictEqual([
      0,
      4,
      {
        facts: 0,
        kind: "sentence",
        parentId: "comment:1",
        rulings: { arithmetic: "ok", "mechanism-last": "ok", "one-fact": "ok", taxonomy: "ok" },
        unitId: "comment:1#1",
        why: null,
      },
    ]);
  });

  // Verbatim from a recorded description pass that ended NO VERDICT, `incomplete-evidence-ledger`:
  // its reviewer counted both fragments at zero, and a grammar beginning at one read each line as missing.
  it("reads the two zero-fact lines a recorded pass answered as a complete ledger", () => {
    const recorded = [
      "body:23 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok",
      "body:23#1 facts:0 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok",
      "body:23#2 facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok",
      "body:26 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok",
      "body:26#1 facts:0 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok",
      "body:26#2 facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok",
    ];
    const units = recorded.map((line) => ({ id: line.split(" ")[0]! }));
    const ledger = unwrap(
      parseReviewEvidenceLedger({ evidence: recorded.join("\n"), lineShape: V4, units, verdict: "CLEAN" }),
    );
    expect([ledger.brokenCount, ledger.lines.map((line) => line.unitId)]).toStrictEqual([
      0,
      ["body:23", "body:23#1", "body:23#2", "body:26", "body:26#1", "body:26#2"],
    ]);
  });

  it("reads a two-fact sentence breaking one-fact, carried by its unit's check 5, counting the unit once", () => {
    const evidence = clean
      .replace(COMMENT, "comment:1 1:ok 2:ok 3:ok 4:ok 5:broken 6:ok -- packs two facts")
      .replace(
        COMMENT_SENTENCE,
        "comment:1#1 facts:2 one-fact:broken mechanism-last:ok taxonomy:ok arithmetic:ok -- reports X and is never retried",
      );
    const ledger = unwrap(
      parseReviewEvidenceLedger({ evidence, lineShape: V4, units: SENTENCE_UNITS, verdict: "BROKEN" }),
    );
    expect(ledger.brokenCount).toBe(1);
  });

  it("refuses a sentence whose broken ruling its unit does not carry, naming the check it owes", () => {
    const evidence = clean.replace(
      COMMENT_SENTENCE,
      "comment:1#1 facts:1 one-fact:ok mechanism-last:broken taxonomy:ok arithmetic:ok -- how before what",
    );
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence, lineShape: V4, units: SENTENCE_UNITS, verdict: "CLEAN" })),
    ).toStrictEqual(["comment:1#1 breaks mechanism-last, but comment:1 does not mark check 6 broken"]);
  });

  it("refuses a fact count disagreeing with one-fact, in either direction", () => {
    const tooMany = clean.replace(
      TITLE_SENTENCE,
      "title:1#1 facts:2 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok",
    );
    const tooFew = clean.replace(
      TITLE_SENTENCE,
      "title:1#1 facts:1 one-fact:broken mechanism-last:ok taxonomy:ok arithmetic:ok -- two facts",
    );
    expect([
      unwrapErr(
        parseReviewEvidenceLedger({ evidence: tooMany, lineShape: V4, units: SENTENCE_UNITS, verdict: "CLEAN" }),
      )[0],
      unwrapErr(
        parseReviewEvidenceLedger({ evidence: tooFew, lineShape: V4, units: SENTENCE_UNITS, verdict: "CLEAN" }),
      )[0],
    ]).toStrictEqual([
      `ledger line 2 counts 2 fact(s) but marks one-fact ok; one-fact is broken exactly when a sentence states more than one fact: "title:1#1 facts:2 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok"`,
      `ledger line 2 counts 1 fact(s) but marks one-fact broken; one-fact is broken exactly when a sentence states more than one fact: "title:1#1 facts:1 one-fact:broken mechanism-last:ok taxonomy:ok arithmetic:ok -- two facts"`,
    ]);
  });

  it("makes a skipped sentence INCOMPLETE rather than a free ok", () => {
    const evidence = clean.replace(`\n${COMMENT_SENTENCE}`, "");
    expect(
      unwrapErr(parseReviewEvidenceLedger({ evidence, lineShape: V4, units: SENTENCE_UNITS, verdict: "CLEAN" })),
    ).toStrictEqual(["the ledger leaves out 1 unit(s): comment:1#1"]);
  });

  it("refuses a sentence line with a reason on all-ok rulings, and one with no reason on a broken ruling", () => {
    const reasoned = clean.replace(TITLE_SENTENCE, `${TITLE_SENTENCE} -- fine`);
    const bare = clean
      .replace(TITLE, "title:1 1:ok 2:ok 3:ok 4:ok 5:ok 6:broken -- sums")
      .replace(TITLE_SENTENCE, "title:1#1 facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:broken");
    expect([
      unwrapErr(
        parseReviewEvidenceLedger({ evidence: reasoned, lineShape: V4, units: SENTENCE_UNITS, verdict: "CLEAN" }),
      )[0],
      unwrapErr(
        parseReviewEvidenceLedger({ evidence: bare, lineShape: V4, units: SENTENCE_UNITS, verdict: "BROKEN" }),
      )[0],
    ]).toStrictEqual([
      `ledger line 2 marks every ruling ok but gives a reason: "title:1#1 facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok -- fine"`,
      `ledger line 2 marks a ruling broken but gives no " -- <why>": "title:1#1 facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:broken"`,
    ]);
  });

  it("refuses a six-check ledger with no sentence lines over a sentence-audit packet", () => {
    const sixOnly = [TITLE, COMMENT].join("\n");
    expect(
      unwrapErr(
        parseReviewEvidenceLedger({ evidence: sixOnly, lineShape: V4, units: SENTENCE_UNITS, verdict: "CLEAN" }),
      ),
    ).toStrictEqual(["the ledger leaves out 2 unit(s): title:1#1, comment:1#1"]);
  });
});

describe("ledgerGrammarOf", () => {
  it("spells the one-verdict grammar exactly as the refusals quoted it before the per-check shape existed", () => {
    expect(ledgerGrammarOf({ lineShape: V1 })).toBe('"<unit id> ok" or "<unit id> broken <check 1-5> <why>"');
  });
});

describe("checkReviewEvidenceContract", () => {
  it("holds a per-check contract to the per-check grammar", () => {
    const problems = unwrapErr(
      checkReviewEvidenceContract({
        answer: { evidence: "title:1 ok\nbody:1 ok\nbody:3 ok", verdict: "CLEAN" },
        contract: { kind: "unit-ledger", lineShape: V2, units: UNITS },
      }),
    );
    expect(problems[0]).toBe(
      `${INCOMPLETE_LEDGER_PREFIX}ledger line 1 is not "<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok", with any check broken as "<n>:broken" and the line ending " -- <why>": "title:1 ok"`,
    );
  });

  it("holds an ordinary property to nothing", () => {
    expect(
      unwrap(checkReviewEvidenceContract({ answer: { evidence: "", verdict: "CLEAN" }, contract: undefined })),
    ).toBe(undefined);
  });

  it("prefixes every ledger problem so the pass reads INCOMPLETE", () => {
    const problems = unwrapErr(
      checkReviewEvidenceContract({
        answer: { evidence: "title:1 ok", verdict: "CLEAN" },
        contract: { kind: "unit-ledger", lineShape: V1, units: UNITS },
      }),
    );
    expect(problems).toStrictEqual([`${INCOMPLETE_LEDGER_PREFIX}the ledger leaves out 2 unit(s): body:1, body:3`]);
    expect(isIncompleteLedger({ problems })).toBe(true);
  });
});

describe("isIncompleteLedger", () => {
  it("is false for no problems and for a list holding any problem of the shared shape", () => {
    expect(isIncompleteLedger({ problems: [] })).toBe(false);
    expect(isIncompleteLedger({ problems: [`${INCOMPLETE_LEDGER_PREFIX}a`, "propertyId mismatch"] })).toBe(false);
  });
});
