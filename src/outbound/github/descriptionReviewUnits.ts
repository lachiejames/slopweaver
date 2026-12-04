/**
 * The units a description review must account for, one by one: the title, every non-blank body line, every outgoing
 * inline comment and every image. `description/units.txt` lists them, and a reviewer's evidence is a ledger with one
 * line per unit (`../../codex/reviewEvidenceLedger.ts`), so an answer that stopped at its first finding is visibly
 * short rather than silently partial.
 *
 * Why it exists: a BROKEN answer naming one violation per pass read exactly like one naming every violation, so a
 * pull request drew a fresh single finding on each of many passes over unchanged body bytes. A list of units the
 * answer must cover makes "I read the whole description" a checkable claim rather than an instruction.
 *
 * `description/comments.json`, `description/images.json` and `description/units.txt` are built here from the SAME
 * ordered arrays, so `comment:<k>` and `image:<k>` always name the k-th entry of the file a reviewer opens.
 * Everything here is decided from values.
 */
import { err, ok, type Result } from "#lib/result.js";
import { stableStringify } from "#lib/stableStringify.js";

import { canonicalDescriptionComments } from "./descriptionReviewCommentText.js";
import type { DescriptionImage, DescriptionReviewComment } from "./descriptionReviewTypes.js";

/** One unit a reviewer's ledger accounts for: a stable id and the exact text it names. */
export interface DescriptionReviewUnit {
  /**
   * `title:1`, `body:<line>`, `comment:<k>` or `image:<k>`, every number 1-based; on a schema-10 or schema-11 packet also
   * `<unit id>#<n>`, one sentence of that unit.
   */
  readonly id: string;
  readonly text: string;
}

/** An image as `description/images.json` carries it: its entry and the packet file its bytes sit in. */
export type PacketImageEntry = DescriptionImage & { readonly file: string };

/** The ordered arrays the three description files are written from. */
export interface DescriptionUnitSources {
  readonly comments: readonly DescriptionReviewComment[];
  readonly images: readonly PacketImageEntry[];
}

/**
 * The outgoing comments in canonical order and the images in the order given, which is the order
 * `description/comments.json` and `description/images.json` write them.
 *
 * @returns the arrays every description file is derived from
 */
export function descriptionUnitSources({
  comments,
  images,
}: {
  comments: readonly DescriptionReviewComment[];
  images: readonly PacketImageEntry[];
}): DescriptionUnitSources {
  return { comments: canonicalDescriptionComments({ comments }), images };
}

/**
 * Every unit, in order: the title, each non-blank body line by its real 1-based line number with its text untrimmed,
 * each outgoing comment as `{path,line,body}`, and each image as its packet file.
 *
 * @returns the units a ledger must name, each exactly once
 */
export function descriptionReviewUnits({
  title,
  body,
  sources,
}: {
  title: string;
  body: string;
  sources: DescriptionUnitSources;
}): readonly DescriptionReviewUnit[] {
  const bodyUnits = body
    .split("\n")
    .flatMap((text, index) => (text.trim() === "" ? [] : [{ id: `body:${String(index + 1)}`, text }]));
  return [
    { id: "title:1", text: title },
    ...bodyUnits,
    ...sources.comments.map((comment, index) => ({
      id: `comment:${String(index + 1)}`,
      text: stableStringify({ value: { body: comment.body, line: comment.line, path: comment.path } }),
    })),
    ...sources.images.map((image, index) => ({ id: `image:${String(index + 1)}`, text: image.file })),
  ];
}

/**
 * The exact bytes `description/units.txt` carries: one line per unit, `<id>`, a tab, then the text as a JSON string
 * literal, so a newline or tab inside a unit can never break the one-line shape.
 *
 * @returns the units file, one trailing newline
 */
export function descriptionReviewUnitsText({ units }: { units: readonly DescriptionReviewUnit[] }): string {
  return units.map((unit) => `${unit.id}\t${JSON.stringify(unit.text)}\n`).join("");
}

/**
 * A unit id: one of the four kinds, then a 1-based number, or a schema-10 sentence of a title, body or comment unit,
 * `#` and its 1-based index (`./descriptionReviewSentences.ts`). An older packet's file never carries the second.
 */
const UNIT_ID = /^(?:(?:title|body|comment|image):[1-9][0-9]*|(?:title|body|comment):[1-9][0-9]*#[1-9][0-9]*)$/u;

/** The JSON string after a units line's tab, else undefined when it carries none. */
function unitText({ json }: { json: string }): string | undefined {
  try {
    const text: unknown = JSON.parse(json);
    return typeof text === "string" ? text : undefined;
  } catch {
    return undefined;
  }
}

/** One line of the units file, parsed, else the problem naming why it is not one. */
function parseUnitLine({ line, number }: { line: string; number: number }): DescriptionReviewUnit | string {
  const tab = line.indexOf("\t");
  const id = line.slice(0, tab);
  if (tab < 0 || !UNIT_ID.test(id)) {
    return `units line ${String(number)} does not open on a unit id and a tab`;
  }
  const text = unitText({ json: line.slice(tab + 1) });
  if (text === undefined) {
    return `units line ${String(number)} carries no JSON string after its tab`;
  }
  return { id, text };
}

/**
 * The units file read back: every line parsed, ids distinct, and the file ending in exactly one newline.
 *
 * @returns the units in file order, or every line that is not one
 */
export function parseDescriptionReviewUnits({ text }: { text: string }): Result<readonly DescriptionReviewUnit[]> {
  const problems: string[] = [];
  if (text === "" || !text.endsWith("\n")) {
    problems.push("the units file is empty or does not end in a newline");
    return err(problems);
  }
  const lines = text.slice(0, -1).split("\n");
  const units: DescriptionReviewUnit[] = [];
  const seen = new Set<string>();
  lines.forEach((line, index) => {
    const parsed = parseUnitLine({ line, number: index + 1 });
    if (typeof parsed === "string") {
      problems.push(parsed);
      return;
    }
    if (seen.has(parsed.id)) {
      problems.push(`units line ${String(index + 1)} repeats ${parsed.id}`);
      return;
    }
    seen.add(parsed.id);
    units.push(parsed);
  });
  return problems.length === 0 ? ok(units) : err(problems);
}
