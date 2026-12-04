/*
 * The sentence half of a `sentence-audit-v4` ledger: a sentence line parses only when its fact count, its rulings and
 * its reason agree, and a broken ruling must be carried by its unit's check 5 or 6. Synthetic ids only.
 */
import { describe, expect, it } from "vitest";

import {
  isSentenceLedgerId,
  parseSentenceLine,
  SENTENCE_GRAMMAR,
  sentenceAgreementProblems,
} from "../../../codex/reviewEvidenceSentenceLine.js";

const CLEAN = "comment:1#2 facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok";
const TWO_FACTS = "comment:1#2 facts:2 one-fact:broken mechanism-last:ok taxonomy:ok arithmetic:ok -- two facts";
const TAXONOMY = "body:3#1 facts:1 one-fact:ok mechanism-last:ok taxonomy:broken arithmetic:ok -- lists all four";

describe("isSentenceLedgerId", () => {
  it("names a sentence id and refuses a unit id or a zero index", () => {
    expect([
      isSentenceLedgerId({ id: "body:25#2" }),
      isSentenceLedgerId({ id: "body:25" }),
      isSentenceLedgerId({ id: "body:25#0" }),
    ]).toStrictEqual([true, false, false]);
  });
});

describe("parseSentenceLine", () => {
  it("reads a clean line and a broken one with its reason", () => {
    expect([
      parseSentenceLine({ line: CLEAN, number: 1 }),
      parseSentenceLine({ line: TWO_FACTS, number: 2 }),
    ]).toStrictEqual([
      {
        facts: 1,
        kind: "sentence",
        parentId: "comment:1",
        rulings: { arithmetic: "ok", "mechanism-last": "ok", "one-fact": "ok", taxonomy: "ok" },
        unitId: "comment:1#2",
        why: null,
      },
      {
        facts: 2,
        kind: "sentence",
        parentId: "comment:1",
        rulings: { arithmetic: "ok", "mechanism-last": "ok", "one-fact": "broken", taxonomy: "ok" },
        unitId: "comment:1#2",
        why: "two facts",
      },
    ]);
  });

  it("refuses a fact count that disagrees with one-fact, a broken ruling with no reason, and an ok line with one", () => {
    const counted = "comment:1#2 facts:2 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok";
    const unexplained = "comment:1#2 facts:1 one-fact:ok mechanism-last:broken taxonomy:ok arithmetic:ok";
    expect([
      parseSentenceLine({ line: counted, number: 4 }),
      parseSentenceLine({ line: unexplained, number: 5 }),
      parseSentenceLine({ line: `${CLEAN} -- fine`, number: 6 }),
    ]).toStrictEqual([
      `ledger line 4 counts 2 fact(s) but marks one-fact ok; one-fact is broken exactly when a sentence states more than one fact: ${JSON.stringify(counted)}`,
      `ledger line 5 marks a ruling broken but gives no " -- <why>": ${JSON.stringify(unexplained)}`,
      `ledger line 6 marks every ruling ok but gives a reason: ${JSON.stringify(`${CLEAN} -- fine`)}`,
    ]);
  });

  it("reads a zero-fact fragment as an all-ok line and keeps the zero as written", () => {
    const zero = "body:31#1 facts:0 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok";
    expect(parseSentenceLine({ line: zero, number: 1 })).toStrictEqual({
      facts: 0,
      kind: "sentence",
      parentId: "body:31",
      rulings: { arithmetic: "ok", "mechanism-last": "ok", "one-fact": "ok", taxonomy: "ok" },
      unitId: "body:31#1",
      why: null,
    });
  });

  it("refuses zero beside a broken one-fact, and a padded or negative zero", () => {
    const zeroBroken = "body:31#1 facts:0 one-fact:broken mechanism-last:ok taxonomy:ok arithmetic:ok -- no facts";
    const padded = "body:31#1 facts:00 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok";
    const negative = "body:31#1 facts:-1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok";
    expect([
      parseSentenceLine({ line: zeroBroken, number: 7 }),
      parseSentenceLine({ line: padded, number: 8 }),
      parseSentenceLine({ line: negative, number: 9 }),
    ]).toStrictEqual([
      `ledger line 7 counts 0 fact(s) but marks one-fact broken; one-fact is broken exactly when a sentence states more than one fact: ${JSON.stringify(zeroBroken)}`,
      `ledger line 8 is not ${SENTENCE_GRAMMAR}: ${JSON.stringify(padded)}`,
      `ledger line 9 is not ${SENTENCE_GRAMMAR}: ${JSON.stringify(negative)}`,
    ]);
  });

  it("refuses a line with the rulings out of order", () => {
    const reordered = "comment:1#2 facts:1 mechanism-last:ok one-fact:ok taxonomy:ok arithmetic:ok";
    expect(parseSentenceLine({ line: reordered, number: 3 })).toContain("ledger line 3 is not");
  });
});

describe("sentenceAgreementProblems", () => {
  const twoFacts = parseSentenceLine({ line: TWO_FACTS, number: 1 });
  const taxonomy = parseSentenceLine({ line: TAXONOMY, number: 2 });
  const sentences = [twoFacts, taxonomy].filter((line) => typeof line !== "string");

  it("parses both fixtures", () => {
    expect(sentences.length).toBe(2);
  });

  it("asks a broken one-fact for its unit's check 5 and a broken taxonomy for check 6", () => {
    const unitChecks = new Map([
      ["comment:1", ["ok", "ok", "ok", "ok", "ok", "ok"] as const],
      ["body:3", ["ok", "ok", "ok", "ok", "broken", "ok"] as const],
    ]);
    expect(sentenceAgreementProblems({ sentences, unitChecks })).toStrictEqual([
      "comment:1#2 breaks one-fact, but comment:1 does not mark check 5 broken",
      "body:3#1 breaks taxonomy, but body:3 does not mark check 6 broken",
    ]);
  });

  it("is clean when each unit carries the break, and names a sentence whose unit has no line", () => {
    const carried = new Map([
      ["comment:1", ["ok", "ok", "ok", "ok", "broken", "ok"] as const],
      ["body:3", ["ok", "ok", "ok", "ok", "ok", "broken"] as const],
    ]);
    expect([
      sentenceAgreementProblems({ sentences, unitChecks: carried }),
      sentenceAgreementProblems({ sentences, unitChecks: new Map() }),
    ]).toStrictEqual([
      [],
      [
        "the ledger answers comment:1#2 but gives its unit comment:1 no line",
        "the ledger answers body:3#1 but gives its unit body:3 no line",
      ],
    ]);
  });
});
