/**
 * The C3 form's sentence-count rules, read through `c3FormErrors` as every write verb reads them: a proof slot's
 * reason is at most two sentences, and a check, a grouped check, a risk item's check and why one was not checked are
 * exactly one, each refusal naming the split it owes.
 */
import { readFileSync } from "node:fs";

import { describe, expect, it } from "vitest";

import { DESCRIPTION_RULE_FILES } from "../../../../outbound/github/descriptionReviewTypes.js";
import { c3FormErrors, type FormRuleIssue } from "../../../../outbound/github/formRules.js";
import { PROOF_REASON_CAP } from "../../../../outbound/github/formSentenceRules.js";
import type { PrBody } from "../../../../outbound/github/types.js";
import { FEATURE_BODY, FIX_BODY, P2_CHECKED, TESTS_ONLY_BODY, t } from "./fixtures.js";

/** Every issue on a body in the current layout, with no title and no clock. */
function issuesOf({ body }: { body: PrBody }): readonly FormRuleIssue[] {
  return c3FormErrors({ body, layout: 2, title: undefined, today: undefined });
}

/** Every issue on a body as `code path`. */
function codes({ body }: { body: PrBody }): readonly string[] {
  return issuesOf({ body }).map((issue) => `${issue.code} ${issue.path.join(".")}`);
}

describe("c3FormErrors — a proof reason is at most two sentences", () => {
  /** A body whose solution slot is the reason given, its problem slot untouched. */
  function withSolutionReason({ reason }: { reason: PrBody["checks"][number] }): PrBody {
    return { ...TESTS_ONLY_BODY, solutionProof: { kind: "reason", reason } };
  }

  it("states the cap in the same words as the rule file the description review reads", () => {
    const rulePath = "skills/github/reference/composing-a-body.md";
    const rule = readFileSync(new URL(`../../../../../${rulePath}`, import.meta.url), "utf8").replace(/\s+/gu, " ");
    expect(DESCRIPTION_RULE_FILES).toContain(rulePath);
    expect(rule).toContain(`so ${PROOF_REASON_CAP}.`);
  });

  it("refuses three sentences, naming the slot and where the rest goes", () => {
    const issues = issuesOf({
      body: withSolutionReason({
        reason: t({ text: "Not run yet. There is no screenshot. The checks below are the proof." }),
      }),
    });
    expect(issues.map((issue) => `${issue.code} ${issue.path.join(".")}`)).toStrictEqual([
      "PROOF_REASON_SENTENCES solutionProof.reason",
    ]);
    expect(issues[0]!.message).toBe(
      "solutionProof.reason is 3 sentences, and a proof slot's reason is at most two sentences: why there is no " +
        "screenshot, then where the proof is instead. Move a result into checks and an unrun check into notChecked",
    );
  });

  it("accepts the reason and the pointer to the proof, a final full stop omitted included", () => {
    expect(
      codes({
        body: withSolutionReason({
          reason: t({ text: "Nothing on screen changes. The checks below are the proof" }),
        }),
      }),
    ).toStrictEqual([]);
    expect(codes({ body: withSolutionReason({ reason: t({ text: "Nothing on screen changes." }) }) })).toStrictEqual(
      [],
    );
  });

  it("does not end a sentence on a code or link run's own full stop", () => {
    const reason: PrBody["checks"][number] = [
      { kind: "text", text: "Nothing on screen changes. " },
      { kind: "code", text: "yarn test. " },
      { kind: "text", text: " and " },
      { kind: "link", text: "the run. Twice.", url: "https://github.com/o/r/actions/runs/1" },
      { kind: "text", text: " judge it." },
    ];
    expect(codes({ body: withSolutionReason({ reason }) })).toStrictEqual([]);
  });

  it("does not end a sentence on an abbreviation's full stop, yet still counts a real third sentence", () => {
    const two = t({
      text: "Nothing changes on screen, e.g. only internals. The linked record, i.e. the run, is the proof.",
    });
    const three = t({ text: "Nothing changes on screen, e.g. only internals. The linked record shows it. Twice." });
    expect(codes({ body: withSolutionReason({ reason: two }) })).toStrictEqual([]);
    expect(codes({ body: withSolutionReason({ reason: three }) })).toStrictEqual([
      "PROOF_REASON_SENTENCES solutionProof.reason",
    ]);
  });

  it("counts a sentence that ends inside a closing quote", () => {
    const quoted = t({ text: 'No screenshot. "Nothing moves." Done.' });
    expect(codes({ body: withSolutionReason({ reason: quoted }) })).toStrictEqual([
      "PROOF_REASON_SENTENCES solutionProof.reason",
    ]);
  });

  it("reports both slots when both run long, and never a screenshot slot", () => {
    const long = t({ text: "One. Two. Three." });
    const both: PrBody = {
      ...TESTS_ONLY_BODY,
      problemProof: { kind: "reason", reason: long },
      solutionProof: { kind: "reason", reason: long },
    };
    expect(codes({ body: both }).filter((code) => code.startsWith("PROOF_REASON"))).toStrictEqual([
      "PROOF_REASON_SENTENCES problemProof.reason",
      "PROOF_REASON_SENTENCES solutionProof.reason",
    ]);
    expect(codes({ body: FEATURE_BODY })).toStrictEqual([]);
  });
});

