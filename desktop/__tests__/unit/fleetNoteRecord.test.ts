/**
 * The floating note's record: a note coming up is one `raised` line, one going is one `taken-down` line naming why,
 * a different step's note replacing it is both, and the same note redrawn records nothing.
 */
import { describe, expect, it } from "vitest";

import { desktopEventLogLine } from "../../src/desktopEventLog";
import type { FleetHandStep } from "../../src/fleetHealth";
import { type FleetNoteShown, fleetNoteEvents, fleetNoteShownOf } from "../../src/fleetNoteRecord";

const atMs = Date.parse("2026-12-03T22:15:00.000Z");
const signIn: FleetNoteShown = { action: "claude-signin", label: "Sign in", stepId: "signin:plan-two" };
const openCmux: FleetNoteShown = { action: "open-cmux", label: "Open cmux", stepId: "open-cmux" };

describe("fleetNoteShownOf", () => {
  it("names the step's id, action and label, and never its note body", () => {
    const step: FleetHandStep = {
      action: { alias: "plan-two", email: "owner@acme.example", kind: "claude-signin" },
      id: "signin:plan-two",
      label: "Sign in",
      note: "plan-two needs owner@acme.example signed in again.",
    };
    expect(fleetNoteShownOf({ step })).toEqual(signIn);
  });
});

describe("fleetNoteEvents", () => {
  it("records a note coming up as one raised line", () => {
    expect(fleetNoteEvents({ atMs, before: undefined, next: { shown: signIn } })).toEqual([
      {
        action: "claude-signin",
        atIso: "2026-12-03T22:15:00.000Z",
        kind: "fleet-note",
        label: "Sign in",
        outcome: "raised",
        stepId: "signin:plan-two",
        why: null,
      },
    ]);
  });

  it.each(["cleared", "dismissed", "held", "closed"] as const)("records a note going as taken-down, %s", (hidden) => {
    expect(fleetNoteEvents({ atMs, before: signIn, next: { hidden } })).toEqual([
      {
        action: "claude-signin",
        atIso: "2026-12-03T22:15:00.000Z",
        kind: "fleet-note",
        label: "Sign in",
        outcome: "taken-down",
        stepId: "signin:plan-two",
        why: hidden,
      },
    ]);
  });

  it("records a different step's note as the old one replaced, then the new one raised, at one instant", () => {
    const lines = fleetNoteEvents({ atMs, before: signIn, next: { shown: openCmux } });
    expect(lines.map((line) => [line.stepId, line.outcome, line.why, line.atIso])).toEqual([
      ["signin:plan-two", "taken-down", "replaced", "2026-12-03T22:15:00.000Z"],
      ["open-cmux", "raised", null, "2026-12-03T22:15:00.000Z"],
    ]);
  });

  it("records nothing when the same step's note is redrawn with a changed action and label", () => {
    const changed: FleetNoteShown = { action: "resume", label: "Start recovery again", stepId: signIn.stepId };
    expect(fleetNoteEvents({ atMs, before: signIn, next: { shown: changed } })).toEqual([]);
  });

  it("records nothing when no note was up and none comes up", () => {
    expect(fleetNoteEvents({ atMs, before: undefined, next: { hidden: "closed" } })).toEqual([]);
  });

  it("appends as one fleet-note line of the shell's event log", () => {
    const [line] = fleetNoteEvents({ atMs, before: openCmux, next: { hidden: "closed" } });
    expect(desktopEventLogLine({ entry: line! })).toBe(
      '{"action":"open-cmux","atIso":"2026-12-03T22:15:00.000Z","kind":"fleet-note","label":"Open cmux",' +
        '"outcome":"taken-down","stepId":"open-cmux","why":"closed"}\n',
    );
  });
});
