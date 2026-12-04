/**
 * The badge hovers of a C3 description, and the exact inverse of every one that carries a fact no section shows.
 *
 * Three hovers, each in plain sentences:
 *
 * - **risk**: `Worst case <worst>. <check>.` from the TOP risk item, or `… Not checked: <why>.` when nobody checked
 *   it — a risk with no check behind it says so rather than reading low.
 * - **problem**: `Seen <day>: <what>. <who ran it>.`, or the one-line reason it was not seen yet.
 * - **proof**: what kind of proof there is and who ran it, built from the two slots, never a grade. From layout 3 each
 *   shown side takes two sentences, `The <side> proof is <medium> from a real run. <who ran it>.`, so a description
 *   review counting one fact per sentence finds one in each.
 *
 * The risk and problem templates sit beside their inverses so they cannot drift apart; the proof hover's inverse is
 * `./proofHoverRead.ts`, built from the words exported here. `./parse.ts` still re-renders and compares bytes, so an
 * inverse that read something the template never wrote is caught there.
 *
 * ## Why a hover is capped, and where the number comes from
 *
 * A hover is an HTML `title` attribute, and how much of one a reader is shown is the browser's choice, not
 * GitHub's: a description's `title` reaches the page whole. Measured on one of this repository's own pull
 * requests, read back with `slopweaver github read <its url>`: the renderer wrote the problem hover
 * whole, 292 characters, and the owner saw it cut off on hover. So the cut is the browser's tooltip, which nothing
 * here can measure without driving one. {@link HOVER_MAX} is therefore a conservative constant, not a measured
 * boundary: 200 characters, under the length that was seen cut, and a derived hover over it is refused rather than
 * shortened, because a shortened one changes what it says.
 */
import { isoOfLongDay, longDay } from "./days.js";
import type { BodyLayout, ProblemSeen, ProofActor, ProofSlotActor, RiskItem } from "./types.js";

/** The longest hover the door writes; see the module header for what was and was not measured. */
export const HOVER_MAX = 200;

/** The closing words a hover's sentence ends on, added here and never authored. */
function sentence({ text }: { text: string }): string {
  return `${text}.`;
}

/**
 * The risk hover, from the top item.
 *
 * @param top the first-ranked risk item, whose kind sets the level
 * @returns the hover text, unescaped
 */
export function riskHover({ top }: { top: RiskItem }): string {
  const check = top.check.kind === "checked" ? sentence({ text: top.check.check }) : `Not checked: ${top.check.why}.`;
  return `Worst case ${sentence({ text: top.worst })} ${check}`;
}

/** The inverse of {@link riskHover}: the worst case runs to the first `. `, which the schema refuses inside it. */
const RISK_HOVER = /^Worst case (.+?)\. (?:Not checked: (.+)|(.+))\.$/u;

/**
 * Recover the top risk item's worst case and check from its hover.
 *
 * @param text the decoded hover
 * @returns the two fields, or undefined when the text is not the template
 */
export function readRiskHover({ text }: { text: string }): Pick<RiskItem, "worst" | "check"> | undefined {
  const match = RISK_HOVER.exec(text);
  if (match === null) {
    return undefined;
  }
  const worst = match[1]!;
  const why = match[2];
  if (why !== undefined) {
    return { check: { kind: "unchecked", why }, worst };
  }
  return { check: { check: match[3]!, kind: "checked" }, worst };
}

/** The sentence a seen problem's hover ends on, saying who ran it — or that nothing records who did. */
export const SEEN_BY: Readonly<Record<ProofActor | "unrecorded", string>> = {
  agent: "An agent ran it.",
  owner: "The owner ran it.",
  unrecorded: "Who ran it isn't recorded.",
};

/**
 * The problem hover: when it was seen, what was seen and who ran it; or why it was not seen yet.
 *
 * @param seen the problem's seen state
 * @returns the hover text, unescaped
 */
