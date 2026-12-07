/*
 * The console's read of the whole current private-words list, over a throwaway home. Every word here is synthetic.
 * What is pinned: the rows come back in file order with no source cell; an absent, malformed or linked file is one
 * closed reason and no text.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { consoleHomePaths } from "../../lib/consoleHome";
import { readPrivateTermsList } from "../../lib/privateTermsListRead";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

const HEADER_V2 = "id\tclass\tflags\tpattern\tmeaning\tallowed-where\tsource";
const SOURCE = "relay:acme-row-FIXTURE";
const ROW_A = `pt-00000000000a\tperson\ti\tquillfeather\ta colleague at acme\t\t${SOURCE}`;

/** A fresh home, optionally with a terms file written. */
function homeWith({ text }: { text?: string }): string {
  const home = mkdtempSync(join(tmpdir(), "pt-list-"));
  homes.push(home);
  const path = consoleHomePaths({ home }).privateTerms;
  mkdirSync(dirname(path), { recursive: true });
  if (text !== undefined) {
    writeFileSync(path, text, { mode: 0o600 });
  }
  return home;
}

describe("readPrivateTermsList", () => {
  it("reads every row without its source", () => {
    const answer = readPrivateTermsList({ home: homeWith({ text: `${HEADER_V2}\n${ROW_A}\n` }) });
    expect(answer).toEqual({
      items: [
        {
          allowedWhere: null,
          caseInsensitive: true,
          className: "person",
          meaning: "a colleague at acme",
          pattern: "quillfeather",
          termId: "pt-00000000000a",
        },
      ],
      kind: "read",
    });
    expect(JSON.stringify(answer)).not.toContain(SOURCE);
  });

  it("answers absent when there is no list", () => {
    expect(readPrivateTermsList({ home: homeWith({}) })).toEqual({ kind: "unavailable", reason: "absent" });
  });

  it("answers malformed with no text when one row would not load", () => {
    const answer = readPrivateTermsList({ home: homeWith({ text: `${HEADER_V2}\n${ROW_A}\nquillfeather\n` }) });
    expect(answer).toEqual({ kind: "unavailable", reason: "malformed" });
  });

  it("refuses a terms file that is a link", () => {
    const home = homeWith({});
    const elsewhere = join(home, "elsewhere.tsv");
    writeFileSync(elsewhere, `${HEADER_V2}\n${ROW_A}\n`);
    symlinkSync(elsewhere, consoleHomePaths({ home }).privateTerms);
    expect(readPrivateTermsList({ home })).toEqual({ kind: "unavailable", reason: "linked" });
  });

  it("refuses a linked home", () => {
    const real = homeWith({ text: `${HEADER_V2}\n${ROW_A}\n` });
    const linkedHome = join(mkdtempSync(join(tmpdir(), "pt-list-link-")), "home");
    homes.push(dirname(linkedHome));
    symlinkSync(real, linkedHome);
    expect(readPrivateTermsList({ home: linkedHome })).toEqual({ kind: "unavailable", reason: "linked" });
  });
});
