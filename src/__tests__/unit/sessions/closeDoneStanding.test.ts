/**
 * The done-chat sweep's plan over a seat whose row carries the owner's standing-session ruling
 * (`../../../sessions/closeDone.ts`): kept between the owner's turns whatever its run says, and parked or closed only
 * from its bound on. Pure — every input built inline.
 */
import { describe, expect, it } from "vitest";

import type { StandingSessionRuling } from "../../../handover/standingSession.js";
import { type CloseDonePlanItem, planCloseDone } from "../../../sessions/closeDone.js";
import { workspace } from "../cli/commands/session/closeDoneHarness.js";
import { always, never, noOpenRuns, RUN_CLOSED, row } from "./closeDonePlanFixtures.js";
import { NO_REVIEW, NOW } from "./dispatchFixtures.js";

/** A live standing-session ruling, bounded when `untilIso` is given. */
function standing({ untilIso }: { untilIso?: string }): StandingSessionRuling {
  return {
    anchor: "talk:standing",
    atIso: "2026-09-03T07:00:00.000Z",
    decidedIso: "2026-09-03T07:00:00.000Z",
    kind: "ruling",
    ruling: "keep that session open for me",
    standingSession: untilIso === undefined ? {} : { untilIso },
  };
}

describe("planCloseDone over a standing seat", () => {
  it("keeps an open run's seat whose row carries the owner's standing-session ruling, never parking it", () => {
    const plan = planCloseDone({
      askEvents: [],
      openRunsIn: noOpenRuns,
      evidenceFor: never,
      nowIso: NOW,
      ownWorkspaceId: undefined,
      reviewPostureFor: () => NO_REVIEW,
      rows: [row()],
      standingFor: () => standing({}),
      workspaces: [workspace()],
    });
    expect(plan).toEqual([{ kind: "kept", reason: "standing-session", row: row() }]);
  });

  it("keeps a standing seat until its bound and parks it from the bound on", () => {
    const plan = ({ untilIso }: { untilIso: string }): readonly CloseDonePlanItem[] =>
      planCloseDone({
        askEvents: [],
        openRunsIn: noOpenRuns,
        evidenceFor: never,
        nowIso: NOW,
        ownWorkspaceId: undefined,
        reviewPostureFor: () => NO_REVIEW,
        rows: [row()],
        standingFor: () => standing({ untilIso }),
        workspaces: [workspace()],
      });
    expect(plan({ untilIso: "2026-09-03T10:00:00.001Z" })).toEqual([
      { kind: "kept", reason: "standing-session", row: row() },
    ]);
    expect(plan({ untilIso: NOW })).toEqual([{ kind: "park-candidate", row: row(), workspace: workspace() }]);
  });

  it("keeps a standing seat whose run finished before the ruling — the owner rules a seat standing to keep talking to it", () => {
    const plan = planCloseDone({
      askEvents: [],
      openRunsIn: noOpenRuns,
      evidenceFor: always(RUN_CLOSED),
      nowIso: NOW,
      ownWorkspaceId: undefined,
      reviewPostureFor: () => NO_REVIEW,
      rows: [row()],
      standingFor: () => standing({}),
      workspaces: [workspace()],
    });
    expect(plan).toEqual([{ kind: "kept", reason: "standing-session", row: row() }]);
  });

  it("closes a done seat once its standing ruling's bound has passed", () => {
    const plan = planCloseDone({
      askEvents: [],
      openRunsIn: noOpenRuns,
      evidenceFor: always(RUN_CLOSED),
      nowIso: NOW,
      ownWorkspaceId: undefined,
      reviewPostureFor: () => NO_REVIEW,
      rows: [row()],
      standingFor: () => standing({ untilIso: NOW }),
      workspaces: [workspace()],
    });
    expect(plan).toEqual([{ evidence: RUN_CLOSED, kind: "candidate", row: row(), workspace: workspace() }]);
  });
});
