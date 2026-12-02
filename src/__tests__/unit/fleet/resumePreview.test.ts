/**
 * The dry run's values: how a seat is named, how a name picks one, how a preview narrows to it, and the lines it
 * prints. Pure — every case builds a preview by hand.
 */
import { describe, expect, it } from "vitest";

import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import {
  chooseResumeSeat,
  type FleetResumePreview,
  type FleetResumePreviewSeat,
  narrowPreview,
  PREVIEW_LIMITATIONS,
  renderResumePreview,
  workerIdentity,
} from "../../../fleet/resumePreview.js";

/** One tab as cmux lists it. */
function tab({ id }: { id: string }): CmuxWorkspaceSummary {
  return {
    currentDirectory: `/w/${id}`,
    description: undefined,
    latestConversationMessage: undefined,
    latestSubmittedAtIso: undefined,
    latestSubmittedMessage: undefined,
    pinned: false,
    selected: false,
    title: id,
    windowId: "window:1",
    workspaceId: id,
    workspaceRef: `workspace:${id}`,
  };
}

const CHAIR: FleetResumePreviewSeat = {
  action: { caughtUp: false, kind: "standing" },
  key: { kind: "supervisor", sessionId: "chair-session" },
  label: "supervisor",
  priority: "chair",
  selectors: ["supervisor"],
  title: "Supervisor",
};

const WALLED: FleetResumePreviewSeat = {
  action: { kind: "relaunch-walled", model: "opus", sessionId: "s-walled", wall: { kind: "logged-out" } },
  key: { kind: "cmux", workspaceId: "7", workspaceRef: "workspace:7" },
  label: "workspace:7",
  priority: "p1",
  selectors: ["acme-billing", "workspace:7"],
  title: "acme-billing",
};

const LOOPING: FleetResumePreviewSeat = {
  action: {
    investigation: "ask-supervisor",
    kind: "hold",
    refusal: { code: "CRASH_LOOP", message: "relaunched 3 times", workspaceRef: "workspace:9" },
  },
  key: { kind: "cmux", workspaceId: "9", workspaceRef: "workspace:9" },
  label: "workspace:9",
  priority: "p2",
  selectors: ["acme-billing", "workspace:9"],
  title: "acme-billing",
};

/** A whole-fleet preview with the chair standing, two workers on one board row, a bare shell and a note. */
function wholePreview(): FleetResumePreview {
  return {
    bareShells: [{ why: "no saved session", workspaceRef: "workspace:11" }],
    chair: CHAIR,
    chairStands: true,
    console: { kind: "serving", port: 4321 },
    limitations: PREVIEW_LIMITATIONS,
    notes: ["workspace:12\truns vim — left alone"],
    passRefusals: [],
    readAtIso: "2026-12-03T01:00:00.000Z",
    schemaVersion: 1,
    selection: { kind: "all" },
    workers: [WALLED, LOOPING],
  };
}

describe("workerIdentity", () => {
  it("names a cmux worker by its board slug and its exact ref, keyed by id and ref", () => {
    expect(
      workerIdentity({ target: { kind: "cmux", priority: "p1", title: "acme-billing", workspace: tab({ id: "7" }) } }),
    ).toEqual({
      key: { kind: "cmux", workspaceId: "7", workspaceRef: "workspace:7" },
      label: "workspace:7",
      selectors: ["acme-billing", "workspace:7"],
    });
  });

  it("names a cmux worker no doc pairs to by its ref alone", () => {
    const target = { kind: "cmux", priority: "unassigned", title: "workspace:3", workspace: tab({ id: "3" }) } as const;
    expect(workerIdentity({ target }).selectors).toEqual(["workspace:3"]);
  });

  it("names an app worker by its slug, keyed by session and slug", () => {
    const target = {
      kind: "app",
      model: "opus",
      priority: "p2",
      role: "worker",
      sessionId: "app-1",
      slug: "ABC-1",
      title: "ABC-1",
    } as const;
    expect(workerIdentity({ target })).toEqual({
      key: { kind: "app", sessionId: "app-1", slug: "ABC-1" },
      label: "app:app-1",
      selectors: ["ABC-1"],
    });
  });
});

