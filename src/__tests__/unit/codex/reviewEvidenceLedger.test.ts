/*
 * The unit ledger a contracted review answer's evidence must be: every unit named once, the verdict agreeing, and
 * every problem reported at once, each prefixed so a pass reads INCOMPLETE rather than invalid.
 */
import { describe, expect, it } from "vitest";

import {
  checkReviewEvidenceContract,
  INCOMPLETE_LEDGER_PREFIX,
  isIncompleteLedger,
  parseReviewEvidenceLedger,
} from "../../../codex/reviewEvidenceLedger.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

const UNITS = [{ id: "title:1" }, { id: "body:1" }, { id: "body:3" }];

describe("parseReviewEvidenceLedger", () => {
  it("reads a CLEAN ledger naming every unit once, in any order, with a final newline", () => {
    const ledger = unwrap(
      parseReviewEvidenceLedger({ evidence: "body:3 ok\ntitle:1 ok\nbody:1 ok\n", units: UNITS, verdict: "CLEAN" }),
    );
    expect(ledger.brokenCount).toBe(0);
    expect(ledger.lines.map((line) => line.unitId)).toStrictEqual(["body:3", "title:1", "body:1"]);
  });

  it("reads a broken line's check and reason", () => {
    const evidence = "title:1 ok\nbody:1 broken 2 the count is not in change/\nbody:3 ok";
    const ledger = unwrap(parseReviewEvidenceLedger({ evidence, units: UNITS, verdict: "BROKEN" }));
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
    const ledger = unwrap(parseReviewEvidenceLedger({ evidence, units: UNITS, verdict: "BROKEN" }));
    expect(ledger.lines.slice(0, 2)).toStrictEqual([
      { check: 5, kind: "broken", unitId: "title:1", why: "two facts in one sentence" },
      { check: 5, kind: "broken", unitId: "body:1", why: "two facts" },
    ]);
    const other = "title:1 broken rule 5 two facts\nbody:1 ok\nbody:3 ok";
    expect(unwrapErr(parseReviewEvidenceLedger({ evidence: other, units: UNITS, verdict: "BROKEN" }))[0]).toBe(
      'ledger line 1 is not "<unit id> ok" or "<unit id> broken <check 1-5> <why>": "title:1 broken rule 5 two facts"',
    );
  });

  it("reports every problem at once: a bad line, a repeat, an invented unit, a missing one and the verdict", () => {
    const evidence = "title:1 ok\ntitle:1 ok\nbody:9 ok\nbody:1 broken 6 no such check";
    expect(unwrapErr(parseReviewEvidenceLedger({ evidence, units: UNITS, verdict: "BROKEN" }))).toStrictEqual([
      'ledger line 4 is not "<unit id> ok" or "<unit id> broken <check 1-5> <why>": "body:1 broken 6 no such check"',
      "the ledger names title:1 more than once",
      "the ledger names body:9, which is not a unit in units.txt",
      "the ledger leaves out 2 unit(s): body:1, body:3",
      "verdict BROKEN, but no ledger line is broken",
    ]);
  });

  it("refuses a CLEAN verdict over a broken line", () => {
    const evidence = "title:1 ok\nbody:1 broken 1 not in change/\nbody:3 ok";
    expect(unwrapErr(parseReviewEvidenceLedger({ evidence, units: UNITS, verdict: "CLEAN" }))).toStrictEqual([
      "verdict CLEAN, but 1 ledger line(s) are broken",
    ]);
  });

  it("refuses a contract naming no units", () => {
    expect(unwrapErr(parseReviewEvidenceLedger({ evidence: "title:1 ok", units: [], verdict: "CLEAN" }))).toStrictEqual(
      ["the contract names no units, so no ledger can account for the review"],
    );
  });
});

describe("checkReviewEvidenceContract", () => {
  it("holds an ordinary property to nothing", () => {
    expect(
      unwrap(checkReviewEvidenceContract({ answer: { evidence: "", verdict: "CLEAN" }, contract: undefined })),
    ).toBe(undefined);
  });

  it("prefixes every ledger problem so the pass reads INCOMPLETE", () => {
    const problems = unwrapErr(
      checkReviewEvidenceContract({
        answer: { evidence: "title:1 ok", verdict: "CLEAN" },
        contract: { kind: "unit-ledger", units: UNITS },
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
