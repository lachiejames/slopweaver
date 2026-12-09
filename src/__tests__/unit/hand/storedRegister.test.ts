import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  buildLineRetirement,
  lineSha256,
  planUnreadableLineRetirements,
  type ScannedLine,
} from "../../../hand/lineRetirement.js";
import { rowsOfLine } from "../../../hand/row.js";
import { buildHandStep, type HandStep } from "../../../hand/step.js";
import {
  EMPTY_STORED_HAND_REGISTER,
  handRowsReadOf,
  numberedHandLines,
  type StoredHandLine,
  storedRegisterScan,
} from "../../../hand/storedRegister.js";
import { unwrap } from "../../../lib/result.js";

const NOW = "2026-11-17T01:00:00.000Z";
const BAD_ID = "acme rework-review";

/** A valid step posted as `id`. */
function step({ id }: { id: string }): HandStep {
  return unwrap(
    buildHandStep({
      draft: {
        id,
        postedBy: "workspace:129",
        postedIso: "2026-11-02T08:50:27.957Z",
        unblocks: "handover run datadog-monitor-deploy",
        url: "https://console.cloud.google.com/",
        what: "Sign in to Google Cloud so the monitor deploy can finish",
        witness: "slopweaver hand done gcloud-signin",
      },
    }),
  );
}

/** A posted line whose id the reader may or may not accept. */
function posted({ id }: { id: string }): string {
  return JSON.stringify({ kind: "posted", step: { ...step({ id: "gcloud-signin" }), id } });
}

/** A settled line, valid whatever the id spells. */
function settled({ id }: { id: string }): string {
  return JSON.stringify({ bySession: "s", did: "the owner pressed Done", id, kind: "settled", settledIso: NOW });
}

/** Stored lines numbered from one, as a fresh import would number them. */
function stored({ texts }: { texts: readonly (string | Buffer)[] }): readonly StoredHandLine[] {
  return texts.map((text, index) => ({ line: Buffer.from(text), lineNumber: index + 1 }));
}

describe("handRowsReadOf", () => {
  it("reads one row per readable line and reports a line that is not JSON by its number", () => {
    const read = handRowsReadOf({
      stored: { lines: stored({ texts: [posted({ id: "gcloud-signin" }), "{not json}"] }), retirements: [] },
    });

    expect(read.rows.map((row) => (row.kind === "posted" ? row.step.id : row.id))).toEqual(["gcloud-signin"]);
    expect(read.unparsed.map((problem) => [problem.code, problem.message])).toEqual([
      ["CORRUPT_ROW", "line 2 of the hand-step register is not a complete row: it is not JSON"],
    ]);
    expect(read.retired).toEqual([]);
  });

  it("skips a blank line without numbering a problem for it", () => {
    const read = handRowsReadOf({
      stored: { lines: stored({ texts: ["", "   \t", settled({ id: "x" })] }), retirements: [] },
    });

    expect(read.rows.length).toBe(1);
    expect(read.unparsed).toEqual([]);
  });

  it("reads a line holding a byte that is not UTF-8 as unreadable rather than repairing it", () => {
    const valid = Buffer.from(posted({ id: "gcloud-signin" }));
    const broken = Buffer.concat([valid.subarray(0, 20), Buffer.from([0x80]), valid.subarray(20)]);

    const read = handRowsReadOf({ stored: { lines: stored({ texts: [broken] }), retirements: [] } });

    expect(read.rows).toEqual([]);
    expect(read.unparsed.map((problem) => problem.code)).toEqual(["CORRUPT_ROW"]);
  });

  it("reads an empty register as no rows, no problems and nothing retired", () => {
    expect(handRowsReadOf({ stored: EMPTY_STORED_HAND_REGISTER })).toEqual({ retired: [], rows: [], unparsed: [] });
  });

  it("holds a skipped line retired while a retirement matches it and the line that settled it", () => {
    const texts = [posted({ id: "gcloud-signin" }), posted({ id: BAD_ID }), settled({ id: BAD_ID })];
    const scanned: readonly ScannedLine[] = texts.map((text, index) => {
      const parsed = rowsOfLine({ line: text, lineNumber: index + 1 });
      const sha256 = lineSha256({ text });
      return parsed.isOk()
        ? { lineNumber: index + 1, readable: true as const, rows: parsed.value, sha256, text }
        : { lineNumber: index + 1, readable: false as const, sha256, text };
    });
    const candidate = planUnreadableLineRetirements({ lines: scanned, retirements: [] }).eligible[0]!;
    const retirement = JSON.stringify(
      buildLineRetirement({ bySession: null, candidate, reason: "carried", retiredIso: NOW, sourceSha256: "s" }),
    );

    const held = handRowsReadOf({ stored: { lines: stored({ texts }), retirements: [retirement] } });
    const stale = handRowsReadOf({
      stored: {
        lines: stored({ texts: [texts[0]!, posted({ id: "acme another-id" }), texts[2]!] }),
        retirements: [retirement],
      },
    });

    expect(held.unparsed).toEqual([]);
    expect(held.retired).toEqual([{ lineNumber: 2, reason: "carried", stepId: BAD_ID }]);
    expect(stale.unparsed.map((problem) => problem.code)).toEqual(["CORRUPT_ROW"]);
    expect(stale.retired).toEqual([]);
  });

  it("ignores a retirement line that is not a retirement", () => {
    const read = handRowsReadOf({
      stored: { lines: stored({ texts: [posted({ id: BAD_ID })] }), retirements: ["not json", "{}"] },
    });

    expect(read.unparsed.length).toBe(1);
    expect(read.retired).toEqual([]);
  });
});