describe("c3FormErrors — a check is one sentence", () => {
  it("refuses a two-sentence check, naming the cell and the split", () => {
    const issues = issuesOf({
      body: { ...FIX_BODY, checks: [t({ text: "It refuses an open store. It names the lock." })] },
    });
    expect(issues.map((issue) => `${issue.code} ${issue.path.join(".")}`)).toStrictEqual(["CHECK_SENTENCES checks.0"]);
    expect(issues[0]!.message).toBe("A check is 2 sentences, and a check is one sentence. Split it into two checks");
  });

  it("refuses a two-sentence grouped check at its own path", () => {
    const body: PrBody = {
      ...FIX_BODY,
      checkGroups: [{ items: [t({ text: "It refuses. It names the lock." })], label: t({ text: "The lock" }) }],
    };
    expect(codes({ body })).toStrictEqual(["CHECK_SENTENCES checkGroups.0.items.0"]);
  });

  it("refuses a checked risk item's two-sentence check, moving the second fact into another check", () => {
    const item = { ...P2_CHECKED, check: { check: "ran the sync twice. Both runs agreed", kind: "checked" as const } };
    const issues = issuesOf({ body: { ...FIX_BODY, risk: { items: [item] } } });
    expect(issues.map((issue) => `${issue.code} ${issue.path.join(".")}`)).toStrictEqual([
      "CHECK_SENTENCES risk.items.0.check.check",
    ]);
    expect(issues[0]!.message).toBe(
      "Risk item 1's check is 2 sentences, and a check is one sentence. Split it into two checks: move the second " +
        "fact into another check",
    );
  });

  it("refuses an unchecked risk item's two-sentence why, moving the second fact into Not checked", () => {
    const item = { ...P2_CHECKED, check: { kind: "unchecked" as const, why: "no staging copy exists. Nobody ran it" } };
    const issues = issuesOf({ body: { ...FIX_BODY, risk: { items: [item] } } });
    expect(issues.map((issue) => `${issue.code} ${issue.path.join(".")}`)).toStrictEqual([
      "CHECK_SENTENCES risk.items.0.check.why",
    ]);
    expect(issues[0]!.message).toBe(
      "Why risk item 1 was not checked is 2 sentences, and a check is one sentence. Split it into two checks: move " +
        "the second fact into Not checked",
    );
  });

  it("reports every bad cell of one form, in form order", () => {
    const two = t({ text: "One fact. Two facts." });
    const item = { ...P2_CHECKED, check: { check: "one. two", kind: "checked" as const } };
    const body: PrBody = {
      ...FIX_BODY,
      checkGroups: [{ items: [t({ text: "Fine." }), two], label: t({ text: "Group" }) }],
      checks: [two, t({ text: "Fine." }), two],
      risk: { items: [item] },
    };
    expect(codes({ body }).filter((code) => code.startsWith("CHECK_SENTENCES"))).toStrictEqual([
      "CHECK_SENTENCES checks.0",
      "CHECK_SENTENCES checks.2",
      "CHECK_SENTENCES checkGroups.0.items.1",
      "CHECK_SENTENCES risk.items.0.check.check",
    ]);
  });

  it("does not end a check on a code or link run's own full stop", () => {
    const check: PrBody["checks"][number] = [
      { kind: "code", text: "yarn test. " },
      { kind: "text", text: " passes on " },
      { kind: "link", text: "the run. Twice.", url: "https://github.com/o/r/actions/runs/1" },
      { kind: "text", text: "." },
    ];
    expect(codes({ body: { ...FIX_BODY, checks: [check] } })).toStrictEqual([]);
  });

  it("does not end a check on an abbreviation, yet counts a sentence closed inside a quote", () => {
    const abbreviated = t({ text: "It refuses an open store, e.g. one a sync holds." });
    const quoted = t({ text: 'It prints "refused." Then it exits.' });
    expect(codes({ body: { ...FIX_BODY, checks: [abbreviated] } })).toStrictEqual([]);
    expect(codes({ body: { ...FIX_BODY, checks: [quoted] } })).toStrictEqual(["CHECK_SENTENCES checks.0"]);
  });

  it("accepts one sentence with no closing full stop", () => {
    expect(codes({ body: { ...FIX_BODY, checks: [t({ text: "It refuses an open store" })] } })).toStrictEqual([]);
  });
});
