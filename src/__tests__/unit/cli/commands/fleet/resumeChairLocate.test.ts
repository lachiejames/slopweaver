/**
 * Which workspace a recovery pass keeps out of the workers, and which pin it resumes off: cmux's pinned supervisor
 * tab is only ever protection, never a chair. Which workspace the record locates, and the resume pass itself, are
 * `./resumeChair.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { cmuxPinVerdict, workerKeepOutTab } from "../../../../../cli/commands/fleet/resumeChair.js";
import type { ClaudeCmuxSupervisorPin } from "../../../../../sessions/supervisorPin.js";
import { UNUSED_SESSION, workspace } from "./fleetKit.js";

const PIN: ClaudeCmuxSupervisorPin = {
  session: { host: "claude-code", id: UNUSED_SESSION },
  pinnedAtIso: "2026-10-04T05:00:00.000Z",
  workspaceId: "chair-id",
  workspaceRef: "workspace:chair-id",
};

describe("workerKeepOutTab", () => {
  it("keeps cmux's pinned supervisor tab out of the workers when no pin is recorded — protection, not a chair", () => {
    const tab = { ...workspace({ id: "renumbered", pinned: true }), title: "/slopweaver:supervisor" };
    expect(workerKeepOutTab({ pin: undefined, workspaces: [workspace({ id: "other" }), tab] })!.workspaceId).toBe(
      "renumbered",
    );
  });

  it("keeps the recorded workspace out ahead of a pinned supervisor tab", () => {
    const tab = { ...workspace({ id: "renumbered", pinned: true }), title: "/slopweaver:supervisor" };
    expect(workerKeepOutTab({ pin: PIN, workspaces: [tab, workspace({ id: "chair-id" })] })!.workspaceId).toBe(
      "chair-id",
    );
  });

  it("keeps nothing out with no pin and no pinned supervisor tab", () => {
    expect(workerKeepOutTab({ pin: undefined, workspaces: [workspace({ id: "other" })] })).toBe(undefined);
  });
});

describe("cmuxPinVerdict", () => {
  it("says there is no chair to resume when no record exists", () => {
    expect(cmuxPinVerdict({ disposition: { kind: "absent" } })).toStrictEqual({
      kind: "refused",
      refusal: {
        code: "NO_CHAIR_PIN",
        message: "no supervisor pin is recorded under this home, so there is no chair to resume",
      },
    });
  });

  it("refuses an unreadable record rather than taking it for any chair", () => {
    expect(cmuxPinVerdict({ disposition: { kind: "unreadable", named: [], why: "not JSON" } })).toStrictEqual({
      kind: "refused",
      refusal: {
        code: "NO_CHAIR_PIN",
        message: "the supervisor pin did not read (not JSON), so no chair was resumed off it",
      },
    });
  });

  it("hands back the recorded Claude cmux pin itself", () => {
    expect(cmuxPinVerdict({ disposition: { kind: "pin", record: PIN } })).toStrictEqual({ kind: "pin", pin: PIN });
  });
});