export function problemHover({ seen }: { seen: ProblemSeen }): string {
  if (seen.kind === "not-seen") {
    return sentence({ text: seen.why });
  }
  return `${SEEN_WORD}${longDay({ day: seen.on })}${SEEN_SEPARATOR}${sentence({ text: seen.what })} ${SEEN_BY[seen.by]}`;
}

/** The word a seen problem's hover opens on, before its typed day. */
const SEEN_WORD = "Seen ";

/** What joins the typed day to the authored `what` in one sentence. */
const SEEN_SEPARATOR = ": ";

/**
 * The seen hover's opening: the renderer's word and the typed day as {@link longDay} writes it (captured), joined to the
 * authored `what` in one sentence. A description review's sentence split strips it, as it strips
 * {@link REASON_HOVER_PREFIXES}, so the sentence it audits is the author's words alone
 * (`./descriptionReviewSentences.ts`).
 */
export const SEEN_HOVER_OPENING = new RegExp(`^${SEEN_WORD}(\\d{1,2} [A-Z][a-z]{2} \\d{4})${SEEN_SEPARATOR}`, "u");

/** The inverse of {@link problemHover}'s seen template. */
const SEEN_HOVER = new RegExp(
  `${SEEN_HOVER_OPENING.source}(.+)\\. (An agent ran it\\.|The owner ran it\\.|Who ran it isn't recorded\\.)$`,
  "u",
);

/**
 * Recover the seen state from a seen problem's hover.
 *
 * @param text the decoded hover
 * @returns the seen state, or undefined when the text is not the template or its day is not real
 */
export function readSeenHover({ text }: { text: string }): ProblemSeen | undefined {
  const match = SEEN_HOVER.exec(text);
  const on = match === null ? undefined : isoOfLongDay({ text: match[1]! });
  if (match === null || on === undefined) {
    return undefined;
  }
  const by = (["agent", "owner", "unrecorded"] as const).find((actor) => SEEN_BY[actor] === match[3]);
  return by === undefined ? undefined : { by, kind: "seen", on, what: match[2]! };
}

/**
 * Recover the reason a problem was not seen from its hover.
 *
 * @param text the decoded hover
 * @returns the not-seen state, or undefined when the text does not end on the full stop the template adds
 */
export function readNotSeenHover({ text }: { text: string }): ProblemSeen | undefined {
  if (!text.endsWith(".") || text.length < 2) {
    return undefined;
  }
  return { kind: "not-seen", why: text.slice(0, -1) };
}

/** How a hover names an actor. */
export const ACTOR_WORDS: Readonly<Record<ProofActor, string>> = { agent: "an agent", owner: "the owner" };

/**
 * How a side-labelled hover says who ran one side. A hover naming an unrecorded side is labelled per side, so a
 * recorded actor beside it is said this way too, and every published owner-or-agent hover keeps its old words.
 */
export const ACTOR_CLAUSE: Readonly<Record<ProofSlotActor, string>> = {
  agent: "an agent ran it",
  owner: "the owner ran it",
  unrecorded: "who ran it isn't recorded",
};

/** The sentence a one-side hover says after a run nothing records the runner of. */
const UNRECORDED_SENTENCE = " Who ran it isn't recorded.";

/**
 * Which shown side is quoted output rather than a screenshot, and whether nothing on screen changes. Absent, every
 * shown side is a screenshot and the hover keeps the wording every body published before quotes carries.
 */
export interface QuotedHover {
  readonly problem: boolean;
  readonly solution: boolean;
  /** `visualProof: nothing-on-screen`, which no badge alt says once a side is shown, so the hover says it. */
  readonly nothingOnScreen: boolean;
}

/** The one shown side's quote facts: present only when that side is quoted output. */
export interface QuotedSideHover {
  readonly nothingOnScreen: boolean;
}

/** What the proof hover is built from: who ran each shown side, and the plain reason for each reason slot. */
export type ProofHoverInput =
  | {
      readonly kind: "both";
      readonly problemBy: ProofSlotActor;
      readonly solutionBy: ProofSlotActor;
      readonly quoted?: QuotedHover | undefined;
    }
  | {
      readonly kind: "solution-only";
      readonly solutionBy: ProofSlotActor;
      readonly problemReason: string;
      readonly quoted?: QuotedSideHover | undefined;
    }
  | {
      readonly kind: "problem-only";
      readonly problemBy: ProofSlotActor;
      readonly solutionReason: string;
      readonly quoted?: QuotedSideHover | undefined;
    }
  | { readonly kind: "tests-only"; readonly solutionReason: string }
  | { readonly kind: "not-run"; readonly solutionReason: string };

