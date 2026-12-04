/**
 * The workspace a `slopweaver cmux pin` is aimed at, and the stale flags it clears.
 *
 * cmux's `pinned` flag is DISPLAY: the supervisor is the session the pin record names
 * (`../supervisor/authority.ts`). Measured, cmux has no single-pin invariant — `workspace.action {action: "pin", …}`
 * on a second workspace left BOTH reading `pinned: true` — and it restores a flag on relaunch with no chair behind
 * it. So a flag elsewhere never refuses a pin and never names a holder; once the record is durable, the pin verb,
 * under the supervisor-pin lock, takes any OTHER flag down so the sidebar shows one chair again.
 */
import { err, ok, type Result } from "../lib/result.js";

import type { CmuxWorkspaceSummary } from "./client.js";

/**
 * Why a pin was refused: the target is not among the workspaces cmux lists — so there is nothing live to pin and no
 * ref to record it under.
 *
 * @internal — no caller outside this module needs the shape by name; callers branch on `.code` and print
 * `.message`.
 */
export type PinRefusal = {
  readonly code: "WORKSPACE_NOT_LISTED";
  readonly message: string;
  readonly workspaceId: string;
};

/** How a {@link PinRefusal} is raised — the factory the real code calls, so a test built the same way catches a drift. */
export const PinRefusals = {
  workspaceNotListed: ({ workspaceId }: { workspaceId: string }): PinRefusal => ({
    code: "WORKSPACE_NOT_LISTED",
    message: `${workspaceId} is not among the workspaces cmux lists, so there is nothing live to pin — run slopweaver cmux list and name one it shows`,
    workspaceId,
  }),
} as const;

/**
 * The listed workspace a pin is aimed at, refused when cmux does not list it: the pin is recorded under that
 * workspace's own ref, and a workspace cmux cannot see has none.
 *
 * @param workspaces every live workspace, as `cmux list` already reads them
 * @param targetWorkspaceId the workspace about to be pinned
 * @returns the target's own listing, or the `WORKSPACE_NOT_LISTED` refusal
 */
export function listedPinTarget({
  workspaces,
  targetWorkspaceId,
}: {
  workspaces: readonly CmuxWorkspaceSummary[];
  targetWorkspaceId: string;
}): Result<CmuxWorkspaceSummary, PinRefusal> {
  const listed = workspaces.find((workspace) => workspace.workspaceId === targetWorkspaceId);
  if (listed === undefined) {
    return err(PinRefusals.workspaceNotListed({ workspaceId: targetWorkspaceId }));
  }
  return ok(listed);
}

/**
 * Every OTHER workspace cmux shows pinned: flags the record does not stand behind once it names the target's session.
 *
 * @param workspaces every live workspace, as `cmux list` already reads them
 * @param targetWorkspaceId the workspace the record now locates the supervisor in
 * @returns the pinned workspaces that are not the target, in listing order
 */
export function stalePinnedElsewhere({
  workspaces,
  targetWorkspaceId,
}: {
  workspaces: readonly CmuxWorkspaceSummary[];
  targetWorkspaceId: string;
}): readonly CmuxWorkspaceSummary[] {
  return workspaces.filter((workspace) => workspace.pinned && workspace.workspaceId !== targetWorkspaceId);
}
