/**
 * The successor's cmux flag in a takeover: raised, then titled, and a failed title takes the flag back down so no tab
 * shows pinned for a move that failed. A plain fake client journalling each call, no socket.
 */
import { describe, expect, it } from "vitest";

import { seatCmuxFlag } from "../../../../../cli/commands/cmux/takeoverSteps.js";
import { CmuxErrors } from "../../../../../cmux/errors.js";
import { SUPERVISOR_WORKSPACE_TITLE } from "../../../../../cmux/supervisorWorkspace.js";
import { err, ok, unwrapErr } from "../../../../../lib/result.js";

/** A fake client whose rename and unpin answer as given, each call journalled into `calls`. */
function client({
  calls,
  renames,
  unpins,
}: {
  calls: string[];
  renames: boolean;
  unpins: boolean;
}): Parameters<typeof seatCmuxFlag>[0]["client"] {
  return {
    pinWorkspace: async ({ workspaceId }) => {
      calls.push(`pin ${workspaceId}`);
      return ok(undefined);
    },
    renameWorkspace: async ({ title, workspaceId }) => {
      calls.push(`rename ${workspaceId} ${title}`);
      return renames
        ? ok(undefined)
        : err(CmuxErrors.malformedReply({ detail: "no rename", method: "workspace.rename" }));
    },
    unpinWorkspace: async ({ workspaceId }) => {
      calls.push(`unpin ${workspaceId}`);
      return unpins
        ? ok(undefined)
        : err(CmuxErrors.malformedReply({ detail: "no unpin", method: "workspace.action" }));
    },
  };
}

describe("seatCmuxFlag", () => {
  it("pins and titles the workspace, unpinning nothing", async () => {
    const calls: string[] = [];
    const seated = await seatCmuxFlag({
      client: client({ calls, renames: true, unpins: true }),
      workspaceId: "ws-next",
    });

    expect(seated.isOk()).toBe(true);
    expect(calls).toEqual(["pin ws-next", `rename ws-next ${SUPERVISOR_WORKSPACE_TITLE}`]);
  });

  it("takes the flag it just raised back down when the title fails", async () => {
    const calls: string[] = [];
    const refused = unwrapErr(
      await seatCmuxFlag({ client: client({ calls, renames: false, unpins: true }), workspaceId: "ws-next" }),
    );

    expect(calls).toEqual(["pin ws-next", `rename ws-next ${SUPERVISOR_WORKSPACE_TITLE}`, "unpin ws-next"]);
    expect(refused).toContain("no rename");
  });

  it("still fails on the title when the flag would not come back down, after trying to take it down", async () => {
    const calls: string[] = [];
    const refused = unwrapErr(
      await seatCmuxFlag({ client: client({ calls, renames: false, unpins: false }), workspaceId: "ws-next" }),
    );

    expect(calls).toEqual(["pin ws-next", `rename ws-next ${SUPERVISOR_WORKSPACE_TITLE}`, "unpin ws-next"]);
    expect(refused).toContain("no rename");
  });
});
