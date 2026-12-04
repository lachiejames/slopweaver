/* The Fleet page's no-supervisor band: which arm fires off one `session watch` reading, and how its pin field reads. */
import { describe, expect, it } from "vitest";

import { readSeats, type Seat } from "../../components/live/readNow";
import { noSupervisorBandOf } from "../../lib/noSupervisorBand";

/** Where the band points, the same on every arm. */
const POINTER = "Press Recovery in the Slopweaver menu bar menu, or on its Sessions page, to open one.";

/** A seat row with this supervisor mark. */
const row = ({ manager }: { manager: boolean | undefined }): Seat => ({
  attentionKind: undefined,
  cwd: "/w",
  host: "claude",
  lastActivityAtIso: undefined,
  lastEventName: "agent.hook.Stop",
  manager,
  mapped: true,
  openedAtIso: undefined,
  quietMinutes: 1,
  sessionId: "S-1",
  sessionTitle: undefined,
  signal: "idle",
  title: "Synthetic seat",
  toolCalls: 0,
  workspaceId: "W1",
  workspaceRef: "workspace:1",
});

describe("noSupervisorBandOf", () => {
  it("says no supervisor holds the pin when there is no pin record, whatever the rows say", () => {
    expect([
      noSupervisorBandOf({ seats: { rows: [], supervisorPin: "absent" } }),
      noSupervisorBandOf({ seats: { rows: [row({ manager: false })], supervisorPin: "absent" } })!.arm,
    ]).toEqual([
      { arm: "no-pin-record", headline: "No supervisor holds the pin.", pointer: POINTER, why: "No pin record." },
      "no-pin-record",
    ]);
  });

  it("says the supervisor could not be confirmed when the pin record will not read", () => {
    expect(noSupervisorBandOf({ seats: { rows: [row({ manager: undefined })], supervisorPin: "unreadable" } })).toEqual(
      {
        arm: "pin-record-unreadable",
        headline: "The supervisor could not be confirmed.",
        pointer: POINTER,
        why: "Pin record unreadable.",
      },
    );
  });

  it("says the recorded chair was not seen when every row was told apart and none is it", () => {
    expect([
      noSupervisorBandOf({ seats: { rows: [row({ manager: false })], supervisorPin: "recorded" } }),
      noSupervisorBandOf({ seats: { rows: [], supervisorPin: "recorded" } })!.arm,
    ]).toEqual([
      {
        arm: "recorded-chair-not-seen",
        headline: "The supervisor could not be confirmed.",
        pointer: POINTER,
        why: "The recorded chair is not among the sessions this reading saw.",
      },
      "recorded-chair-not-seen",
    ]);
  });

  it("draws nothing when a row is the recorded chair, a row could not be told, or the reading predates the field", () => {
    expect([
      noSupervisorBandOf({ seats: { rows: [row({ manager: true })], supervisorPin: "recorded" } }),
      noSupervisorBandOf({
        seats: { rows: [row({ manager: false }), row({ manager: undefined })], supervisorPin: "recorded" },
      }),
      noSupervisorBandOf({ seats: { rows: [row({ manager: false })], supervisorPin: undefined } }),
    ]).toEqual([undefined, undefined, undefined]);
  });
});

describe("readSeats, the supervisor pin reading", () => {
  /** A watch report with this top-level pin field, or none. */
  const report = (extra: Record<string, unknown>) => ({
    diagnostics: [],
    observedAtIso: "2026-10-08T09:00:00.000Z",
    rows: [],
    suppressed: 0,
    suppressedOldestQuietMinutes: null,
    ...extra,
  });

  it("carries each of the verb's three words and reads a report from before the field as not read", () => {
    expect([
      readSeats(report({ supervisorPin: "recorded" }))!.supervisorPin,
      readSeats(report({ supervisorPin: "absent" }))!.supervisorPin,
      readSeats(report({ supervisorPin: "unreadable" }))!.supervisorPin,
      readSeats(report({}))!.supervisorPin,
    ]).toEqual(["recorded", "absent", "unreadable", undefined]);
  });

  it("refuses the whole reading when the field is present and not one of the verb's words", () => {
    expect([
      readSeats(report({ supervisorPin: null })),
      readSeats(report({ supervisorPin: "pin" })),
      readSeats(report({ supervisorPin: 1 })),
    ]).toEqual([undefined, undefined, undefined]);
  });
});
