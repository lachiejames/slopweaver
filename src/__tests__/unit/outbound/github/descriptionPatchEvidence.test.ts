/**
 * Patch evidence: a rebase that moves the base under a text edit is the same edit, and anything the patch cannot see
 * (a binary, an add's or a mode change's blob, a moved status) is held by the tree delta instead.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import type { TreeDeltaEntry } from "../../../../outbound/github/descriptionChangeDigest.js";
import {
  compareDescriptionPatches,
  DescriptionPatchEvidenceErrors,
  type DescriptionPatchReading,
  descriptionPatchEvidenceOf,
} from "../../../../outbound/github/descriptionPatchEvidence.js";

const blob = ({ digit }: { digit: string }): string => digit.repeat(40);

const entry = (over: Partial<TreeDeltaEntry> = {}): TreeDeltaEntry => ({
  newBlob: blob({ digit: "b" }),
  newMode: "100644",
  oldBlob: blob({ digit: "a" }),
  oldMode: "100644",
  path: "src/a.ts",
  status: "M",
  ...over,
});

/** A one-file text patch, its hunk header and context set apart from its edit. */
const textPatch = ({ hunk, context }: { hunk: string; context: string }): string =>
  [
    "diff --git a/src/a.ts b/src/a.ts",
    "index aaaaaaa..bbbbbbb 100644",
    "--- a/src/a.ts",
    "+++ b/src/a.ts",
    hunk,
    ` ${context}`,
    "-const retries = 2;",
    "+const retries = 3;",
    "",
  ].join("\n");

const BINARY_PATCH = [
  "diff --git a/img/logo.png b/img/logo.png",
  "index ccccccc..ddddddd 100644",
  "Binary files a/img/logo.png and b/img/logo.png differ",
  "",
].join("\n");

const readingOf = ({
  patch,
  entries,
}: {
  patch: string;
  entries: readonly TreeDeltaEntry[];
}): DescriptionPatchReading => ({
  entries,
  patch: unwrap(descriptionPatchEvidenceOf({ entries, patch })),
});

describe("descriptionPatchEvidenceOf", () => {
  it("names no binary path for a text patch, and the same identity whatever the hunk position and context", () => {
    const one = unwrap(
      descriptionPatchEvidenceOf({
        entries: [entry()],
        patch: textPatch({ context: "// one", hunk: "@@ -1,2 +1,2 @@" }),
      }),
    );
    const two = unwrap(
      descriptionPatchEvidenceOf({
        entries: [entry()],
        patch: textPatch({ context: "// two", hunk: "@@ -9,2 +9,2 @@" }),
      }),
    );
    expect([one.binaryPaths, one.patchIdentitySha256 === two.patchIdentitySha256]).toEqual([[], true]);
  });

  it("names a binary path the marker places on a delta path", () => {
    const evidence = unwrap(
      descriptionPatchEvidenceOf({ entries: [entry({ path: "img/logo.png" })], patch: BINARY_PATCH }),
    );
    expect(evidence.binaryPaths).toEqual(["img/logo.png"]);
  });

  it("binds every delta path as binary when a binary marker names a path the delta does not hold", () => {
    const quoted = [
      'diff --git "a/img/my logo.png" "b/img/my logo.png"',
      "Binary files differ",
      "",
      textPatch({ context: "x", hunk: "@@ -1 +1 @@" }),
    ].join("\n");
    const evidence = unwrap(
      descriptionPatchEvidenceOf({ entries: [entry(), entry({ path: "img/my logo.png" })], patch: quoted }),
    );
    expect(evidence.binaryPaths).toEqual(["img/my logo.png", "src/a.ts"]);
  });

  it("refuses a patch naming no file over a delta that touches one, and a patch naming files over an empty delta", () => {
    expect([
      unwrapErr(descriptionPatchEvidenceOf({ entries: [entry()], patch: "" })),
      unwrapErr(descriptionPatchEvidenceOf({ entries: [], patch: textPatch({ context: "x", hunk: "@@ -1 +1 @@" }) })),
    ]).toStrictEqual([
      DescriptionPatchEvidenceErrors.patchDeltaMismatch({ deltaPathCount: 1, patchNamesFiles: false }),
      DescriptionPatchEvidenceErrors.patchDeltaMismatch({ deltaPathCount: 0, patchNamesFiles: true }),
    ]);
    expect(DescriptionPatchEvidenceErrors.patchDeltaMismatch({ deltaPathCount: 1, patchNamesFiles: false })).toEqual({
      code: "PATCH_DELTA_MISMATCH",
      message: "the patch names no file while the tree delta touches 1 path(s)",
    });
  });

  it("reads an empty patch over an empty delta as evidence with no binary path", () => {
    expect(unwrap(descriptionPatchEvidenceOf({ entries: [], patch: "" })).binaryPaths).toEqual([]);
  });
});

