/**
 * Every authored cell of a C3 body, in reading order — the ONE walk over the form.
 *
 * The voice gate (`./aboveFold.ts`) and bare-reference linking (`./bareRefLinks.ts`) both need every cell a reader
 * sees, each addressed by the form path a caller fixes. Walking the body once here means a section added to the form
 * is seen by both, instead of escaping whichever walk forgot it.
 *
 * Above the fold is everything except the re-run fold. The plain sentences only a badge hover carries (the top risk's
 * worst case and check, what was seen or why not) are read as cells too, because a reader sees them on hover; they
 * are never REWRITTEN by {@link mapContentFields}, since a hover is plain text and cannot carry a link.
 *
 * A rule over a cell's own runs rather than its prose reads {@link contentCellsOf} instead: every content cell, no
 * hover, and it takes an edit as well as a body, so an edit's appends are addressed by their own paths.
 */
import type { CheckGroup, Content, PrBody, PrFormEdit, ProofSlot, RerunItem, UncheckedItem } from "./types.js";

/** A form path, as a schema issue spells it. */
export type ContentPath = readonly (string | number)[];

/** One authored cell: where it sits, its runs, and whether a reader sees it without expanding anything. */
export interface ContentField {
  readonly path: ContentPath;
  readonly content: Content;
  readonly fold: "above" | "below";
}

/** One content cell and where it sits: what a mapping is handed, and what {@link contentCellsOf} lists. */
export interface ContentCell {
  readonly path: ContentPath;
  readonly content: Content;
}

/** What a mapping is handed for each cell. */
type MapInput = ContentCell;

/** The rewrite applied to every cell. */
type CellMap = (input: MapInput) => Content;

/** A plain hover sentence read as a one-run cell. */
function hoverCell({ path, text }: { path: ContentPath; text: string }): ContentField {
  return { content: [{ kind: "text", text }], fold: "above", path };
}

/**
 * A proof slot's one authored cell. A quote's output and its source are not authored prose, so neither is a cell:
 * the output is somebody else's bytes, and the source is one link or code run the prose rules skip anyway.
 */
function slotField({ slot, field }: { slot: ProofSlot; field: string }): ContentField {
  if (slot.kind === "reason") {
    return { content: slot.reason, fold: "above", path: [field, "reason"] };
  }
  return { content: slot.proves, fold: "above", path: [field, "proves"] };
}

/** A re-run item's cells, below the fold; a command is not authored prose. */
function rerunFields({ item, index }: { item: RerunItem; index: number }): readonly ContentField[] {
  if (item.kind === "note") {
    return [{ content: item.content, fold: "below", path: ["rerun", index, "content"] }];
  }
  if (item.kind === "tests") {
    return item.items.map((content, at) => ({ content, fold: "below", path: ["rerun", index, "items", at] }));
  }
  return [];
}

/**
 * Every authored cell of a body, in the order a reader meets it.
 *
 * @returns each cell with its form path and fold side
 */
export function contentFieldsOf({ body }: { body: PrBody }): readonly ContentField[] {
  const seen = body.problemSeen;
  return [
    ...body.risk.items.flatMap((item, index) => [
      hoverCell({ path: ["risk", "items", index, "worst"], text: item.worst }),
      item.check.kind === "checked"
        ? hoverCell({ path: ["risk", "items", index, "check", "check"], text: item.check.check })
        : hoverCell({ path: ["risk", "items", index, "check", "why"], text: item.check.why }),
    ]),
    hoverCell({
      path: ["problemSeen", seen.kind === "seen" ? "what" : "why"],
      text: seen.kind === "seen" ? seen.what : seen.why,
    }),
    { content: body.explainer, fold: "above", path: ["explainer"] },
    slotField({ field: "problemProof", slot: body.problemProof }),
    slotField({ field: "solutionProof", slot: body.solutionProof }),
    ...body.checks.map((content, index): ContentField => ({ content, fold: "above", path: ["checks", index] })),
    ...groupCells({ groups: body.checkGroups }).map((cell): ContentField => ({ ...cell, fold: "above" })),
    ...body.notChecked.flatMap((item, index): ContentField[] => [
      { content: item.check, fold: "above", path: ["notChecked", index, "check"] },
      { content: item.why, fold: "above", path: ["notChecked", index, "why"] },
    ]),
    ...body.rerun.flatMap((item, index) => rerunFields({ index, item })),
  ];
}

/**
 * The sections that hold content cells, each optional: a whole body supplies every one, and an edit only those it
 * sets or appends to.
 */
type CellSections = Pick<
  PrFormEdit,
  | "explainer"
  | "problemProof"
  | "solutionProof"
  | "checks"
  | "checkGroups"
  | "notChecked"
  | "rerun"
  | "appendChecks"
  | "appendNotChecked"