describe("chooseResumeSeat", () => {
  it("picks the chair by `supervisor`", () => {
    expect(chooseResumeSeat({ name: "supervisor", preview: wholePreview() })).toEqual({
      kind: "selected",
      seat: CHAIR,
    });
  });

  it("picks one worker by its exact ref", () => {
    expect(chooseResumeSeat({ name: "workspace:9", preview: wholePreview() })).toEqual({
      kind: "selected",
      seat: LOOPING,
    });
  });

  it("refuses a slug two seats share, listing each with the ref to name instead", () => {
    expect(chooseResumeSeat({ name: "acme-billing", preview: wholePreview() })).toEqual({
      kind: "ambiguous",
      matches: ["acme-billing or workspace:7 (workspace:7)", "acme-billing or workspace:9 (workspace:9)"],
    });
  });

  it("refuses a name that matches nothing, listing every seat that could have been named", () => {
    expect(chooseResumeSeat({ name: "workspace:11", preview: wholePreview() })).toEqual({
      available: [
        "supervisor (supervisor)",
        "acme-billing or workspace:7 (workspace:7)",
        "acme-billing or workspace:9 (workspace:9)",
      ],
      kind: "not-found",
    });
  });

  it("finds nothing at all in a preview with no seat", () => {
    const empty = { ...wholePreview(), chair: undefined, workers: [] };
    expect(chooseResumeSeat({ name: "supervisor", preview: empty })).toEqual({ available: [], kind: "not-found" });
  });
});

describe("narrowPreview", () => {
  it("keeps one worker alone, and drops the console, the chair, the bare shells and the notes", () => {
    const narrowed = narrowPreview({ name: "workspace:7", preview: wholePreview(), seat: WALLED });
    expect(narrowed).toEqual({
      ...wholePreview(),
      bareShells: [],
      chair: undefined,
      console: undefined,
      notes: [],
      passRefusals: [],
      selection: { kind: "seat", name: "workspace:7" },
      workers: [WALLED],
    });
  });

  it("keeps the chair alone when the chair is named", () => {
    const narrowed = narrowPreview({ name: "supervisor", preview: wholePreview(), seat: CHAIR });
    expect([narrowed.chair, narrowed.workers]).toEqual([CHAIR, []]);
  });

  it("asks no supervisor about a looping worker named alone", () => {
    const narrowed = narrowPreview({ name: "workspace:9", preview: wholePreview(), seat: LOOPING });
    expect(narrowed.workers[0]!.action).toEqual({ ...LOOPING.action, investigation: "one-seat" });
  });
});

describe("renderResumePreview", () => {
  it("prints the whole forecast in the pass's own order, ending with what it cannot know", () => {
    expect(renderResumePreview({ preview: wholePreview() })).toEqual([
      "preview\tread at 2026-12-03T01:00:00.000Z; nothing was acted on and no journal line was written",
      "console\talready serving on :4321",
      "supervisor\tstands — would be asked to catch up, and waited on after the workers",
      "workspace:7\tp1 acme-billing — would relaunch through its wall (signed out) on session s-walled, model opus",
      "workspace:9\tp2 acme-billing — would hold CRASH_LOOP — relaunched 3 times; the standing supervisor would be asked to find the cause",
      "workspace:11\tbare shell, not typed into — no saved session; would be named to the standing supervisor",
      "workspace:12\truns vim — left alone",
      ...PREVIEW_LIMITATIONS.map((limitation) => `limit\t${limitation}`),
    ]);
  });

  it("prints a pass refusal as one, and an app seat's exact spawn line", () => {
    const app: FleetResumePreviewSeat = {
      action: { argv: ["cmux", "spawn", "ABC-1", "--harness", "app"], kind: "resume-app", lifecycle: "absent" },
      key: { kind: "app", sessionId: "app-1", slug: "ABC-1" },
      label: "app:app-1",
      priority: "p3",
      selectors: ["ABC-1"],
      title: "ABC-1",
    };
    const preview: FleetResumePreview = {
      ...wholePreview(),
      bareShells: [],
      chair: undefined,
      chairStands: false,
      console: { detail: "not inside a checkout", kind: "refuse" },
      limitations: [],
      notes: [],
      passRefusals: [{ code: "NO_CHAIR_PIN", message: "no supervisor pin is recorded under this home" }],
      workers: [app],
    };
    expect(renderResumePreview({ preview })).toEqual([
      "preview\tread at 2026-12-03T01:00:00.000Z; nothing was acted on and no journal line was written",
      "console\twould refuse CONSOLE_FAILED — not inside a checkout",
      "fleet\twould refuse NO_CHAIR_PIN — no supervisor pin is recorded under this home",
      "app:app-1\tp3 ABC-1 — is absent in the desktop app — would be resumed by: slopweaver cmux spawn ABC-1 --harness app",
    ]);
  });

  it("names a bare shell on the output alone when no supervisor stands", () => {
    const preview = { ...wholePreview(), chairStands: false, limitations: [], notes: [], workers: [] };
    expect(renderResumePreview({ preview }).at(-1)).toBe(
      "workspace:11\tbare shell, not typed into — no saved session; would be named on this output only: no supervisor stands to be told",
    );
  });
});
