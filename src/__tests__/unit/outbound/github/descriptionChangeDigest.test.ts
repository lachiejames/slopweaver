/*
 * The change set's digest a description review is bound to: git's raw tree delta read into entries, digested in an
 * order git cannot change. An unreadable record, and which paths a stored entry may carry, stay in
 * `./descriptionReview.test.ts`, beside a test whose raw line separator a Codex review stream cannot carry.
 */
import { describe, expect, it } from "vitest";

import { unwrap } from "../../../../lib/result.js";
import { changeDigestOf, parseTreeDelta, treeDeltaLines } from "../../../../outbound/github/descriptionChangeDigest.js";

describe("parseTreeDelta and changeDigestOf", () => {
  const raw =
    `:100644 100644 ${"1".repeat(40)} ${"2".repeat(40)} M\0src/a.ts\0` +
    `:000000 100755 ${"0".repeat(40)} ${"3".repeat(40)} A\0bin/run\0`;

  it("reads each raw record into its six fields", () => {
    const entries = unwrap(parseTreeDelta({ raw }));
    expect(entries).toStrictEqual([
      {
        newBlob: "2".repeat(40),
        newMode: "100644",
        oldBlob: "1".repeat(40),
        oldMode: "100644",
        path: "src/a.ts",
        status: "M",
      },
      {
        newBlob: "3".repeat(40),
        newMode: "100755",
        oldBlob: "0".repeat(40),
        oldMode: "000000",
        path: "bin/run",
        status: "A",
      },
    ]);
    expect(treeDeltaLines({ entries })[0]).toBe(`A 000000 100755 ${"0".repeat(40)} ${"3".repeat(40)} bin/run`);
  });

  it("digests the same delta the same whatever order git printed it in", () => {
    const entries = unwrap(parseTreeDelta({ raw }));
    expect(changeDigestOf({ entries: entries.toReversed() })).toBe(changeDigestOf({ entries }));
  });

  it("reads an empty delta as no entries", () => {
    expect(unwrap(parseTreeDelta({ raw: "" }))).toStrictEqual([]);
  });
});
