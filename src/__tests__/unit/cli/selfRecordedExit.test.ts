/**
 * `selfRecordedExit`: a diagnostic verb's exit once it was asked to record its own `--json` document — the plain
 * verdict when nothing was asked, 0 once the ledger took the reading, 1 naming the refusal when it would not.
 */
import { describe, expect, it } from "vitest";

import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../../cli/exitCodes.js";
import { selfRecordedExit, selfRecordedOutputOf } from "../../../cli/selfRecordedExit.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { type ReadingsError, ReadingsErrors } from "../../../readings/errors.js";
import type { PrintedReadingAppend } from "../../../readings/printedReading.js";
import type { ReadingReceipt } from "../../../readings/types.js";

/** The append a `listen status --json --record-reading sync-now` run hands back. */
const APPEND: PrintedReadingAppend = {
  by: "sync-now",
  document: '{"verdict":"down"}',
  home: "/fixture/home",
  nowIso: "2026-11-30T09:00:05.000Z",
  observedAtIso: "2026-11-30T09:00:00.000Z",
  producer: "listen status",
};

/** A receipt for whatever append arrives, as the ledger would answer one it took. */
function receiptOf({ append }: { append: PrintedReadingAppend }): ReadingReceipt {
  return {
    documentPath: "/fixture/home/readings/listen-status/doc.json",
    indexPath: "/fixture/home/readings/index.jsonl",
    record: {
      by: append.by,
      bytes: append.document.length,
      file: "listen-status/doc.json",
      observedAtIso: append.observedAtIso,
      producer: append.producer,
      readingId: `${append.nowIso}-listen-status`,
      recordedAtIso: append.nowIso,
    },
  };
}

/** A ledger that records every append, and refuses each one when `refuse` is set. */
function fakeLedger({ refuse }: { refuse?: ReadingsError } = {}): {
  appends: PrintedReadingAppend[];
  refusals: string[];
  recordReading: (input: PrintedReadingAppend) => Result<ReadingReceipt, ReadingsError>;
  onRefused: (error: ReadingsError) => void;
} {
  const appends: PrintedReadingAppend[] = [];
  const refusals: string[] = [];
  return {
    appends,
    onRefused: (error) => {
      refusals.push(error.message);
    },
    recordReading: (input) => {
      appends.push(input);
      if (refuse !== undefined) {
        return err(refuse);
      }
      return ok(receiptOf({ append: input }));
    },
    refusals,
  };
}

describe("selfRecordedOutputOf", () => {
  // Seven million zeros print as about 14 MB, which `safeJsonStringify` estimates past its 100 MiB cap (each number
  // counts 8 and each array index its own width). A real document that size is a `--json` report the base printed.
  const overEstimated = { counts: Array.from({ length: 7_000_000 }, () => 0) };
  const recording = {
    document: overEstimated,
    home: "/fixture/home",
    observedAtIso: "2026-11-30T09:00:00.000Z",
    producer: "listen status",
    recordedAtIso: "2026-11-30T09:00:05.000Z",
  };

  it("prints exactly what the base printed when no reading was asked for, the bounded serialiser never reached", () => {
    const output = selfRecordedOutputOf({ ...recording, by: undefined });
    expect([output.append, output.text === JSON.stringify(overEstimated)]).toEqual([undefined, true]);
  });

  it("serialises through the bounded path once a reading is asked for, which refuses that same document", () => {
    expect(() => selfRecordedOutputOf({ ...recording, by: "sync-now" })).toThrow(
      "safeJsonStringify: refusing a listen status document",
    );
  });

  it("appends the exact text it prints when a reading is asked for", () => {
    const output = selfRecordedOutputOf({ ...recording, by: "sync-now", document: { verdict: "down" } });
    expect(output).toEqual({ append: { ...APPEND, document: '{"verdict":"down"}' }, text: '{"verdict":"down"}' });
  });
});

describe("selfRecordedExit", () => {
  it("returns the verdict's own exit, appending nothing, when no reading was asked for", () => {
    const ledger = fakeLedger();
    const code = selfRecordedExit({ append: undefined, verdictExit: EXIT_EXPECTED_EMPTY, ...ledger });
    expect([code, ledger.appends, ledger.refusals]).toEqual([EXIT_EXPECTED_EMPTY, [], []]);
  });

  it("exits 0 once the ledger took the reading, whatever the verdict was", () => {
    const ledger = fakeLedger();
    const code = selfRecordedExit({ append: APPEND, verdictExit: EXIT_EXPECTED_EMPTY, ...ledger });
    expect([code, ledger.appends, ledger.refusals]).toEqual([EXIT_OK, [APPEND], []]);
  });

  it("exits 1 and hands the refusal on when the ledger will not take the reading", () => {
    const ledger = fakeLedger({ refuse: ReadingsErrors.ledgerBusy({ why: "a fixture holds the lock" }) });
    const code = selfRecordedExit({ append: APPEND, verdictExit: EXIT_OK, ...ledger });
    expect([code, ledger.appends, ledger.refusals]).toEqual([
      EXIT_ERROR,
      [APPEND],
      [
        "another session is writing the readings ledger right now (a fixture holds the lock) — nothing was written; try again",
      ],
    ]);
  });
});
