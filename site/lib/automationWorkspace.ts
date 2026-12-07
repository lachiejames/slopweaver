/**
 * Which context an automation is drawn in: the workspace its definition states, read through the one placement rule
 * every console page shares (`./workspacePlacementContext.ts`), so an automation that states none is drawn in `self`
 * marked as a finding, exactly as an unplaced Queue card is, and never in both.
 *
 * A definition's `workspace` is the only evidence read. Its kind, its argv and the verb it runs say what the
 * automation DOES, not what it is FOR, and reading them would be the keyword inference the placement rules refuse.
 * Pure.
 */
import type { WorkContext } from "./workContext";
import type { Workspace, WorkspacePlacement } from "./workspacePlacementBasis";
import { type ContextTally, contextTally, shownInContext } from "./workspacePlacementContext";

/**
 * The placement an automation's stated workspace makes.
 *
 * @returns placed in the workspace it states, or unplaced when it states none
 */
export function automationPlacement({ workspace }: { workspace: Workspace | undefined }): WorkspacePlacement {
  if (workspace === undefined) {
    return { kind: "unplaced", why: "its definition states no workspace" };
  }
  return { by: [{ source: "stated", value: workspace, workspace }], kind: "placed", workspace };
}

/**
 * The automations one context draws, each with its placement, and the tally its notes print.
 *
 * @param automations every automation the page read, in both contexts
 * @param context the context the owner is on
 * @returns the ones this context shows, in the order given, and the tally of both contexts
 */
export function automationsInContext<Row extends { readonly workspace: Workspace | undefined }>({
  automations,
  context,
}: {
  automations: readonly Row[];
  context: WorkContext;
}): {
  readonly shown: readonly { readonly row: Row; readonly placement: WorkspacePlacement }[];
  readonly tally: ContextTally;
} {
  const placed = automations.map((row) => ({ placement: automationPlacement({ workspace: row.workspace }), row }));
  return {
    shown: placed.filter(({ placement }) => shownInContext({ context, placement })),
    tally: contextTally({ context, placements: placed.map(({ placement }) => placement) }),
  };
}