/** The sentence a quote's hover adds for `nothing-on-screen`, read back by `./proofHoverRead.ts`. */
const NOTHING_ON_SCREEN = " Nothing on screen changes.";

/** How a hover names one shown side's medium, capitalised when it opens the hover. */
function mediumWords({ quoted, opening }: { quoted: boolean; opening: boolean }): string {
  if (quoted) {
    return opening ? "Quoted output" : "quoted output";
  }
  return opening ? "A screenshot" : "a screenshot";
}

/** The marker sentence, when nothing on screen changes. */
function nothingOnScreenOf({ nothingOnScreen }: { nothingOnScreen: boolean }): string {
  return nothingOnScreen ? NOTHING_ON_SCREEN : "";
}

/** The marker sentence of one shown side, which only a quoted side can carry. */
function sideMarkerOf({ quoted }: { quoted: QuotedSideHover | undefined }): string {
  return quoted === undefined ? "" : nothingOnScreenOf(quoted);
}

/** The side-labelled hover of two shown sides, written when either side's runner is unrecorded. */
function labelledBothHover({
  problemBy,
  solutionBy,
  quoted,
}: {
  problemBy: ProofSlotActor;
  solutionBy: ProofSlotActor;
  quoted: QuotedHover | undefined;
}): string {
  const problemQuoted = quoted?.problem === true;
  const solutionQuoted = quoted?.solution === true;
  return (
    `Problem proof: ${mediumWords({ opening: false, quoted: problemQuoted })} from a real run; ` +
    `${ACTOR_CLAUSE[problemBy]}. Solution proof: ${mediumWords({ opening: false, quoted: solutionQuoted })} from a ` +
    `real run; ${ACTOR_CLAUSE[solutionBy]}.${sideMarkerOf({ quoted })}`
  );
}

