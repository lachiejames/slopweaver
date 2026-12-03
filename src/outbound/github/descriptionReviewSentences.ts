/**
 * The sentences a schema-10 description review audits one by one: every authored sentence of the title, of each body
 * line (a badge's hover included) and of each outgoing comment, listed in `description/units.txt` as `<unit id>#<n>`
 * directly under the unit it sits in, so the ledger answers the per-sentence rulings of each sentence by name
 * (`../../codex/reviewEvidenceLedger.ts`, `sentence-audit-v4`).
 *
 * Why it exists: every pass over one description came back BROKEN, and three walkthrough comments the first
 * three passes marked `ok` failed "One fact per sentence" in the fourth with their bytes unchanged. One `5:ok` per unit
 * answered every check-5 ruling of every sentence in that unit at once, so a sentence never asked about read exactly
 * like one asked and passed. Listing each sentence makes skipping one an INCOMPLETE ledger rather than a free `ok`.
 *
 * The split is the packet's, never the reviewer's, so the reviewer judges sentences rather than counting them. It is a
 * reading aid, not a parser: a fragment it produces (a group label, a fold's `Re-run` label, a Not-checked item's
 * subject) is still audited, and its line counts `facts:0` when it claims nothing. A code fence and a Markdown heading carry no authored sentence, and a derived hover's fixed
 * opening (`The problem wasn't captured:`, or `Seen <day>:`) is form text, so its sentence is the author's words
 * alone. Pure.
 */
import { splitSentences } from "../../briefing/sentences.js";
import type { DescriptionReviewUnit, DescriptionUnitSources } from "./descriptionReviewUnits.js";
import { descriptionReviewUnits } from "./descriptionReviewUnits.js";
import { REASON_HOVER_PREFIXES, SEEN_HOVER_OPENING } from "./tooltips.js";

/** The separator between a unit id and its sentence's 1-based index. */
const SENTENCE_ID_SEPARATOR = "#";

/** A sentence unit's id: a title, body or comment unit, `#`, then a 1-based index. */
const SENTENCE_UNIT_ID = /^((?:title|body|comment):[1-9][0-9]*)#[1-9][0-9]*$/u;

/** A `title="…"` attribute: a badge's hover, which a reader sees as prose. */
const TITLE_ATTRIBUTE = /\stitle="([^"]*)"/gu;

/** A tag that ends one block of prose and starts the next, so two list items never weld into one sentence. */
const BLOCK_TAG = /<\/?(?:p|li|ul|ol|br|summary|details|tr|td|th|table|thead|tbody|blockquote|h[1-6])\b[^>]*>/giu;

/** Any other tag, which an inline run sits inside. */
const INLINE_TAG = /<[^>]+>/gu;

/** The entities a rendered body writes, decoded so a sentence reads as the reader sees it. */
const ENTITIES: ReadonlyMap<string, string> = new Map([
  ["&amp;", "&"],
  ["&lt;", "<"],
  ["&gt;", ">"],
  ["&quot;", '"'],
  ["&#39;", "'"],
  ["&#x27;", "'"],
]);

