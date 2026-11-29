/**
 * The C3 form's sentence-count rules: a proof slot's reason is at most two sentences, and a check is exactly one.
 * Both count sentences the same way, so a code or link run, an abbreviation's stop and a stop inside a closing quote
 * never move the count. Read by `./formRules.ts`'s `c3FormErrors`, whose refusals every write verb and a dry run print.
 */
import { splitSentences } from "../../briefing/sentences.js";
import type { FormRuleIssue } from "./formRules.js";
import type { Content, PrBody } from "./types.js";

/** The most sentences a proof reason carries: why there is no screenshot, then where the proof is instead. */
const PROOF_REASON_SENTENCES_MAX = 2;

/**
 * The cap in words, printed by the refusal and carried verbatim by `skills/github/reference/composing-a-body.md`,
 * which the description review reads: the reviewer and the schema state one cap in one sentence.
 *
 * @internal exported so a unit test can hold the rule file to the same words
 */
export const PROOF_REASON_CAP =
  "a proof slot's reason is at most two sentences: why there is no screenshot, then where the proof is instead";

/** An abbreviation whose own full stop is not a sentence's end ("e.g. only internals" is one sentence). */
const ABBREVIATION = /\b(?:e\.g|i\.e|etc|vs|cf)\./giu;

/** A sentence's terminator followed by closing quotes or brackets, which hide the end from the splitter. */
const CLOSED_TERMINATOR = /([.!?]+)["'”’)\]]+/gu;

/**
 * Plain prose as the sentence count reads it: an abbreviation's stop is dropped, because it ends no sentence, and a
 * stop inside a closing quote (`"Tests pass." Done.`) still ends its sentence.
 */
function sentenceTextOf({ text }: { text: string }): string {
  return text.replace(ABBREVIATION, "x").replace(CLOSED_TERMINATOR, "$1");
}

/**
 * A content cell's prose as the sentence count reads it: a code or link run is one placeholder word, so an
 * identifier's full stop or a linked title's own punctuation never ends the author's sentence.
 */
function sentenceProseOf({ content }: { content: Content }): string {
  return sentenceTextOf({
    text: content.map((run) => (run.kind === "code" || run.kind === "link" ? "x" : run.text)).join(""),
  });
}

/**
 * A proof reason past {@link PROOF_REASON_SENTENCES_MAX} sentences. Its first sentence says why there is no
 * screenshot and its second, when there is one, where the proof is instead (the checks or a linked record, never a
 * test, whose common shapes `./descriptionWords.ts` refuses); a result belongs in `checks` and an unrun check in
 * `notChecked`. Refused here so a description review never has to choose between "one sentence" and "one fact per
 * sentence".
 *
 * @returns one issue per proof slot whose reason carries too many sentences
 */
export function proofReasonSentenceIssues({ body }: { body: PrBody }): readonly FormRuleIssue[] {
  return (["problemProof", "solutionProof"] as const).flatMap((field): FormRuleIssue[] => {
    const slot = body[field];
    if (slot.kind !== "reason") {
      return [];
    }
    const sentences = splitSentences({ text: sentenceProseOf({ content: slot.reason }) }).length;
    if (sentences <= PROOF_REASON_SENTENCES_MAX) {
      return [];
    }
    return [
      {
        code: "PROOF_REASON_SENTENCES",
        message:
          `${field}.reason is ${String(sentences)} sentences, and ${PROOF_REASON_CAP}. Move a result into checks and ` +
          "an unrun check into notChecked",
        path: [field, "reason"],
      },
    ];
  });
}

/**
 * The remedy for a check cell that packs more than one fact, printed by the form's refusal and by the above-the-fold
 * gate alike (`./aboveFold.ts`), so the form, the gate and the description review name one fix for one cell.
 */
export const CHECK_SPLIT_REMEDY = {
  check: "Split it into two checks",
  checkedRisk: "Split it into two checks: move the second fact into another check",
  uncheckedRisk: "Split it into two checks: move the second fact into Not checked",
} as const;

/**
 * The remedy for a cell over its word cap, printed by the form's `WORD_CAP` refusal (`./formRules.ts`) and by the
 * above-the-fold gate's long-sentence finding on a check cell (`./aboveFold.ts`). Every check cell's cap sits under
 * the fold's sentence maximum, so a sentence too long for the fold is always over the cap too, and both name this
 * one fix: a cell that could hold run output never trims it, nor splits it across checks, but quotes it.
 */
export const LENGTH_REMEDY = {
  output: "Trim it. Output a run printed is not trimmed: it goes verbatim in a proof slot's quote",
  plain: "Trim it",
} as const;

/** One check cell carrying other than one sentence, else nothing. */
function checkSentenceIssue({
  sentences,
  path,
  what,
  remedy,
}: {
  sentences: number;
  path: readonly (string | number)[];
  what: string;
  remedy: string;
}): readonly FormRuleIssue[] {
  if (sentences === 1) {
    return [];
  }
  return [
    {
      code: "CHECK_SENTENCES",
      message: `${what} is ${String(sentences)} sentences, and a check is one sentence. ${remedy}`,
      path,
    },
  ];
}

/** A check content cell's issues, read with the same sentence count a proof reason is. */
function contentCheckSentenceIssues({
  content,
  path,
}: {
  content: Content;
  path: readonly (string | number)[];
}): readonly FormRuleIssue[] {
  return checkSentenceIssue({
    path,
    remedy: CHECK_SPLIT_REMEDY.check,
    sentences: splitSentences({ text: sentenceProseOf({ content }) }).length,
    what: "A check",
  });
}

/** Every grouped check carrying other than one sentence. */
function groupCheckSentenceIssues({ body }: { body: PrBody }): readonly FormRuleIssue[] {
  if (body.checkGroups === undefined) {
    return [];
  }
  return body.checkGroups.flatMap((group, groupIndex) =>
    group.items.flatMap((content, index) =>
      contentCheckSentenceIssues({ content, path: ["checkGroups", groupIndex, "items", index] }),
    ),
  );
}

/**
 * Every check cell carrying other than one sentence: a check, a grouped check, a risk item's check, and why a risk
 * item was not checked. A check is one fact, so a second sentence is a second check. Refused at the layer every write
 * verb and a dry run read, so the form, the above-the-fold gate and a description review name one remedy.
 *
 * @returns one issue per check cell, each naming its path and the split it owes
 */
export function checkSentenceIssues({ body }: { body: PrBody }): readonly FormRuleIssue[] {
  return [
    ...body.checks.flatMap((content, index) => contentCheckSentenceIssues({ content, path: ["checks", index] })),
    ...groupCheckSentenceIssues({ body }),
    ...body.risk.items.flatMap((item, index) => {
      const number = String(index + 1);
      if (item.check.kind === "checked") {
        return checkSentenceIssue({
          path: ["risk", "items", index, "check", "check"],
          remedy: CHECK_SPLIT_REMEDY.checkedRisk,
          sentences: splitSentences({ text: sentenceTextOf({ text: item.check.check }) }).length,
          what: `Risk item ${number}'s check`,
        });
      }
      return checkSentenceIssue({
        path: ["risk", "items", index, "check", "why"],
        remedy: CHECK_SPLIT_REMEDY.uncheckedRisk,
        sentences: splitSentences({ text: sentenceTextOf({ text: item.check.why }) }).length,
        what: `Why risk item ${number} was not checked`,
      });
    }),
  ];
}
