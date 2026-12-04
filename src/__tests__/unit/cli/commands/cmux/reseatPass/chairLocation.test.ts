/**
 * A workspace the supervisor pin record LOCATES, running a session the record does not name, is never reseated: not as
 * a worker, which would stop what may be the chair after a `/clear` on a worker's model, and not as the chair, which
 * would hand the chair's model and template to a session the record does not name. The refusal names the re-record.
 */
import { describe, expect, it } from "vitest";

import { reseatWorkspace } from "../../../../../../cli/commands/cmux/reseatPass.js";
import { CHAIR_ID, LOGGED_OUT, SEAT_ID, workspace } from "./fixtures.js";
import { world } from "./harness.js";

describe("a reseat of the workspace the record locates the chair in", () => {
  it("stops and types nothing when the live session there is not the recorded one, naming the re-record", async () => {
    const journal: string[] = [];
    const { client, deps } = world({ journal, screens: new Map([["ws-seat", LOGGED_OUT]]) });

    const outcome = await reseatWorkspace({
      deps: { ...deps, chairSessionId: CHAIR_ID, chairUnresolved: undefined, chairWorkspaceId: "ws-seat", client },
      wall: { kind: "logged-out" },
      workspace: workspace({ id: "ws-seat", ref: "workspace:4" }),
    });

    expect(journal).toEqual([]);
    expect(outcome).toEqual({
      error: {
        code: "CHAIR_LOCATION_UNRECORDED_SESSION",
        message: `the supervisor pin record locates the chair in workspace:4 as session ${CHAIR_ID}, and the live session there is ${SEAT_ID}, so it is neither reseated as a worker nor handed the chair's model — nothing was stopped or typed; if ${SEAT_ID} is the chair after a /clear or a forked resume, run \`slopweaver cmux pin\` from workspace:4 to re-record it, then reseat again`,
      },
      kind: "refused",
      workspaceRef: "workspace:4",
    });
  });
});
