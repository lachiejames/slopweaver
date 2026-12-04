/**
 * A Recovery chair's successor run, read as the look the press judges beside the pin. The `asked-owner` case is a
 * refused takeover's shape: started, then a question, with its card still running.
 */
import { describe, expect, it } from "vitest";

import { recoveryChairRunLookOf } from "../../../fleet/recoveryChairRun.js";
import type { RunEvent } from "../../../handover/ledger.js";

const AT = "2026-12-04T05:00:00.000Z";
const STARTED: RunEvent = { atIso: AT, branch: "main", docHash: "abc123", kind: "started" };
const ASKED: RunEvent = { atIso: AT, kind: "question", question: "takeover refused, what now?" };

describe("recoveryChairRunLookOf", () => {
  it("reads an empty journal as not started, never as the closed run the fold would call it", () => {
    expect(recoveryChairRunLookOf({ events: [] })).toEqual({ kind: "not-started" });
  });

  it("reads a started run as open, and one with an open question as having asked the owner", () => {
    expect(recoveryChairRunLookOf({ events: [STARTED] })).toEqual({ kind: "open" });
    expect(recoveryChairRunLookOf({ events: [STARTED, ASKED] })).toEqual({ kind: "asked-owner" });
  });

  it("reads an answered question as open again", () => {
    const answered: RunEvent = { answer: "carry on", atIso: AT, kind: "answered" };
    expect(recoveryChairRunLookOf({ events: [STARTED, ASKED, answered] })).toEqual({ kind: "open" });
  });

  it("reads an abandoned cycle as ended, its row still open", () => {
    const abandoned: RunEvent = { atIso: AT, kind: "abandoned", why: "takeover refused" };
    expect(recoveryChairRunLookOf({ events: [STARTED, abandoned] })).toEqual({ kind: "ended" });
  });

  it("reads a closed event in the current cycle, or with no cycle at all, as a closed row", () => {
    const closed: RunEvent = { atIso: AT, kind: "closed", residue: [], summary: "no pin" };
    expect(recoveryChairRunLookOf({ events: [STARTED, closed] })).toEqual({ kind: "row-closed" });
    expect(recoveryChairRunLookOf({ events: [closed] })).toEqual({ kind: "row-closed" });
  });

  it("reads a cycle started again after a close by the current cycle alone, never as the old close", () => {
    const closed: RunEvent = { atIso: AT, kind: "closed", residue: [], summary: "no pin" };
    const answered: RunEvent = { answer: "carry on", atIso: AT, kind: "answered" };
    expect(recoveryChairRunLookOf({ events: [STARTED, closed, STARTED] })).toEqual({ kind: "open" });
    expect(recoveryChairRunLookOf({ events: [STARTED, closed, STARTED, ASKED, answered] })).toEqual({ kind: "open" });
  });
});
