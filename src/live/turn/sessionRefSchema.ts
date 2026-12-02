/**
 * The parse edge of a recorded {@link FreshVisibleSessionRef} — shared by the dispatch record (`./dispatch.ts`) and
 * the review record (`./review.ts`), the two files that carry one.
 *
 * Two shapes are read. The harness-named one carries the harness's own vocabulary
 * (`sessionId`/`handle`/`endpointId`/`endpointHandle`). The cmux-workspace one is what a dispatch record at v3 or a
 * review record at v2 carries — cmux's own field names, no harness — and it is read as the cmux arm, field for
 * field, so a dispatch or review written in that shape is polled, reaped and closed on cmux. Nothing writes the
 * cmux-workspace shape.
 */
import { z } from "zod";

import { HARNESS_NAMES } from "../../sessionHarness/harnessName.js";
import type { CmuxWorkspaceSessionRef, FreshVisibleSessionRef } from "./tier.js";

/** The harness-named recorded locator: the harness named, its own vocabulary. */
export const freshVisibleSessionRefSchema = z
  .object({
    cwd: z.string().min(1).optional(),
    endpointHandle: z.string().min(1),
    endpointId: z.string().min(1),
    handle: z.string().min(1),
    harness: z.enum(HARNESS_NAMES),
    host: z.enum(["claude-code", "codex"]),
    sessionId: z.string().min(1),
    sessionName: z.string().min(1).optional(),
  })
  .strict() satisfies z.ZodType<FreshVisibleSessionRef>;

/** The cmux-workspace recorded locator: a cmux workspace in cmux's own field names, no harness recorded. */
export const cmuxWorkspaceSessionRefSchema = z
  .object({
    cwd: z.string().min(1).optional(),
    host: z.enum(["claude-code", "codex"]),
    sessionName: z.string().min(1).optional(),
    surfaceId: z.string().min(1),
    surfaceRef: z.string().min(1),
    workspaceId: z.string().min(1),
    workspaceRef: z.string().min(1),
  })
  .strict() satisfies z.ZodType<CmuxWorkspaceSessionRef>;

/**
 * A cmux-workspace locator as the cmux arm of the harness-named one: the workspace is the session, its surface the
 * endpoint.
 *
 * @param workspace the parsed cmux-workspace locator
 * @returns the same session, its harness named
 */
export function freshSessionRefFromCmuxWorkspace({
  workspace,
}: {
  workspace: CmuxWorkspaceSessionRef;
}): FreshVisibleSessionRef {
  return {
    endpointHandle: workspace.surfaceRef,
    endpointId: workspace.surfaceId,
    handle: workspace.workspaceRef,
    harness: "cmux",
    host: workspace.host,
    sessionId: workspace.workspaceId,
    ...(workspace.cwd === undefined ? {} : { cwd: workspace.cwd }),
    ...(workspace.sessionName === undefined ? {} : { sessionName: workspace.sessionName }),
  };
}
