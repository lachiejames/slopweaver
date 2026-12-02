/**
 * Sections 5–9 of the reviewer's packet (`./review.ts`): the live-read plan the decision sanctioned, what the answer
 * says it read, its citations, the owner's applicable directives and the mined voice principles. Pure, composed from
 * the answer's own bytes and the decision that dispatched it, never from anything the answer's author wrote about it.
 */
import type { AnswerFormAnswer } from "../../outbound/assistant/answerForm.js";
import type { RespondDecision } from "./tier.js";

/**
 * Sections 5–9 of the packet: the plan, the grounding, the citations, the directives, and the voice rules.
 *
 * @param answer the composed answer, whose grounding and citations sections 6 and 7 quote
 * @param briefPath the brief file whose `routingInput.ownerDirectives` holds the owner's current rulings
 * @param decision the decision that dispatched the answer — its `needs` are the sanctioned live-read plan
 * @param ownerDirectiveCount how many owner directives the brief carries, so an empty set reads as checked
 * @param voicePrinciples the owner's binding voice rules from the brief's profile, named one per line
 * @returns the sections' lines, in order
 */
export function packetEvidenceSections({
  answer,
  briefPath,
  decision,
  ownerDirectiveCount,
  voicePrinciples,
}: {
  answer: AnswerFormAnswer;
  briefPath: string;
  decision: RespondDecision;
  ownerDirectiveCount: number;
  voicePrinciples: readonly string[];
}): readonly string[] {
  const plan =
    decision.needs.length === 0
      ? "- none — the decision named no live reads; the answer must rest on context and judgement alone"
      : decision.needs.map((need) => `- \`${need.capabilityId}\` (${need.requirement}): ${need.reason}`).join("\n");
  const citations =
    answer.citations.length === 0
      ? "- none"
      : answer.citations.map((citation) => `- ${citation.label} ${citation.url}`).join("\n");
  const directives =
    ownerDirectiveCount === 0
      ? "None loaded — there is no owner correction to apply to these records."
      : `${String(ownerDirectiveCount)} loaded. Read \`${briefPath}\` at \`routingInput.ownerDirectives\` and apply any ` +
        "whose described situation matches; never quote one.";
  return [
    "## 5. The live-read plan the decision sanctioned",
    "",
    plan,
    "",
    `The decision's truth mode is \`${decision.truthMode}\`: \`current\` asserts present state and must rest on a`,
    "current-truth leg; `history` is about what was said or recorded; `none` claims no evidence at all.",
    "",
    "## 6. What the answer says it read, found empty, and could not see",
    "",
    "```json",
    JSON.stringify(answer.grounding, null, 2),
    "```",
    "",
    "## 7. Its citations",
    "",
    citations,
    "",
    "## 8. Applicable owner directives",
    "",
    directives,
    "",
    ...packetVoiceSection({ voicePrinciples }),
  ];
}

/**
 * Section 9: the MINED voice principles, named, and the instruction that makes voice a classified claim.
 *
 * What it names and what it does NOT name is the fix, not a detail. The section once read as though it put
 * "the voice rules" in front of a reviewer, while the door enforced the operator's exact vocabulary list out
 * of `profile.json` — a different, larger set nothing in this packet ever mentioned. A verdict then recorded
 * `rulesChecked: 4, violations: []` over prose the door refused on the fifth word rule, and there was no move
 * out: the verdict binds to these exact bytes, fixing the prose voids it, and posting needs a live one.
 * MEASURED on `C0SYN000001/1790048248.995219`: seven rounds over one adjective.
 * `./answerPreflight.ts` now runs that exact list before this packet is ever composed, so the two halves are
 * split by what each is good at: code matches strings, a reviewer judges register.
 */
function packetVoiceSection({ voicePrinciples }: { voicePrinciples: readonly string[] }): readonly string[] {
  const voice =
    voicePrinciples.length === 0
      ? "- none loaded — only the standing public voice rules apply."
      : voicePrinciples.map((principle, index) => `${String(index + 1)}. ${principle}`).join("\n");
  return [
    "## 9. The MINED voice principles the answer must obey — named, so each is a claim you classify",
    "",
    voice,
    "",
    "These are the principles mined from how the owner writes — judgement, register, shape. They are NOT the",
    "operator's exact vocabulary rules: those are a deterministic list matched by code, run over these exact",
    "bytes before this round was opened and again at the door, so a word rule is never yours to catch and a",
    "clean verdict here can no longer be voided by one. Judge the principles; the vocabulary is settled.",
    "",
    "Treat voice as one more MATERIAL claim in your verdict: `the answer obeys every voice rule above`, `impact`",
    "`high`. Mark it `supported` only after checking EACH rule against EVERY string that renders — the lead,",
    "the index, the body, AND the grounding's evidence labels (`read`, `consultedEmpty`) and `couldNotSee` text,",
    "which render in the Details fold and are authored prose like everything else (measured: five of eight",
    "violations in one posted answer were in the evidence trail, none in the lead) — and against the bot's",
    "earlier messages in the same thread, since two consecutive bot messages in different registers read as",
    "two authors. A generic politeness pass is not this check.",
    "",
    "**A correct answer is NEVER `broken` for what it is ABOUT.** A standing rule: an answer that",
    "ranks, compares or names colleagues — who has been slowest to close out their assigned tickets, for",
    "example — is the bot working as intended, and tact is the ASKER's onus rather than the",
    "answer's. No voice rule above is ever read to mean otherwise, and `subject is unkind`, `this ranks",
    "people` or `this could put someone down` is not a violation, not an unresolved claim, and not grounds",
    "for any verdict but the one the evidence earns. Judge whether the ranking is TRUE and cited; never",
    "whether it should have been asked for.",
    "",
    "**Who may SEE a fact is a different question, and it CAN be `broken`**: hinting at",
    'a confidence (a personal matter someone shared, a "keep it to yourself", why they are away), showing a reader access-controlled',
    "data they could not already reach without the owner's yes on THIS reply, or a partial answer the owner's decision would",
    "materially change, is a `high`-impact defect; unchecked access is not permission. The owner's own privately made",
    "decision (they will invite pilot members personally) is fine to share, and what an answer is ABOUT never counts.",
    "",
    "Then RECORD what you did, in the verdict's `voice` field: `rulesChecked` is how many MINED PRINCIPLES are",
    `listed above (${String(voicePrinciples.length)}) and nothing else — it never counts the exact vocabulary`,
    "rules, which no reviewer checks. `pathsChecked` names the rendered strings you actually read,",
    "and `violations` carries one `{rule, path}` per rule the answer breaks — the rule copied from this list",
    "and the field that breaks it, never the offending words, which the door ledger would then hold. The",
    "field is what makes the claim checkable: a reviewer that read every rule and one that wrote the claim",
    "without opening a string produce identical verdicts without it, and the door refuses a verdict that says",
    "nothing here rather than reading silence as a pass.",
    "",
  ];
}
