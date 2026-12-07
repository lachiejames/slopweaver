/*
 * The list the console draws and the list the CLI loads are one grammar.
 *
 * `site/lib/privateTermFile.ts` restates what it needs of `src/hygiene/privateTerms.ts`'s `parsePrivateTerms` because
 * a file under `site/` may not import one under `src/`; this file, in the lane that reaches both roots, drives one
 * table of synthetic files through both. A file one accepts and the other refuses, or a row named differently, fails
 * here, and so does a finding wording one side prints that the other does not refuse a pattern for.
 *
 * It lives in the `src` lane, not the site's, because the site build type-checks its own tests and cannot resolve
 * what `privateTerms.ts` imports.
 */
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import {
  PRIVATE_TERM_CLASSES,
  parsePrivateTerms,
  privateTermFindingSentence,
  WITHHELD_REFUSAL_LINE,
} from "../../../hygiene/privateTerms.js";

/** The site parser, as far as this test reads it; bound before any case runs. */
let privateTermsListOf: (args: {
  text: string;
}) => readonly { termId: string; className: string; meaning: string | null; allowedWhere: string | null }[] | undefined;
/** The site's restatement of every finding wording; bound before any case runs. */
let siteWordings: readonly string[];

beforeAll(async () => {
  // `src` cannot import `site/` statically, so the sibling module is loaded at run time.
  const path = fileURLToPath(new URL("../../../../site/lib/privateTermFile.ts", import.meta.url));
  const site = (await import(path)) as {
    privateTermsListOf: typeof privateTermsListOf;
    PRIVATE_TERM_PRINTED_WORDINGS: readonly string[];
  };
  privateTermsListOf = site.privateTermsListOf;
  siteWordings = site.PRIVATE_TERM_PRINTED_WORDINGS;
});

const HEADER_V2 = "id\tclass\tflags\tpattern\tmeaning\tallowed-where\tsource";
const HEADER_V1 = "class\tflags\tpattern\tsource";
const SOURCE = "relay:acme-row-FIXTURE";
const ROW_A = `pt-00000000000a\tperson\ti\tquillfeather\ta colleague at acme\t\t${SOURCE}`;
const ROW_B = `pt-00000000000b\tplace\t-\tInkwell Lane\t\tthe acme workspace\t${SOURCE}`;

const FILES: readonly string[] = [
  `${HEADER_V2}\n`,
  `${HEADER_V2}\n${ROW_A}\n${ROW_B}\n`,
  `# acme\n${HEADER_V2}\n\n${ROW_B}\n# a note\n${ROW_A}\n`,
  `${HEADER_V1}\nperson\ti\tquillfeather\t${SOURCE}\n\nplace\t-\tInkwell Lane\t${SOURCE}\n`,
  ROW_A,
  "",
  `${HEADER_V2}\n${ROW_A}\n${ROW_A}\n`,
  `${HEADER_V2}\n${ROW_A.replace("pt-00000000000a", "pt-A")}\n`,
  `${HEADER_V2}\n${ROW_A.replace("\tperson\t", "\tfriend\t")}\n`,
  `${HEADER_V2}\n${ROW_A.replace("\ti\t", "\tg\t")}\n`,
  `${HEADER_V2}\n${ROW_A.replace("quillfeather", "")}\n`,
  `${HEADER_V2}\n${ROW_A.replace("quillfeather", "quill(")}\n`,
  `${HEADER_V2}\n${ROW_A.replace("quillfeather", "q*")}\n`,
  `${HEADER_V2}\n${ROW_A}\textra\n`,
  `${HEADER_V1}\nperson\ti\tquillfeather\n`,
  // A pattern matching the wording every finding prints, the withheld-line stand-in's included.
  `${HEADER_V2}\n${ROW_A.replace("\ti\tquillfeather", "\t-\tprivate")}\n`,
  `${HEADER_V2}\n${ROW_A.replace("quillfeather", "chair to narrow")}\n`,
  `${HEADER_V2}\n${ROW_A.replace("quillfeather", "withheld here")}\n`,
];

/** A row as both parsers can say it: name, class, meaning, where fine, with an unset cell as `null`. */
type Projected = readonly (string | null)[];

/** The site parser's verdict, projected; `"refused"` for a file it will not draw. */
function siteVerdict({ text }: { text: string }): readonly Projected[] | "refused" {
  const views = privateTermsListOf({ text });
  if (views === undefined) {
    return "refused";
  }
  return views.map((view) => [view.termId, view.className, view.meaning, view.allowedWhere]);
}

/** An optional cell the CLI reads as `undefined`, said as the site says it. */
function asNull({ cell }: { cell: string | undefined }): string | null {
  if (cell === undefined) {
    return null;
  }
  return cell;
}

/** The canonical parser's verdict, projected the same way. */
function canonicalVerdict({ text }: { text: string }): readonly Projected[] | "refused" {
  const parsed = parsePrivateTerms({ text });
  if (parsed.isErr()) {
    return "refused";
  }
  return parsed.value.map((term) => [
    term.termId,
    term.className,
    asNull({ cell: term.meaning }),
    asNull({ cell: term.allowedWhere }),
  ]);
}

describe("privateTermsListOf mirrors parsePrivateTerms", () => {
  it("restates every wording a finding prints, in the same order", () => {
    expect(PRIVATE_TERM_CLASSES.length).toBeGreaterThan(0);
    expect(siteWordings).toEqual([
      ...PRIVATE_TERM_CLASSES.map((className) => privateTermFindingSentence({ className })),
      WITHHELD_REFUSAL_LINE,
    ]);
  });

  it("covers a table holding both accepted and refused files", () => {
    expect(FILES.length).toBeGreaterThan(0);
    expect(FILES.filter((text) => parsePrivateTerms({ text }).isOk()).length).toBe(4);
  });

  it.each(FILES.map((text, index) => [index, text] as const))("file %i: same verdict, same rows", (_, text) => {
    expect(siteVerdict({ text })).toEqual(canonicalVerdict({ text }));
  });
});
