/**
 * The help-truth tables' rows for `automation edit` — merged by `./allTables.ts` and swept by `../helpTruth.test.ts`,
 * whose header says what each table proves. Held apart from `./automationAndSweep.ts` so that file stays under its
 * file-size ceiling.
 */

import { parseEditArgs } from "../../../../cli/commands/automation/editArgs.js";
import { RECIPE_EDIT_FLAG_NAMES } from "../../../../cli/commands/automation/editUsage.js";
import { type HelpTruthSlice } from "./mergeSlices.js";
import { PROBE_HOME } from "./sharedProbes.js";

/** The row every probe edits; an edit naming no row is refused by construction. */
const ROW = "acme-digest";

const guarded: NonNullable<HelpTruthSlice["guarded"]> = {
  "automation edit": RECIPE_EDIT_FLAG_NAMES,
};

// Every probe carries the row and one change: an edit asking for none is refused by construction, and an anchor
// rides only with the change it anchors.
const probes: NonNullable<HelpTruthSlice["probes"]> = {
  "automation edit": {
    "--approve-channel": [ROW, "--approve-channel", "C0TEAM", "--run-slug", "approve-it"],
    "--clear-hold": [ROW, "--clear-hold", "--run-slug", "lift-it"],
    "--dm-channel": [ROW, "--clear-hold", "--dm-channel", "D0OWNER", "--ts", "1765270800.000100"],
    "--dry-run": [ROW, "--set", "params.a=1", "--dry-run"],
    "--home": [ROW, "--set", "params.a=1", "--home", "/tmp"],
    "--revoke-channel": [ROW, "--revoke-channel", "C0TEAM"],
    "--run-slug": [ROW, "--clear-hold", "--run-slug", "lift-it"],
    "--set": [ROW, "--set", "params.a=1", "--set", 'cadence="0 9 * * *"'],
    "--ts": [ROW, "--clear-hold", "--dm-channel", "D0OWNER", "--ts", "1765270800.000100"],
    "--unset": [ROW, "--unset", "params.a", "--unset", "params.b"],
  },
};

const parsers: NonNullable<HelpTruthSlice["parsers"]> = {
  "automation edit": ({ fragment }) =>
    parseEditArgs({ defaultHome: PROBE_HOME, rest: [...fragment] }).mapErr((error) => [error.message]),
};

/** The rows for `automation edit`. */
export const automationEditSlice: HelpTruthSlice = { guarded, probes, parsers };
