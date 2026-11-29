/**
 * `codex review-fallback prepare`'s flag reads: a complete set becomes one typed value, and any gap is the one
 * failure naming every flag the sub-verb requires.
 */
import { describe, expect, it } from "vitest";

import {
  preparedLines,
  preparePrepareArgs,
  stringFlag,
} from "../../../../../cli/commands/codex/fallbackPrepareArgs.js";
import { ledgerAuditFrame } from "../../../../../codex/prompt.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { request } from "../../../codex/fallbackReview/harness.js";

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

// A fallback session reads no prompt, only what `prepare` prints, so a ledger review's audit frame has to be printed
// there or the fallback answers it as the hunt for one counterexample a Codex pass is no longer asked for.
describe("preparedLines", () => {
  const ordinary = request();
  const lines = ({ over }: { over: Parameters<typeof request>[0] }) =>
    preparedLines({ packetPath: "/scratch/packet.md", request: request(over) });

  it("prints an ordinary review's request, packet and the record command, and no frame", () => {
    const printed = lines({ over: {} });
    expect(printed[0]).toBe(
      `prepared fallback review ${ordinary.requestId} (${ordinary.pass}, ${ordinary.property.id})`,
    );
    expect(printed.slice(4)).toStrictEqual([
      "  Read the packet in THIS visible session, answer the one property as review-output JSON, then run",
      `  slopweaver codex review-fallback record --request ${ordinary.requestId} --answer-file <path>`,
    ]);
  });

  it("prints a ledger review's ledger, then the same audit frame a Codex pass reads in its prompt", () => {
    const printed = lines({
      over: { attemptSlot: "initial", evidenceLedgerShape: "per-check-v2", evidenceUnitIds: ["title:1", "body:1"] },
    });
    const frame = ledgerAuditFrame({
      contract: { kind: "unit-ledger", lineShape: "per-check-v2", units: [{ id: "title:1" }, { id: "body:1" }] },
    });
    expect(printed.slice(4, 6 + frame.verdictLines.length)).toStrictEqual([
      "  evidence: a ledger naming each of the 2 units in description/units.txt exactly once (attempt: initial)",
      `  purpose: ${frame.purpose}`,
      ...frame.verdictLines.map((line) => `  ${line}`),
    ]);
  });

  it("prints a request frozen before the per-check shape with the one-verdict grammar it is held to", () => {
    const printed = lines({ over: { attemptSlot: "initial", evidenceUnitIds: ["title:1"] } });
    expect(printed.at(-3)).toBe(
      '  The evidence field is the ledger, one line per unit, each line "<unit id> ok" or "<unit id> broken <check 1-5> <why>".',
    );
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
