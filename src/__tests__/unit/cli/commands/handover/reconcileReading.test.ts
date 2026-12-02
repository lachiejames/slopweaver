/**
 * `handover reconcile`'s recording half: who takes the reading and its one refusal, and the one serialisation
 * printed and appended as `handover reconcile`, observed at the instant the board was reconciled at.
 */
import { describe, expect, it } from "vitest";

import {
  ReconcileReadingErrors,
  reconcileJsonOutputOf,
  reconcileRecordReadingBy,
} from "../../../../../cli/commands/handover/reconcileReading.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

describe("reconcileRecordReadingBy", () => {
  it("is absent with no flag, and names who takes the reading beside --json", () => {
    expect([
      unwrap(reconcileRecordReadingBy({ values: { json: true } })),
      unwrap(reconcileRecordReadingBy({ values: { json: true, "record-reading": "sync-now" } })),
    ]).toEqual([undefined, "sync-now"]);
  });

  it("refuses --record-reading without --json, since the document recorded is the --json one", () => {
    const refused = unwrapErr(reconcileRecordReadingBy({ values: { "record-reading": "sync-now" } }));
    expect(refused).toEqual(ReconcileReadingErrors.recordNeedsJson());
    expect([refused.code, refused.message]).toEqual([
      "RECORD_NEEDS_JSON",
      "--record-reading records the JSON reconciliation, so it needs --json",
    ]);
  });
});

describe("reconcileJsonOutputOf", () => {
  const document = { misaligned: [], rankedCount: 4, source: "cmux", starving: [] };

  it("appends exactly the printed text as `handover reconcile`, observed at the reconciled instant", () => {
    const output = reconcileJsonOutputOf({
      document,
      home: "/fixture/home",
      nowIso: "2026-11-30T09:00:00.000Z",
      recordReadingBy: "sync-now",
      recordedAtIso: "2026-11-30T09:00:09.000Z",
    });
    expect([output.text, output.append]).toEqual([
      JSON.stringify(document),
      {
        by: "sync-now",
        document: JSON.stringify(document),
        home: "/fixture/home",
        nowIso: "2026-11-30T09:00:09.000Z",
        observedAtIso: "2026-11-30T09:00:00.000Z",
        producer: "handover reconcile",
      },
    ]);
  });

  it("prints the same text and appends nothing when no reading was asked for", () => {
    const output = reconcileJsonOutputOf({
      document,
      home: "/fixture/home",
      nowIso: "2026-11-30T09:00:00.000Z",
      recordReadingBy: undefined,
      recordedAtIso: "2026-11-30T09:00:09.000Z",
    });
    expect([output.text, output.append]).toEqual([JSON.stringify(document), undefined]);
  });
});