/** Any entity in {@link ENTITIES}. */
const ENTITY = /&(?:amp|lt|gt|quot|#39|#x27);/gu;

/** A Markdown bullet's marker at a line's start, which is not part of its sentence. */
const BULLET = /^\s*[-*+]\s+/u;

/** Whether a fragment carries a letter, so a run of punctuation or a bare number is never audited as a sentence. */
const LETTER = /\p{L}/u;

/** A line opening a fenced code block: a run of three or more backticks or tildes. */
const FENCE_OPEN = /^\s*(`{3,}|~{3,})/u;

/** A line that may close a fenced code block: a delimiter run and nothing after it. */
const FENCE_CLOSE = /^\s*(`{3,}|~{3,})\s*$/u;

/** A Markdown heading line. */
const HEADING = /^\s*#{1,6}\s/u;

/**
 * Each line of a Markdown text, or undefined where it carries no authored sentence: a fence line, a line inside a
 * fence, or a heading. A fence closes only on a run of its opener's character at least as long as the opener, as
 * Markdown renders it, so a shorter run inside a longer fence stays code.
 */
function authoredLines({ text }: { text: string }): readonly (string | undefined)[] {
  let open: string | undefined;
  return text.split("\n").map((line) => {
    if (open !== undefined) {
      const run = FENCE_CLOSE.exec(line)?.[1];
      if (run !== undefined && run[0] === open[0] && run.length >= open.length) {
        open = undefined;
      }
      return undefined;
    }
    open = FENCE_OPEN.exec(line)?.[1];
    if (open !== undefined || HEADING.test(line)) {
      return undefined;
    }
    return line;
  });
}

/** Text with the entities a rendered body writes decoded. */
function decodeEntities({ text }: { text: string }): string {
  return text.replace(ENTITY, (entity) => ENTITIES.get(entity)!);
}

/**
 * Text with every inline tag removed, the strip repeated until the text stops changing, so a tag nested inside
 * another (`<<b>i>`) leaves none behind for a later step to read as one.
 */
function withoutInlineTags({ text }: { text: string }): string {
  let previous: string;
  let current = text;
  do {
    previous = current;
    current = current.replace(INLINE_TAG, "");
  } while (current !== previous);
  return current;
}

/** The sentences of plain prose, each trimmed, with fragments carrying no letter dropped. */
function sentencesOfProse({ text }: { text: string }): readonly string[] {
  return splitSentences({ text: text.replace(/\s+/gu, " ").trim() }).filter((sentence) => LETTER.test(sentence));
}

/**
 * A hover sentence with a renderer-written opening left out: a reason opening (`./tooltips.ts`'s
 * `REASON_HOVER_PREFIXES`) or the seen hover's word and typed day (`SEEN_HOVER_OPENING`). The renderer joins those and
 * the author's words into one sentence, so counting both as one sentence's facts charges the author for words no
 * wording of theirs can change. What follows the opening is audited in full.
 */
function authoredHoverSentence({ sentence }: { sentence: string }): string {
  const prefix = REASON_HOVER_PREFIXES.find((opening) => sentence.startsWith(opening));
  if (prefix !== undefined) {
    return sentence.slice(prefix.length).trim();
  }
  return sentence.replace(SEEN_HOVER_OPENING, "").trim();
}

/**
 * The authored sentences of one rendered body line: each badge hover, then each block of its text with every tag
 * removed and the entities decoded, in that order. A hover sentence opening on a derived reason prefix is listed as
 * the authored reason alone.
 *
 * @param line one body line as the write sends it
 * @returns the sentences a reader sees on that line
 */
export function bodyLineSentences({ line }: { line: string }): readonly string[] {
  const hovers = [...line.matchAll(TITLE_ATTRIBUTE)].flatMap((match) =>
    sentencesOfProse({ text: decodeEntities({ text: match[1]! }) })
      .map((sentence) => authoredHoverSentence({ sentence }))
      .filter((sentence) => LETTER.test(sentence)),
  );
  const blocks = line
    .replace(TITLE_ATTRIBUTE, "")
    .split(BLOCK_TAG)
    // An inline tag sits inside a word run (`<b>today</b>.`), so it leaves nothing behind; a block tag split above.
    .map((block) => decodeEntities({ text: withoutInlineTags({ text: block }).replace(BULLET, "") }));
  return [...hovers, ...blocks.flatMap((text) => sentencesOfProse({ text }))];
}

/**
 * The authored sentences of every body line, by line number: none for a line inside or opening a code fence, and
 * none for a Markdown heading, since neither is prose a reader judges as a sentence.
 *
 * @param body the rendered body
 * @returns each non-blank line's 1-based number and its sentences
 */
function bodySentencesByLine({ body }: { body: string }): ReadonlyMap<number, readonly string[]> {
  const byLine = new Map<number, readonly string[]>();
  authoredLines({ text: body }).forEach((line, index) => {
    if (line !== undefined) {
      byLine.set(index + 1, bodyLineSentences({ line }));
    }
  });
  return byLine;
}

/**
 * The authored sentences of one outgoing comment: its prose with every fenced block and Markdown heading dropped, as
 * a body's are, so a code sample in a walkthrough is never audited as a sentence.
 */
function commentSentences({ comment }: { comment: string }): readonly string[] {
  const prose = authoredLines({ text: comment }).filter((line) => line !== undefined);
  return sentencesOfProse({ text: prose.join("\n") });
}

/**
 * Whether a unit id names one sentence of another unit.
 *
 * @param id a unit id from `description/units.txt`
 * @returns true for `<unit id>#<n>`
 */
export function isSentenceUnitId({ id }: { id: string }): boolean {
  return SENTENCE_UNIT_ID.test(id);
}

/**
 * The unit a sentence id sits in, or undefined when the id names no sentence.
 *
 * @param id a unit id from `description/units.txt`
 * @returns the containing unit's id, `body:25` for `body:25#2`
 */
export function sentenceParentId({ id }: { id: string }): string | undefined {
  return SENTENCE_UNIT_ID.exec(id)?.[1];
}

/** Each sentence as a unit under its parent's id. */
function sentenceUnits({
  parent,
  sentences,
}: {
  parent: string;
  sentences: readonly string[];
}): readonly DescriptionReviewUnit[] {
  return sentences.map((text, index) => ({ id: `${parent}${SENTENCE_ID_SEPARATOR}${String(index + 1)}`, text }));
}

/**
 * Every unit {@link descriptionReviewUnits} lists, each followed directly by its own sentences as `<unit id>#<n>`:
 * the title's, each body line's and each outgoing comment's body. An image carries none.
 *
 * @returns the units a schema-10 ledger must name, each exactly once
 */
export function sentenceAuditUnits({
  title,
  body,
  sources,
}: {
  title: string;
  body: string;
  sources: DescriptionUnitSources;
}): readonly DescriptionReviewUnit[] {
  const bodyLines = bodySentencesByLine({ body });
  const comments = new Map(sources.comments.map((comment, index) => [`comment:${String(index + 1)}`, comment.body]));
  return descriptionReviewUnits({ body, sources, title }).flatMap((unit): DescriptionReviewUnit[] => {
    // Every unit id is `<kind>:<n>`, so both halves are present.
    const parts = unit.id.split(":");
    const kind = parts[0]!;
    const number = parts[1]!;
    if (kind === "title") {
      return [unit, ...sentenceUnits({ parent: unit.id, sentences: sentencesOfProse({ text: title }) })];
    }
    if (kind === "body") {
      // A fenced or heading line is a unit with no sentence entry: it carries no authored sentence by design.
      const sentences = bodyLines.get(Number(number));
      if (sentences === undefined) {
        return [unit];
      }
      return [unit, ...sentenceUnits({ parent: unit.id, sentences })];
    }
    const comment = comments.get(unit.id);
    if (comment === undefined) {
      return [unit];
    }
    return [unit, ...sentenceUnits({ parent: unit.id, sentences: commentSentences({ comment }) })];
  });
}
