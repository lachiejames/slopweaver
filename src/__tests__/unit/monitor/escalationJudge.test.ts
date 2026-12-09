/**
 * The escalation stage's pure decision (`judgeEscalation`): a pending hold takes its baseline from the first reading of
 * its subject, only a STRICTLY worse reading counts as worse, and a clear or complete read without the subject
 * forgets the hold while a pass that did not read the monitor, or read it partially, keeps it. The effectful stage is
 * `./escalationStage.test.ts`.
 */
import { describe, expect, it } from "vitest";

import type { EscalationHold } from "../../../monitor/escalationHolds.js";
import { judgeEscalation } from "../../../monitor/escalationStage.js";
import type { MonitorReading } from "../../../monitor/types.js";

const PRESSED = "2026-11-05T01:00:00.000Z";
const GB = 1_000_000_000;

const PENDING: EscalationHold = {
  base: "mon-fsev-97860",
  monitorId: "fseventsd-bloated",
  pressedIso: PRESSED,
  state: { kind: "pending" },
  stepId: "mon-fsev-97860",
};

const HOLDING: EscalationHold = { ...PENDING, state: { baseline: 3 * GB, kind: "holding", measuredIso: PRESSED } };

/** fseventsd read firing at `bytes`, under pid `key`. */
function firing({
  bytes,
  key = "97860",
  blindSpot,
}: {
  bytes: number;
  key?: string;
  blindSpot?: string;
}): MonitorReading {
  return {
    blindSpot,
    monitorId: "fseventsd-bloated",
    state: "firing",
    subjects: [{ footprintBytes: bytes, id: "fseventsd", key, label: "x GB" }],
  };
}

const CLEAR: MonitorReading = { monitorId: "fseventsd-bloated", state: "clear" };

describe("judgeEscalation", () => {
  it("keeps the hold when the pass did not read its monitor, or read it steered or unmeasurable", () => {
    expect(judgeEscalation({ hold: HOLDING, reading: undefined })).toEqual({ kind: "keep" });
    expect(
      judgeEscalation({
        hold: HOLDING,
        reading: { because: "a call is live", monitorId: "fseventsd-bloated", state: "unmeasurable" },
      }),
    ).toEqual({ kind: "keep" });
  });

  it("forgets the hold when the monitor reads clear", () => {
    expect(judgeEscalation({ hold: HOLDING, reading: CLEAR })).toEqual({
      kind: "forget",
      why: "the monitor reads clear",
    });
  });

  it("forgets the hold when a complete read no longer carries the subject, and keeps it on a partial one", () => {
    expect(judgeEscalation({ hold: HOLDING, reading: firing({ bytes: 9 * GB, key: "11111" }) })).toEqual({
      kind: "forget",
      why: "the subject is no longer read firing",
    });
    expect(
      judgeEscalation({
        hold: HOLDING,
        reading: firing({ blindSpot: "one source unread", bytes: 9 * GB, key: "11111" }),
      }),
    ).toEqual({
      kind: "keep",
    });
  });

  it("takes a pending hold's baseline from the first reading of its subject", () => {
    expect(judgeEscalation({ hold: PENDING, reading: firing({ bytes: 3 * GB }) })).toEqual({
      baseline: 3 * GB,
      kind: "measure",
    });
  });

  it("calls a holding hold worse only on a strictly worse reading", () => {
    expect(judgeEscalation({ hold: HOLDING, reading: firing({ bytes: 3 * GB }) })).toEqual({ kind: "keep" });
    expect(judgeEscalation({ hold: HOLDING, reading: firing({ bytes: 2.5 * GB }) })).toEqual({ kind: "keep" });
    expect(judgeEscalation({ hold: HOLDING, reading: firing({ bytes: 3 * GB + 1 }) })).toEqual({
      baseline: 3 * GB,
      kind: "worse",
      measure: 3 * GB + 1,
    });
  });
});