describe("compareDescriptionPatches", () => {
  const reviewed = readingOf({ entries: [entry()], patch: textPatch({ context: "// one", hunk: "@@ -1,2 +1,2 @@" }) });

  it("reads a base that moved both blobs of a text edit, with the same +/- lines, as the same edit naming the path", () => {
    const rebased = readingOf({
      entries: [entry({ newBlob: blob({ digit: "d" }), oldBlob: blob({ digit: "c" }) })],
      patch: textPatch({ context: "// moved by the base", hunk: "@@ -7,2 +7,2 @@" }),
    });
    expect(compareDescriptionPatches({ current: rebased, reviewed })).toEqual({
      kind: "same",
      movedPaths: ["src/a.ts"],
    });
  });

  it("reads an identical reading as the same edit with nothing moved", () => {
    expect(compareDescriptionPatches({ current: reviewed, reviewed })).toEqual({ kind: "same", movedPaths: [] });
  });

  it("refuses a changed +/- line", () => {
    const edited = readingOf({
      entries: [entry({ newBlob: blob({ digit: "e" }) })],
      patch: textPatch({ context: "// one", hunk: "@@ -1,2 +1,2 @@" }).replace("retries = 3", "retries = 4"),
    });
    expect(compareDescriptionPatches({ current: edited, reviewed })).toEqual({
      kind: "different",
      reasons: [
        "the change set's own edit differs from the reviewed one",
        "src/a.ts's base did not move, and its content did",
      ],
    });
  });

  it("refuses the same +/- lines moved to another occurrence over an unmoved base, whose head content differs", () => {
    const relocated = readingOf({
      entries: [entry({ newBlob: blob({ digit: "e" }) })],
      patch: textPatch({ context: "// two", hunk: "@@ -9,2 +9,2 @@" }),
    });
    expect([relocated.patch, compareDescriptionPatches({ current: relocated, reviewed })]).toEqual([
      reviewed.patch,
      { kind: "different", reasons: ["src/a.ts's base did not move, and its content did"] },
    ]);
  });

  it("refuses a moved status or mode, and a path only one side touches", () => {
    const patch = textPatch({ context: "// one", hunk: "@@ -1,2 +1,2 @@" });
    const moded = readingOf({ entries: [entry({ newMode: "100755" })], patch });
    const widened = { ...reviewed, entries: [entry(), entry({ path: "src/b.ts" })] };
    expect([
      compareDescriptionPatches({ current: moded, reviewed }),
      compareDescriptionPatches({ current: widened, reviewed }),
      compareDescriptionPatches({ current: reviewed, reviewed: widened }),
    ]).toEqual([
      { kind: "different", reasons: ["src/a.ts's status or mode moved"] },
      { kind: "different", reasons: ["the change set now also touches src/b.ts"] },
      { kind: "different", reasons: ["the change set no longer touches src/b.ts"] },
    ]);
  });

  it("refuses a binary swapped for another under the same patch text, through its new blob", () => {
    const before = readingOf({ entries: [entry({ path: "img/logo.png" })], patch: BINARY_PATCH });
    const after = readingOf({
      entries: [entry({ newBlob: blob({ digit: "f" }), path: "img/logo.png" })],
      patch: BINARY_PATCH,
    });
    expect(compareDescriptionPatches({ current: after, reviewed: before })).toEqual({
      kind: "different",
      reasons: ["img/logo.png is not a text edit the patch carries whole, and its content moved"],
    });
  });

  it("refuses a moved new blob on an added file and on a submodule pointer, whose patch lines are not the whole story", () => {
    const pointer = { newMode: "160000", oldMode: "160000" };
    const reasonsFor = ({ over }: { over: Partial<TreeDeltaEntry> }): unknown => {
      const before = { entries: [entry(over)], patch: reviewed.patch };
      const after = { entries: [entry({ ...over, newBlob: blob({ digit: "9" }) })], patch: reviewed.patch };
      return compareDescriptionPatches({ current: after, reviewed: before });
    };
    expect([reasonsFor({ over: { status: "A" } }), reasonsFor({ over: pointer })]).toEqual([
      { kind: "different", reasons: ["src/a.ts is not a text edit the patch carries whole, and its content moved"] },
      { kind: "different", reasons: ["src/a.ts is not a text edit the patch carries whole, and its content moved"] },
    ]);
  });

  it("refuses when the binary paths differ even with the same identity", () => {
    const asBinary = { entries: reviewed.entries, patch: { ...reviewed.patch, binaryPaths: ["src/a.ts"] } };
    expect(compareDescriptionPatches({ current: asBinary, reviewed })).toEqual({
      kind: "different",
      reasons: ["the change set's binary paths differ from the reviewed ones"],
    });
  });
});
