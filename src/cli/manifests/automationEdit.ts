/**
 * `automation edit`, spread into `automationManifest` in `./automation.ts` and held apart so that file stays under its
 * file-size ceiling. It writes ONE definition row in the store by one compare-and-set under the definition hold lock,
 * all under the home, so `local-state` with no door.
 */
import { RECIPE_EDIT_USAGE } from "../commands/automation/editUsage.js";
import { lazy, type VerbManifestEntry } from "../manifest.js";

export const automationEditManifest: Readonly<Record<string, VerbManifestEntry>> = {
  edit: lazy({
    load: () => import("../commands/automation/edit.js").then((m) => m.recipeEditCommand),
    meta: {
      createsWorkItem: false,
      diagnostic: false,
      doorRouted: false,
      // Its recipe id and at least one change are required, so a bare run prints usage and touches nothing.
      dryParseSafe: true,
      effect: "local-state",
      example: "slopweaver automation edit inbox-triage-daily --set 'cadence=\"0 9 * * 1-5\"' --dry-run",
      parseRejectIsIoFree: true,
      summary:
        "Edit ONE automation's definition row in the store, as its retired file could be edited by hand: `--set` and " +
        "`--unset` any field (params, cadence, destination…), `--approve-channel` or `--clear-hold` on the anchor of " +
        "the owner's word, `--revoke-channel`. The whole row is re-checked, the changed fields printed, then written " +
        "by one compare-and-set, never retried. `enabled` stays `automation enable|disable`'s",
      usage: RECIPE_EDIT_USAGE,
    },
  }),
};
