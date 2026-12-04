/**
 * The PURE renderer: a C3 form in, the exact bytes of a pull-request body out.
 *
 * The order is the order a reader meets it: the derived badges (`./badgeRow.ts`), the explainer, **Proof of the
 * problem** and **Proof of the solution** (each a screenshot under the line it proves, quoted output under the line it
 * proves and its source, or a one-line reason, its heading then reading `: not shown`), **Checks** as dot points with
 * any labelled group nested after the base ones, **Not checked, and why**, then the re-run fold. Blocks are separated
 * by ONE blank line and every content block is one line of HTML (a list is one line per item), because GitHub parses
 * no Markdown inside an HTML block and a stray blank line would end one early. The re-run fold and a quote's fold are
 * the two exceptions on purpose: each holds a fenced block inside a `<details>`, with blank lines around it so it
 * renders.
 *
 * ## Two layouts, one renderer
 *
 * Every write renders {@link CURRENT_LAYOUT}. Layout 1 is what every body published before it carries: `###`
 * headings, no `: not shown`, and each check its own paragraph under the solution. It stays renderable here so
 * `./parse.ts` can prove a read of an older body byte for byte, line endings read as LF, which keeps every open pull
 * request's description readable and its CI check green without rewriting it. Layout 1 has no check groups and no
 * quotes, so a body carrying either is refused there rather than rendered without them. Layout 3 is layout 2 with
 * one claim per sentence in a proof hover that names a shown side (`./tooltips.ts`).
 *
 * Nothing here depends on the day of the write, a reviewer, a grade or an anchor: the bytes are a function of the
 * form and the layout alone, which is what lets `./parse.ts` invert them exactly. The one input beside the form is the
 * media a human pasted into the live description on github.com, which an `--edit` re-places after the block it
 * followed (`./pastedMedia.ts`) and which never enters the form.
 */
import { err, type Result } from "#lib/result.js";
import { BADGE_TARGETS, badgeRowOf } from "./badgeRow.js";
import { type PrBodyError, PrBodyErrors } from "./errors.js";
import { imageTag, renderContent } from "./htmlText.js";
import { joinWithPasted, type KeyedBlock, type PastedMediaBlock } from "./pastedMedia.js";
import type { BodyLayout, CheckGroup, PrBody, PrForm, ProofSlot, RerunItem, UncheckedItem } from "./types.js";

export { renderContent } from "./htmlText.js";

/** The layout every write renders. */
export const CURRENT_LAYOUT: BodyLayout = 3;

/**
 * A heading's own anchor, written at its start: a pull-request heading gets no id from GitHub.
 *
 * @param name the anchor a badge links to
 * @returns the empty named anchor
 */
function namedAnchor({ name }: { name: string }): string {
  return `<a name="${name}"></a>`;
}

/** What a proof heading adds when its slot holds a reason, so a reader sees there is nothing to look at. */
export const NOT_SHOWN = ": not shown";

/** The literals layout 1 emits between content, read back verbatim by `./parse.ts`. */
const LAYOUT_1 = {
  checksHeading: undefined,
  notCheckedHeading: `### ${namedAnchor({ name: BADGE_TARGETS.notChecked })}Not checked, and why`,
  problemHeading: `### ${namedAnchor({ name: BADGE_TARGETS.problem })}Proof of the problem`,
  solutionHeading: `### ${namedAnchor({ name: BADGE_TARGETS.solution })}Proof of the solution`,
} as const;

/** The literals layout 2 emits between content. GitHub draws a rule under a `##` heading, so none is added. */
const LAYOUT_2 = {
  checksHeading: `## ${namedAnchor({ name: BADGE_TARGETS.checks })}Checks`,
  notCheckedHeading: `## ${namedAnchor({ name: BADGE_TARGETS.notChecked })}Not checked, and why`,
  problemHeading: `## ${namedAnchor({ name: BADGE_TARGETS.problem })}Proof of the problem`,
  solutionHeading: `## ${namedAnchor({ name: BADGE_TARGETS.solution })}Proof of the solution`,
} as const;

/** The headings one layout writes; the checks heading is absent in layout 1, which writes none. */
export interface LayoutHeadings {
  readonly checksHeading: string | undefined;
  readonly notCheckedHeading: string;
  readonly problemHeading: string;
  readonly solutionHeading: string;
}

/**
 * The headings a layout writes.
 *
 * @returns that layout's literals
 */
export function headingsOf({ layout }: { layout: BodyLayout }): LayoutHeadings {
  return layout === 1 ? LAYOUT_1 : LAYOUT_2;
}

/** Every literal the CURRENT renderer emits between content, read back verbatim by `./parse.ts`. */
export const LAYOUT = {
  ...LAYOUT_2,
  rerunClose: "</details>",
  rerunOpen: "<details>\n<summary>Re-run</summary>",
} as const;

