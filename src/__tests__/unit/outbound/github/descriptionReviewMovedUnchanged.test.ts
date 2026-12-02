/**
 * The deterministic half of a ♻️ comment's claim: a block moved without a change. Every patch here is synthetic and
 * shaped like the measured cases — an extraction whose one output expression changed, and a block moved across files
 * as is (`src/outbound/github/descriptionReviewMovedUnchanged.ts`'s header).
 */
import { describe, expect, it } from "vitest";

import {
  DescriptionReviewMovedUnchangedErrors,
  movedUnchangedClaimFindings,
} from "../../../../outbound/github/descriptionReviewMovedUnchanged.js";

/** A ♻️ comment as GitHub receives it. */
const moved = ({ path, line }: { path: string; line: number }): { path: string; line: number; body: string } => ({
  body: "♻️ Extracted from `runStop` unchanged, to keep that function under the line cap.",
  line,
  path,
});

/**
 * An extraction: `runStop` loses a block, `interruptWithWhy` gains it under a new signature, and one expression
 * changed on the way (`ref: session.handle` became `ref: target.session.handle`). New-side lines: the signature is
 * 21, the changed line 26; old-side, the line it replaced is 47.
 */
const EXTRACTION = [
  "diff --git a/src/cli/stop.ts b/src/cli/stop.ts",
  "index 1111111..2222222 100644",
  "--- a/src/cli/stop.ts",
  "+++ b/src/cli/stop.ts",
  "@@ -17,3 +17,12 @@ function interruptOnly() {",
  "   return 0;",
  " }",
  " ",
  "+/** A stop with a reason. */",
  "+async function interruptWithWhy({ target, why }) {",
  "+  const sent = await send({ target, why });",
  "+  if (sent.failed) {",
  "+    return 1;",
  "+  }",
  "+  logger.out({ line: describe({ ref: target.session.handle }) });",
  "+  return 0;",
  "+}",
  "@@ -40,10 +49,5 @@ export async function runStop() {",
  "       if (why === undefined) {",
  "         return interruptOnly();",
  "       }",
  "-      const sent = await send({ target, why });",
  "-      if (sent.failed) {",
  "-        return 1;",
  "-      }",
  "-      logger.out({ line: describe({ ref: session.handle }) });",
  "-      return 0;",
  "+      return interruptWithWhy({ target, why });",
  "     },",
  "",
].join("\n");

/** The extraction with the expression left alone: honest, only the wrapper is new. */
const HONEST_EXTRACTION = EXTRACTION.replace("ref: target.session.handle", "ref: session.handle");

/**
 * A block moved from `src/oldProtocol.ts` to `src/newWire.ts` as is, re-indented, with a blank line inside. New-side
 * lines in `src/newWire.ts`: 10 to 14.
 */
const CROSS_FILE_MOVE = [
  "diff --git a/src/newWire.ts b/src/newWire.ts",
  "index 3333333..4444444 100644",
  "--- a/src/newWire.ts",
  "+++ b/src/newWire.ts",
  "@@ -8,2 +8,7 @@",
  " import { z } from 'zod';",
  " ",
  "+export const launchSpec = z.object({",
  "+    purpose: z.string(),",
  "+",
  "+    harness: z.enum(['app', 'cmux']),",
  "+});",
  "diff --git a/src/oldProtocol.ts b/src/oldProtocol.ts",
  "index 5555555..6666666 100644",
  "--- a/src/oldProtocol.ts",
  "+++ b/src/oldProtocol.ts",
  "@@ -100,6 +100,2 @@",
  " // the wire",
  "-export const launchSpec = z.object({",
  "-  purpose: z.string(),",
  "-  harness: z.enum(['app', 'cmux']),",
  "-});",
  " export { launchSpec } from './newWire.js';",
  "",
].join("\n");

