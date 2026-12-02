/**
 * How `fleet resume <seat>` narrows the preview to the seat a name picks, or refuses the name with every seat it could
 * have meant. Only the pure `narrowToSeat` is called: nothing here opens cmux, a store or a journal.
 */
import { describe, expect, it } from "vitest";

import { narrowToSeat } from "../../../../../cli/commands/fleet/resumeScoped.js";
import {
  type FleetResumePreview,
  type FleetResumePreviewSeat,
  PREVIEW_LIMITATIONS,
} from "../../../../../fleet/resumePreview.js";

const CHAIR: FleetResumePreviewSeat = {
  action: { caughtUp: true, kind: "standing" },
  key: { kind: "supervisor", sessionId: "chair-session" },
  label: "supervisor",
  priority: "chair",
  selectors: ["supervisor"],
  title: "Supervisor",
};

/** A cmux worker on board row `acme-billing` at `workspace:<id>`, resumed cold. */
function worker({ id }: { id: string }): FleetResumePreviewSeat {
  return {
    action: { kind: "resume-cold", model: "opus", sessionId: `s-${id}` },
    key: { kind: "cmux", workspaceId: id, workspaceRef: `workspace:${id}` },
    label: `workspace:${id}`,
    priority: "p1",
    selectors: ["acme-billing", `workspace:${id}`],
    title: "acme-billing",
  };
}

/** A whole-fleet preview with the chair and the given workers. */
function preview({ workers }: { workers: readonly FleetResumePreviewSeat[] }): FleetResumePreview {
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
    workers,
  };
}

describe("narrowToSeat", () => {
  it("keeps the whole preview, with no key, when no seat is named", () => {
    const whole = preview({ workers: [worker({ id: "7" })] });

    expect(narrowToSeat({ preview: whole, seat: undefined })).toEqual({
      key: undefined,
      kind: "chosen",
      preview: whole,
    });
  });

  it("narrows to the one seat a slug picks, carrying its stable workspace key", () => {
    const whole = preview({ workers: [worker({ id: "7" })] });

    const narrowed = narrowToSeat({ preview: whole, seat: "acme-billing" });

    expect(narrowed).toEqual({
      key: { kind: "cmux", workspaceId: "7", workspaceRef: "workspace:7" },
      kind: "chosen",
      preview: {
        ...whole,
        bareShells: [],
        chair: undefined,
        console: undefined,
        notes: [],
        selection: { kind: "seat", name: "acme-billing" },
        workers: [worker({ id: "7" })],
      },
    });
  });

  it("refuses a name that matches no seat, listing every seat that could have been named", () => {
    const narrowed = narrowToSeat({ preview: preview({ workers: [worker({ id: "7" })] }), seat: "acme-payroll" });

    expect(narrowed).toEqual({
      kind: "refused",
      lines: [
        "fleet resume: no resumable seat is named acme-payroll",
        "  supervisor (supervisor)",
        "  acme-billing or workspace:7 (workspace:7)",
      ],
    });
  });

  it("refuses a slug two seats share, listing both so one can be named by its ref", () => {
    const whole = preview({ workers: [worker({ id: "7" }), worker({ id: "9" })] });

    expect(narrowToSeat({ preview: whole, seat: "acme-billing" })).toEqual({
      kind: "refused",
      lines: [
        "fleet resume: acme-billing names more than one seat — name one by its workspace ref",
        "  acme-billing or workspace:7 (workspace:7)",
        "  acme-billing or workspace:9 (workspace:9)",
      ],
    });
  });
});