/** A reason as a hover ends it: its own closing punctuation, or a full stop added. */
function reasonSentence({ text }: { text: string }): string {
  const trimmed = text.trim();
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

/** The hover of two shown sides: side-labelled when either runner is unrecorded, else the published wording. */
function bothHover({ input }: { input: Extract<ProofHoverInput, { kind: "both" }> }): string {
  const { problemBy, solutionBy, quoted } = input;
  if (problemBy === "unrecorded" || solutionBy === "unrecorded") {
    return labelledBothHover({ problemBy, quoted, solutionBy });
  }
  if (quoted !== undefined) {
    return (
      `${mediumWords({ opening: true, quoted: quoted.problem })} of the problem before this change, run by ` +
      `${ACTOR_WORDS[problemBy]}, and ${mediumWords({ opening: false, quoted: quoted.solution })} of ` +
      `the solution after it, run by ${ACTOR_WORDS[solutionBy]}.${nothingOnScreenOf(quoted)}`
    );
  }
  if (problemBy === solutionBy) {
    return (
      "Screenshots of the problem before this change and the solution after it, from real runs by " +
      `${ACTOR_WORDS[problemBy]}.`
    );
  }
  return (
    `Screenshots of the problem before this change, run by ${ACTOR_WORDS[problemBy]}, and the solution ` +
    `after it, run by ${ACTOR_WORDS[solutionBy]}.`
  );
}

/** Layout 3's two sentences for one shown side: what its proof is, then who ran it. */
function sideSentences({
  side,
  quoted,
  by,
}: {
  side: "problem" | "solution";
  quoted: boolean;
  by: ProofSlotActor;
}): string {
  return `The ${side} proof is ${mediumWords({ opening: false, quoted })} from a real run. ${SEEN_BY[by]}`;
}

/** Layout 3's hover of two shown sides: each side's two sentences, then the marker sentence of a quote. */
function sentencedBothHover({ input }: { input: Extract<ProofHoverInput, { kind: "both" }> }): string {
  const { problemBy, solutionBy, quoted } = input;
  const problem = sideSentences({ by: problemBy, quoted: quoted?.problem === true, side: "problem" });
  const solution = sideSentences({ by: solutionBy, quoted: quoted?.solution === true, side: "solution" });
  const marker = quoted === undefined ? "" : nothingOnScreenOf(quoted);
  return `${problem} ${solution}${marker}`;
}

/** The hover of one shown side, ending on the sentence that says why the other side is missing. */
function oneSideHover({
  side,
  by,
  quoted,
  missing,
  layout,
}: {
  side: "problem" | "solution";
  by: ProofSlotActor;
  quoted: QuotedSideHover | undefined;
  missing: string;
  layout: BodyLayout;
}): string {
  if (layout === 3) {
    return `${sideSentences({ by, quoted: quoted !== undefined, side })}${sideMarkerOf({ quoted })} ${missing}`;
  }
  const opening = `${mediumWords({ opening: true, quoted: quoted !== undefined })} of the ${side} from a real run`;
  if (by === "unrecorded") {
    return `${opening}.${UNRECORDED_SENTENCE}${sideMarkerOf({ quoted })} ${missing}`;
  }
  return `${opening} by ${ACTOR_WORDS[by]}.${sideMarkerOf({ quoted })} ${missing}`;
}

/** The fixed opening the solution-only hover writes before the problem slot's authored reason. */
export const PROBLEM_NOT_CAPTURED_PREFIX = "The problem wasn't captured: ";

/** The fixed opening the problem-only hover writes before the solution slot's authored reason. */
export const SOLUTION_NOT_SHOWN_PREFIX = "The solution isn't shown yet: ";

/** The fixed opening the not-run hover writes before the solution slot's authored reason. */
const NOT_RUN_PREFIX = "Not run for real yet: ";

/**
 * Every fixed opening a proof hover joins to an authored reason in one sentence. The renderer wrote these words and
 * the author wrote only what follows, so a description review's sentence split leaves them out of the sentence it
 * audits (`./descriptionReviewSentences.ts`).
 */
export const REASON_HOVER_PREFIXES = [PROBLEM_NOT_CAPTURED_PREFIX, SOLUTION_NOT_SHOWN_PREFIX, NOT_RUN_PREFIX];

/**
 * The proof hover: what kind of proof there is and who ran it, never a grade.
 *
 * A tests-only hover opens on a fixed clause and then quotes the solution's reason. Layout 1's clause claimed
 * "nothing on screen changes", which contradicted a reason saying something else, so from layout 2 it claims only
 * that there are no screenshots and the reason says why.
 *
 * @param input the slots, reduced to what the hover says
 * @param layout the body layout the hover is rendered for
 * @returns the hover text, unescaped
 */
export function proofHover({ input, layout }: { input: ProofHoverInput; layout: BodyLayout }): string {
  switch (input.kind) {
    case "both":
      return layout === 3 ? sentencedBothHover({ input }) : bothHover({ input });
    case "solution-only":
      return oneSideHover({
        by: input.solutionBy,
        layout,
        missing: `${PROBLEM_NOT_CAPTURED_PREFIX}${reasonSentence({ text: input.problemReason })}`,
        quoted: input.quoted,
        side: "solution",
      });
    case "problem-only":
      return oneSideHover({
        by: input.problemBy,
        layout,
        missing: `${SOLUTION_NOT_SHOWN_PREFIX}${reasonSentence({ text: input.solutionReason })}`,
        quoted: input.quoted,
        side: "problem",
      });
    case "tests-only":
      if (layout === 1) {
        return `No screenshots, since nothing on screen changes. ${reasonSentence({ text: input.solutionReason })}`;
      }
      return `No screenshots. ${reasonSentence({ text: input.solutionReason })}`;
    case "not-run":
      return `${NOT_RUN_PREFIX}${reasonSentence({ text: input.solutionReason })}`;
  }
}
