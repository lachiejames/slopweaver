/**
 * The recorded locator's parse edge: a harness-named locator parses as itself, and a cmux-workspace one — cmux's own
 * field names, no harness — becomes the cmux arm, field for field, its workspace the session and its surface the
 * endpoint. Pure: literals in, values out.
 */
import { describe, expect, it } from "vitest";

import {
  cmuxWorkspaceSessionRefSchema,
  freshSessionRefFromCmuxWorkspace,
  freshVisibleSessionRefSchema,
} from "../../../../live/turn/sessionRefSchema.js";

const WORKSPACE = {
  host: "codex",
  surfaceId: "id-surface-2",
  surfaceRef: "surface:2",
  workspaceId: "id-workspace-2",
  workspaceRef: "workspace:2",
} as const;

describe("freshSessionRefFromCmuxWorkspace", () => {
  it("reads the workspace as the session and its surface as the endpoint, on cmux", () => {
    expect(freshSessionRefFromCmuxWorkspace({ workspace: { ...WORKSPACE, cwd: "/acme/tree-2" } })).toStrictEqual({
      cwd: "/acme/tree-2",
      endpointHandle: "surface:2",
      endpointId: "id-surface-2",
      handle: "workspace:2",
      harness: "cmux",
      host: "codex",
      sessionId: "id-workspace-2",
    });
  });

  it("adds no optional field the workspace did not carry", () => {
    expect(Object.keys(freshSessionRefFromCmuxWorkspace({ workspace: WORKSPACE })).toSorted()).toEqual([
      "endpointHandle",
      "endpointId",
      "handle",
      "harness",
      "host",
      "sessionId",
    ]);
  });
});

describe("the two locator schemas", () => {
  it("refuses a harness-named locator's fields in the cmux-workspace shape, and the reverse", () => {
    const named = freshSessionRefFromCmuxWorkspace({ workspace: WORKSPACE });
    expect(freshVisibleSessionRefSchema.safeParse(named).success).toBe(true);
    expect(cmuxWorkspaceSessionRefSchema.safeParse(named).success).toBe(false);
    expect(cmuxWorkspaceSessionRefSchema.safeParse(WORKSPACE).success).toBe(true);
    expect(freshVisibleSessionRefSchema.safeParse(WORKSPACE).success).toBe(false);
  });
});