describe("movedUnchangedClaimFindings", () => {
  it("names the changed expression of an extraction, both sides, and nothing of the new wrapper", () => {
    const findings = movedUnchangedClaimFindings({
      comments: [moved({ line: 21, path: "src/cli/stop.ts" })],
      patch: EXTRACTION,
    });

    expect(findings).toEqual([
      {
        comment: moved({ line: 21, path: "src/cli/stop.ts" }),
        dropped: [
          { line: 47, path: "src/cli/stop.ts", text: "      logger.out({ line: describe({ ref: session.handle }) });" },
        ],
        inserted: [
          {
            line: 26,
            path: "src/cli/stop.ts",
            text: "  logger.out({ line: describe({ ref: target.session.handle }) });",
          },
        ],
        kind: "changed-in-move",
      },
    ]);
  });

  it("passes an honest extraction, whose only unaligned lines are the wrapper at its edges", () => {
    expect(
      movedUnchangedClaimFindings({
        comments: [moved({ line: 21, path: "src/cli/stop.ts" })],
        patch: HONEST_EXTRACTION,
      }),
    ).toEqual([]);
  });

  it("passes a block moved across files as is, re-indented and with a blank line inside", () => {
    expect(
      movedUnchangedClaimFindings({ comments: [moved({ line: 10, path: "src/newWire.ts" })], patch: CROSS_FILE_MOVE }),
    ).toEqual([]);
  });

  it("passes two ♻️ comments on one honest block, neither consuming the other's source", () => {
    expect(
      movedUnchangedClaimFindings({
        comments: [moved({ line: 10, path: "src/newWire.ts" }), moved({ line: 14, path: "src/newWire.ts" })],
        patch: CROSS_FILE_MOVE,
      }),
    ).toEqual([]);
  });

  it("takes an exact source over an earlier removed run sharing as many lines with a line between them", () => {
    const patch = [
      "diff --git a/src/decoy.ts b/src/decoy.ts",
      "--- a/src/decoy.ts",
      "+++ b/src/decoy.ts",
      "@@ -1,3 +0,0 @@",
      "-first();",
      "-decoy();",
      "-last();",
      "diff --git a/src/source.ts b/src/source.ts",
      "--- a/src/source.ts",
      "+++ b/src/source.ts",
      "@@ -1,2 +0,0 @@",
      "-first();",
      "-last();",
      "diff --git a/src/new.ts b/src/new.ts",
      "--- a/src/new.ts",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,4 @@",
      "+function wrapper() {",
      "+  first();",
      "+  last();",
      "+}",
      "",
    ].join("\n");

    expect(movedUnchangedClaimFindings({ comments: [moved({ line: 2, path: "src/new.ts" })], patch })).toEqual([]);
  });

  it("aligns a wrapper line repeating the first moved line outside the span, never inside it", () => {
    const patch = [
      "diff --git a/src/source.ts b/src/source.ts",
      "--- a/src/source.ts",
      "+++ b/src/source.ts",
      "@@ -1,2 +0,0 @@",
      "-A",
      "-B",
      "diff --git a/src/new.ts b/src/new.ts",
      "--- a/src/new.ts",
      "+++ b/src/new.ts",
      "@@ -0,0 +1,3 @@",
      "+A",
      "+A",
      "+B",
      "",
    ].join("\n");

    expect(movedUnchangedClaimFindings({ comments: [moved({ line: 2, path: "src/new.ts" })], patch })).toEqual([]);
  });

  it("reads no comment of another kind, whatever its prose claims", () => {
    const prose = {
      body: "⚠️ This now routes `--turn-id`. The rest moved unchanged.",
      line: 21,
      path: "src/cli/stop.ts",
    };

    expect(movedUnchangedClaimFindings({ comments: [prose], patch: EXTRACTION })).toEqual([]);
  });

  it("refuses an anchor on a context line of a file git did not rename", () => {
    const comment = moved({ line: 8, path: "src/newWire.ts" });

    expect(movedUnchangedClaimFindings({ comments: [comment], patch: CROSS_FILE_MOVE })).toEqual([
      { comment, kind: "anchor-not-added" },
    ]);
  });

  it("refuses an anchor on a file the change set does not touch", () => {
    const comment = moved({ line: 3, path: "src/elsewhere.ts" });

    expect(movedUnchangedClaimFindings({ comments: [comment], patch: CROSS_FILE_MOVE })).toEqual([
      { comment, kind: "anchor-not-added" },
    ]);
  });

  it("refuses an anchor in an added block of blank lines only", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,4 @@",
      " one",
      "+",
      "+   ",
      " two",
      "",
    ].join("\n");
    const comment = moved({ line: 2, path: "src/a.ts" });

    expect(movedUnchangedClaimFindings({ comments: [comment], patch })).toEqual([
      { comment, kind: "empty-added-block" },
    ]);
  });

  it("refuses a block that shares no line with anything the change set removed", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1 +1,3 @@",
      " one",
      "+brand new",
      "+also new",
      "",
    ].join("\n");
    const comment = moved({ line: 2, path: "src/a.ts" });

    expect(movedUnchangedClaimFindings({ comments: [comment], patch })).toEqual([
      { comment, kind: "no-removed-source" },
    ]);
  });

  it("counts a duplicated line once per removal, so a second added copy inside the span is an insertion", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,3 +1,4 @@",
      "-first();",
      "-again();",
      "-last();",
      "+first();",
      "+again();",
      "+again();",
      "+last();",
      "",
    ].join("\n");
    const comment = moved({ line: 1, path: "src/a.ts" });

    expect(movedUnchangedClaimFindings({ comments: [comment], patch })).toEqual([
      {
        comment,
        dropped: [],
        inserted: [{ line: 3, path: "src/a.ts", text: "again();" }],
        kind: "changed-in-move",
      },
    ]);
  });

  it("takes the added block around the anchor, not the whole hunk, so an edit past a context line is not read", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,3 +1,3 @@",
      "-moved();",
      "+moved();",
      " kept();",
      "-old();",
      "+rewritten();",
      "",
    ].join("\n");
    const comment = moved({ line: 1, path: "src/a.ts" });

    expect(movedUnchangedClaimFindings({ comments: [comment], patch })).toEqual([]);
  });

  it("passes a ♻️ comment on an unchanged line inside a file git reports as renamed", () => {
    const patch = [
      "diff --git a/src/old.ts b/src/new.ts",
      "similarity index 100%",
      "rename from src/old.ts",
      "rename to src/new.ts",
      "",
    ].join("\n");

    expect(movedUnchangedClaimFindings({ comments: [moved({ line: 12, path: "src/new.ts" })], patch })).toEqual([]);
  });

  it("decodes a C-quoted path before matching the comment's", () => {
    const patch = [
      'diff --git "a/src/we\\"ird.ts" "b/src/we\\"ird.ts"',
      '--- "a/src/we\\"ird.ts"',
      '+++ "b/src/we\\"ird.ts"',
      "@@ -1 +1 @@",
      "-  carried();",
      "+carried();",
      "",
    ].join("\n");

    expect(movedUnchangedClaimFindings({ comments: [moved({ line: 1, path: 'src/we"ird.ts' })], patch })).toEqual([]);
  });

  it("numbers lines past a no-newline marker on neither side", () => {
    const patch = [
      "diff --git a/src/a.ts b/src/a.ts",
      "--- a/src/a.ts",
      "+++ b/src/a.ts",
      "@@ -1,2 +1,3 @@",
      " one",
      "-two",
      "\\ No newline at end of file",
      "+two",
      "+three",
      "\\ No newline at end of file",
      "",
    ].join("\n");
    const comment = moved({ line: 2, path: "src/a.ts" });

    expect(movedUnchangedClaimFindings({ comments: [comment], patch })).toEqual([]);
  });

  it("reads nothing when no comment is a ♻️ one", () => {
    expect(movedUnchangedClaimFindings({ comments: [], patch: EXTRACTION })).toEqual([]);
  });
});

describe("DescriptionReviewMovedUnchangedErrors.movedUnchangedFalse", () => {
  it("names each false comment, the lines that changed on both sides, and that no review was spent", () => {
    const findings = movedUnchangedClaimFindings({
      comments: [moved({ line: 21, path: "src/cli/stop.ts" })],
      patch: EXTRACTION,
    });

    const error = DescriptionReviewMovedUnchangedErrors.movedUnchangedFalse({ findings });

    expect(error.code).toBe("MOVED_UNCHANGED_FALSE");
    expect(error.message).toBe(
      "1 ♻️ moved-unchanged comment(s) are false of the change set: src/cli/stop.ts:21: the moved code changed on the " +
        'way, added src/cli/stop.ts:26 "  logger.out({ line: describe({ ref: target.session.handle }) });"; removed ' +
        'src/cli/stop.ts:47 "      logger.out({ line: describe({ ref: session.handle }) });". A ♻️ comment says the ' +
        "block moved without a change; make the move exact, or say what changed in a behaviour-change comment " +
        "instead. Nothing was prepared and no review was spent.",
    );
  });
});