describe("numberedHandLines", () => {
  const bytes = (text: string): Buffer => Buffer.from(text);

  it("keeps an imported line's number and numbers later lines on from the highest of them", () => {
    const numbered = numberedHandLines({
      rows: [
        { legacyLineNumber: 1, line: bytes("a") },
        { legacyLineNumber: 4, line: bytes("b") },
        { legacyLineNumber: null, line: bytes("c") },
        { legacyLineNumber: null, line: bytes("d") },
      ],
    });

    expect(numbered.map((entry) => [entry.lineNumber, entry.line.toString("utf8")])).toEqual([
      [1, "a"],
      [4, "b"],
      [5, "c"],
      [6, "d"],
    ]);
  });

  it("numbers a register that imported nothing from one", () => {
    const numbered = numberedHandLines({
      rows: [
        { legacyLineNumber: null, line: bytes("x") },
        { legacyLineNumber: null, line: bytes("y") },
      ],
    });

    expect(numbered.map((entry) => entry.lineNumber)).toEqual([1, 2]);
  });

  it("answers nothing for no lines", () => {
    expect(numberedHandLines({ rows: [] })).toEqual([]);
  });
});

describe("storedRegisterScan", () => {
  it("digests every line's bytes, each followed by a newline — the old file's own digest when it had no blank line", () => {
    const texts = [posted({ id: "gcloud-signin" }), "{not json}"];
    const scan = storedRegisterScan({ stored: { lines: stored({ texts }), retirements: [] } });

    expect(scan.sourceSha256).toBe(
      createHash("sha256")
        .update(`${texts.join("\n")}\n`)
        .digest("hex"),
    );
  });

  it("scans every nonblank line, marking the unreadable ones, and still digests a blank one", () => {
    const texts = [posted({ id: "gcloud-signin" }), "", "{not json}"];
    const scan = storedRegisterScan({ stored: { lines: stored({ texts }), retirements: [] } });

    expect(scan.lines.map((line) => [line.lineNumber, line.readable])).toEqual([
      [1, true],
      [3, false],
    ]);
    expect(scan.sourceSha256).toBe(
      createHash("sha256")
        .update(`${texts.join("\n")}\n`)
        .digest("hex"),
    );
  });

  it("changes its digest when a line's bytes change", () => {
    const one = storedRegisterScan({ stored: { lines: stored({ texts: ["a"] }), retirements: [] } });
    const other = storedRegisterScan({ stored: { lines: stored({ texts: ["b"] }), retirements: [] } });

    expect(one.sourceSha256).not.toBe(other.sourceSha256);
  });

  it("scans an empty register as no lines over the digest of nothing", () => {
    expect(storedRegisterScan({ stored: EMPTY_STORED_HAND_REGISTER })).toEqual({
      lines: [],
      sourceSha256: createHash("sha256").digest("hex"),
    });
  });
});