/** Every heading any layout writes, for shape detection (`./bodyMarkers.ts`). */
export const ALL_LAYOUT_HEADINGS: readonly string[] = [
  LAYOUT_1.problemHeading,
  LAYOUT_1.solutionHeading,
  LAYOUT_1.notCheckedHeading,
  LAYOUT_2.problemHeading,
  LAYOUT_2.solutionHeading,
  LAYOUT_2.checksHeading,
  LAYOUT_2.notCheckedHeading,
];

/**
 * A proof slot's heading in a layout: layout 2 says `: not shown` when the slot holds a reason.
 *
 * @param heading the slot's bare heading
 * @param slot what the section holds, a screenshot, a quote or a reason, which decides the mark
 * @returns the heading line
 */
function proofHeadingOf({ heading, slot, layout }: { heading: string; slot: ProofSlot; layout: BodyLayout }): string {
  return layout !== 1 && slot.kind === "reason" ? `${heading}${NOT_SHOWN}` : heading;
}

/** What opens a quote's source line, read back verbatim by `./parse.ts`. */
export const QUOTE_SOURCE_PREFIX = "Source: ";

/** The fold a quote's output sits in, read back verbatim by `./parse.ts`. */
export const QUOTE_FOLD = { close: "</details>", open: "<details>\n<summary>Quoted output</summary>" } as const;

/**
 * One proof slot's block: the line a screenshot proves above the picture; the line a quote proves above its source,
 * the output folded under them; or the one-line reason there is none.
 *
 * A quote's output is a fenced block, so it sits in a `<details>` with blank lines around it, the way the re-run
 * fold's commands do: what it proves and where to read it again stay above the fold, the lines themselves below.
 *
 * @returns its block, one line for a reason, two for a screenshot, and four blank-line-separated parts for a quote
 */
function renderProofSlot({ slot }: { slot: ProofSlot }): string {
  switch (slot.kind) {
    case "reason":
      return `<p>${renderContent({ content: slot.reason })}</p>`;
    case "screenshot":
      return `<p>${renderContent({ content: slot.proves })}</p>\n<p>${imageTag(slot.image)}</p>`;
    case "quote": {
      const fence = fenceFor({ text: slot.text });
      return [
        `<p>${renderContent({ content: slot.proves })}</p>\n<p>${QUOTE_SOURCE_PREFIX}${renderContent({ content: [slot.source] })}</p>`,
        QUOTE_FOLD.open,
        `${fence}${slot.lang}\n${slot.text}\n${fence}`,
        QUOTE_FOLD.close,
      ].join("\n\n");
    }
  }
}

/**
 * One "Not checked, and why" item's interior: the check, a full stop, then why.
 *
 * @returns the `<li>` interior
 */
function renderUnchecked({ item }: { item: UncheckedItem }): string {
  return `${renderContent({ content: item.check })}. ${renderContent({ content: item.why })}`;
}

/**
 * One labelled group as one list row: its label, then its checks nested on the same line, which keeps every row one
 * line of HTML.
 *
 * @returns the `<li>` row
 */
function renderGroup({ group }: { group: CheckGroup }): string {
  const items = group.items.map((content) => `<li>${renderContent({ content })}</li>`).join("");
  return `<li>${renderContent({ content: group.label })}<ul>${items}</ul></li>`;
}

/**
 * The fence a command is wrapped in: the shortest run of backticks, three at least, longer than any inside it, so
 * the command cannot close its own block early.
 *
 * @param text the command text
 * @returns the fence
 */
