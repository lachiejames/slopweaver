/**
 * `listen status`'s recording half: the output mode and its one refusal, the verdict's exit, and the one
 * serialisation printed and appended as `listen status`.
 */
import { describe, expect, it } from "vitest";

import {
  LISTEN_STATUS_RECORD_NEEDS_JSON,
  listenStatusJsonOutputOf,
  listenStatusModeOf,
  listenStatusVerdictExit,
} from "../../../../../cli/commands/listen/listenStatusReading.js";
import { EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../../../../cli/exitCodes.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

describe("listenStatusModeOf", () => {
  it("reads a plain human run, then --json, then who takes the reading beside --json", () => {
    expect([
      unwrap(listenStatusModeOf({ values: {} })),
      unwrap(listenStatusModeOf({ values: { json: true } })),
      unwrap(listenStatusModeOf({ values: { json: true, "record-reading": "sync-now" } })),
    ]).toEqual([
      { asJson: false, recordReadingBy: undefined },
      { asJson: true, recordReadingBy: undefined },
      { asJson: true, recordReadingBy: "sync-now" },
    ]);
  });

  it("refuses --record-reading without --json, since the document recorded is the --json one", () => {
    expect(unwrapErr(listenStatusModeOf({ values: { "record-reading": "sync-now" } }))).toEqual([
      LISTEN_STATUS_RECORD_NEEDS_JSON,
    ]);
  });
});

describe("listenStatusVerdictExit", () => {
  it("exits 3 for a down listener or a stale loop, and 0 only when it is neither", () => {
    expect([
      listenStatusVerdictExit({ down: true, stale: false }),
      listenStatusVerdictExit({ down: false, stale: true }),
      listenStatusVerdictExit({ down: false, stale: false }),
    ]).toEqual([EXIT_EXPECTED_EMPTY, EXIT_EXPECTED_EMPTY, EXIT_OK]);
  });
});

describe("listenStatusJsonOutputOf", () => {
  const document = { freshness: { kind: "fresh" }, problems: [], verdict: "up" };

  it("appends exactly the printed text, observed at the verdict's instant, under --record-reading", () => {
    const output = listenStatusJsonOutputOf({
      document,
      home: "/fixture/home",
      nowMs: Date.parse("2026-11-30T09:00:00.000Z"),
      recordReadingBy: "sync-now",
      recordedAtIso: "2026-11-30T09:00:01.000Z",
    });
    expect([output.text, output.append]).toEqual([
      JSON.stringify(document),
      {
        by: "sync-now",
        document: JSON.stringify(document),
        home: "/fixture/home",
        nowIso: "2026-11-30T09:00:01.000Z",
        observedAtIso: "2026-11-30T09:00:00.000Z",
        producer: "listen status",
      },
    ]);
  });

  it("prints the same text and appends nothing when no reading was asked for", () => {
    const output = listenStatusJsonOutputOf({
      document,
      home: "/fixture/home",
      nowMs: Date.parse("2026-11-30T09:00:00.000Z"),
      recordReadingBy: undefined,
      recordedAtIso: "2026-11-30T09:00:01.000Z",
    });
    expect([output.text, output.append]).toEqual([JSON.stringify(document), undefined]);
  });
});
