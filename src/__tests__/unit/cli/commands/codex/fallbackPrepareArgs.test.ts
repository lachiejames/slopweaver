/**
 * `codex review-fallback prepare`'s flag reads: a complete set becomes one typed value, and any gap is the one
 * failure naming every flag the sub-verb requires.
 */
import { describe, expect, it } from "vitest";

import { preparePrepareArgs, stringFlag } from "../../../../../cli/commands/codex/fallbackPrepareArgs.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

/** Every flag `prepare` requires, a case overriding the one it is about. */
const COMPLETE: Readonly<Record<string, string>> = {
  base: "origin/main",
  "max-diff-bytes": "2048",
  pass: "r2",
  property: "a landed leftover is named in the body",
  "property-id": "r2-01",
};

describe("preparePrepareArgs", () => {
  it("reads a complete flag set into one typed value", () => {
    expect(unwrap(preparePrepareArgs({ parsed: { positionals: [], values: COMPLETE } }))).toEqual({
      base: "origin/main",
      contract: { evidenceUnitsFile: undefined, retryAfterIncomplete: undefined },
      maxDiffBytes: 2048,
      pass: "r2",
      property: { id: "r2-01", statement: "a landed leftover is named in the body" },
    });
  });

  it("reads the ledger contract's two flags", () => {
    const values = { ...COMPLETE, "evidence-units-file": "/p/description/units.txt", "retry-after-incomplete": "A_1" };
    expect(unwrap(preparePrepareArgs({ parsed: { positionals: [], values } })).contract).toEqual({
      evidenceUnitsFile: "/p/description/units.txt",
      retryAfterIncomplete: "A_1",
    });
  });

  it("refuses a retry with no units file, naming why", () => {
    const parsed = { positionals: [], values: { ...COMPLETE, "retry-after-incomplete": "A_1" } };
    const failure = unwrapErr(preparePrepareArgs({ parsed }));
    expect(failure.code).toBe("PREPARE_FLAGS_INVALID");
    expect(failure.message).toBe(
      "codex review-fallback prepare: --retry-after-incomplete retries a ledger review, so it needs the same --evidence-units-file",
    );
  });

  it("refuses a pass that is not a review pass", () => {
    const parsed = { positionals: [], values: { ...COMPLETE, pass: "p1" } };
    expect(unwrapErr(preparePrepareArgs({ parsed })).code).toBe("PREPARE_FLAGS_MISSING");
  });

  it("refuses a diff budget that is not a positive integer", () => {
    const parsed = { positionals: [], values: { ...COMPLETE, "max-diff-bytes": "0" } };
    expect(unwrapErr(preparePrepareArgs({ parsed })).code).toBe("PREPARE_FLAGS_MISSING");
  });
});

describe("stringFlag", () => {
  it("reads a blank value as not given", () => {
    expect(stringFlag({ name: "base", parsed: { positionals: [], values: { base: "   " } } })).toBeUndefined();
  });

  it("reads a boolean flag as not a string", () => {
    expect(stringFlag({ name: "json", parsed: { positionals: [], values: { json: true } } })).toBeUndefined();
  });
});