>;

/** A not-checked list's cells, under the section name it was supplied as. */
function uncheckedCells({
  items,
  field,
}: {
  items: readonly UncheckedItem[] | undefined;
  field: string;
}): readonly ContentCell[] {
  if (items === undefined) {
    return [];
  }
  return items.flatMap((item, index) => [
    { content: item.check, path: [field, index, "check"] },
    { content: item.why, path: [field, index, "why"] },
  ]);
}

/** A list of cells' own cells, under the section name it was supplied as. */
function listCells({ items, field }: { items: readonly Content[] | undefined; field: string }): readonly ContentCell[] {
  if (items === undefined) {
    return [];
  }
  return items.map((content, index) => ({ content, path: [field, index] }));
}

/** Every check group's label and checks. */
function groupCells({ groups }: { groups: readonly CheckGroup[] | undefined }): readonly ContentCell[] {
  if (groups === undefined) {
    return [];
  }
  return groups.flatMap((group, index) => [
    { content: group.label, path: ["checkGroups", index, "label"] },
    ...group.items.map((content, at) => ({ content, path: ["checkGroups", index, "items", at] })),
  ]);
}

/**
 * Every content cell a body or an edit supplies, check groups and appends included, with no badge hover: the cells a
 * rule over a cell's own runs reads, at the path an edit or a form names them by.
 *
 * @param sections a whole body, or an edit, whose absent sections contribute nothing
 * @returns each cell with its form path
 */
export function contentCellsOf({ sections }: { sections: CellSections }): readonly ContentCell[] {
  const slots = (["problemProof", "solutionProof"] as const).flatMap((field): ContentCell[] => {
    const slot = sections[field];
    return slot === undefined ? [] : [slotField({ field, slot })];
  });
  const explainer: readonly ContentCell[] =
    sections.explainer === undefined ? [] : [{ content: sections.explainer, path: ["explainer"] }];
  const rerun =
    sections.rerun === undefined ? [] : sections.rerun.flatMap((item, index) => rerunFields({ index, item }));
  return [
    ...explainer,
    ...slots,
    ...listCells({ field: "checks", items: sections.checks }),
    ...groupCells({ groups: sections.checkGroups }),
    ...uncheckedCells({ field: "notChecked", items: sections.notChecked }),
    ...rerun,
    ...listCells({ field: "appendChecks", items: sections.appendChecks }),
    ...uncheckedCells({ field: "appendNotChecked", items: sections.appendNotChecked }),
  ].map(({ content, path }) => ({ content, path }));
}

/** A slot with its one cell mapped. */
function mapSlot({ slot, field, map }: { slot: ProofSlot; field: string; map: CellMap }): ProofSlot {
  if (slot.kind === "reason") {
    return { ...slot, reason: map({ content: slot.reason, path: [field, "reason"] }) };
  }
  return { ...slot, proves: map({ content: slot.proves, path: [field, "proves"] }) };
}

/** A re-run item with its cells mapped. */
function mapRerun({ item, index, map }: { item: RerunItem; index: number; map: CellMap }): RerunItem {
  if (item.kind === "note") {
    return { ...item, content: map({ content: item.content, path: ["rerun", index, "content"] }) };
  }
  if (item.kind === "tests") {
    return { ...item, items: item.items.map((content, at) => map({ content, path: ["rerun", index, "items", at] })) };
  }
  return item;
}

/**
 * Every content cell of a body rewritten by `map`, everything else kept. Hover sentences are plain text and are left
 * alone.
 *
 * @param body the body or form
 * @param map the rewrite, handed each cell and its path
 * @returns the body with every cell rewritten
 */
export function mapContentFields<B extends PrBody>({ body, map }: { body: B; map: CellMap }): B {
  const groups =
    body.checkGroups === undefined
      ? {}
      : {
          checkGroups: body.checkGroups.map((group, index) => ({
            items: group.items.map((content, at) => map({ content, path: ["checkGroups", index, "items", at] })),
            label: map({ content: group.label, path: ["checkGroups", index, "label"] }),
          })),
        };
  return {
    ...body,
    ...groups,
    checks: body.checks.map((content, index) => map({ content, path: ["checks", index] })),
    explainer: map({ content: body.explainer, path: ["explainer"] }),
    notChecked: body.notChecked.map((item, index) => ({
      check: map({ content: item.check, path: ["notChecked", index, "check"] }),
      why: map({ content: item.why, path: ["notChecked", index, "why"] }),
    })),
    problemProof: mapSlot({ field: "problemProof", map, slot: body.problemProof }),
    rerun: body.rerun.map((item, index) => mapRerun({ index, item, map })),
    solutionProof: mapSlot({ field: "solutionProof", map, slot: body.solutionProof }),
  };
}