export function fenceFor({ text }: { text: string }): string {
  const longest = [...text.matchAll(/`+/g)].reduce((max, run) => Math.max(max, run[0].length), 0);
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * One re-run item's block.
 *
 * @returns its markup
 */
function renderRerunItem({ item }: { item: RerunItem }): string {
  if (item.kind === "note") {
    return `<p>${renderContent({ content: item.content })}</p>`;
  }
  if (item.kind === "tests") {
    return ["<ul>", ...item.items.map((content) => `<li>${renderContent({ content })}</li>`), "</ul>"].join("\n");
  }
  const fence = fenceFor({ text: item.text });
  return `${fence}${item.lang}\n${item.text}\n${fence}`;
}

/**
 * Every block key a C3 body renders, in render order — what a pasted block is anchored to (`./pastedMedia.ts`). A
 * layout-1 body renders one `checks` block per check, told apart by occurrence; every other key renders at most once.
 */
const C3_BLOCK_KEYS = [
  "badges",
  "explainer",
  "problem-heading",
  "problem-proof",
  "solution-heading",
  "solution-proof",
  "checks-heading",
  "checks",
  "not-checked-heading",
  "not-checked",
  "rerun",
] as const;

/** One C3 block's key. */
export type C3BlockKey = (typeof C3_BLOCK_KEYS)[number];

/** One block a human pasted into a C3 description, keyed to the rendered block it followed. */
export type C3PastedMediaBlock = PastedMediaBlock<C3BlockKey>;

/** The checks' blocks in a layout: layout 1's paragraphs, or layout 2's heading over one list. */
function checkBlocks({ body, layout }: { body: PrBody; layout: BodyLayout }): readonly KeyedBlock<C3BlockKey>[] {
  const heading = headingsOf({ layout }).checksHeading;
  if (heading === undefined) {
    return body.checks.map((content) => ({ key: "checks", text: `<p>${renderContent({ content })}</p>` }));
  }
  const rows = body.checks.map((content) => `<li>${renderContent({ content })}</li>`);
  if (body.checkGroups !== undefined) {
    rows.push(...body.checkGroups.map((group) => renderGroup({ group })));
  }
  if (rows.length === 0) {
    return [];
  }
  return [
    { key: "checks-heading", text: heading },
    { key: "checks", text: ["<ul>", ...rows, "</ul>"].join("\n") },
  ];
}

/**
 * A body's blocks in one layout and render order, the badge row first, each with the key a pasted block is anchored
 * by. `./parse.ts` reads the keys to place what it lifted; {@link renderBodyIn} joins the text.
 *
 * @param layout the layout to render in
 * @returns the keyed blocks, or a refusal when a badge cannot be derived, or a check group or quote asked of layout 1
 */
export function renderKeyedBlocksIn({
  body,
  layout,
}: {
  body: PrBody;
  layout: BodyLayout;
}): Result<readonly KeyedBlock<C3BlockKey>[], PrBodyError> {
  const quoted = body.problemProof.kind === "quote" || body.solutionProof.kind === "quote";
  if (layout === 1 && ((body.checkGroups !== undefined && body.checkGroups.length > 0) || quoted)) {
    return err(PrBodyErrors.nonCanonical());
  }
  const headings = headingsOf({ layout });
  return badgeRowOf({ body, layout }).map((row) => {
    const blocks: KeyedBlock<C3BlockKey>[] = [
      { key: "badges", text: row },
      { key: "explainer", text: `<p>${renderContent({ content: body.explainer })}</p>` },
      {
        key: "problem-heading",
        text: proofHeadingOf({ heading: headings.problemHeading, layout, slot: body.problemProof }),
      },
      { key: "problem-proof", text: renderProofSlot({ slot: body.problemProof }) },
      {
        key: "solution-heading",
        text: proofHeadingOf({ heading: headings.solutionHeading, layout, slot: body.solutionProof }),
      },
      { key: "solution-proof", text: renderProofSlot({ slot: body.solutionProof }) },
      ...checkBlocks({ body, layout }),
    ];
    if (body.notChecked.length > 0) {
      const items = body.notChecked.map((item) => `<li>${renderUnchecked({ item })}</li>`);
      blocks.push(
        { key: "not-checked-heading", text: headings.notCheckedHeading },
        { key: "not-checked", text: ["<ul>", ...items, "</ul>"].join("\n") },
      );
    }
    if (body.rerun.length > 0) {
      const inner = body.rerun.map((item) => renderRerunItem({ item })).join("\n\n");
      blocks.push({ key: "rerun", text: `${LAYOUT.rerunOpen}\n\n${inner}\n\n${LAYOUT.rerunClose}` });
    }
    return blocks;
  });
}

/**
 * A body's exact bytes in one layout: its blocks joined by one blank line, any pasted block put back after the block
 * it followed, ending on a newline. `./parse.ts` calls this with the layout it read; every write goes through
 * {@link renderBody}.
 *
 * @param layout the layout to render in
 * @param pasted media a human pasted between the body's blocks on github.com, re-placed after its key; empty for a
 *   body nobody pasted into
 * @returns the bytes, or a refusal when a badge cannot be derived, or a check group or quote asked of layout 1
 */
export function renderBodyIn({
  body,
  layout,
  pasted = [],
}: {
  body: PrBody;
  layout: BodyLayout;
  pasted?: readonly C3PastedMediaBlock[] | undefined;
}): Result<string, PrBodyError> {
  return renderKeyedBlocksIn({ body, layout }).map(
    (blocks) => `${joinWithPasted({ blocks, keyOrder: C3_BLOCK_KEYS, pasted })}\n`,
  );
}

/**
 * A body's exact bytes in the current layout.
 *
 * @param pasted media a human pasted into the live description, which an edit keeps where it was
 * @returns the bytes, or a refusal when a badge cannot be derived (unranked risk, a malformed day, a long hover)
 */
export function renderBody({
  body,
  pasted = [],
}: {
  body: PrBody;
  pasted?: readonly C3PastedMediaBlock[] | undefined;
}): Result<string, PrBodyError> {
  return renderBodyIn({ body, layout: CURRENT_LAYOUT, pasted });
}

/**
 * A whole form's body bytes. Every write renders through here.
 *
 * @param form the validated form
 * @param pasted media a human pasted into the live description, which an `--edit` keeps where it was; a create and a
 *   whole-form replace carry none
 * @returns the exact body to send, or a refusal when a badge cannot be derived
 */
export function renderPrBody({
  form,
  pasted = [],
}: {
  form: PrForm;
  pasted?: readonly C3PastedMediaBlock[] | undefined;
}): Result<string, PrBodyError> {
  return renderBody({ body: form, pasted });
}
