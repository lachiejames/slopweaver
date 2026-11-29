/**
 * Whether a row really runs the target its id names — the read the registration plan makes before it trusts what the
 * definition store holds.
 */
import { describe, expect, it } from "vitest";

import type { RecipeDefinition } from "../../../../live/automation/definition.js";
import { buildResyncPolicies, type ResyncPolicy } from "../../../../live/resync/policy.js";
import { resyncDefinitionFor, rowRunsTarget } from "../../../../live/resync/registrationPlan.js";

/** Four hours, spelled as a literal so nothing beside these cases runs at load. */
const FOUR_HOURS = 14_400_000;

const policiesFor = ({ platforms }: { platforms: readonly string[] }): readonly ResyncPolicy[] =>
  buildResyncPolicies({
    atlases: platforms.map((platform) => ({
      platform,
      resyncCommand: `slopweaver atlas ${platform} sync`,
      seated: true,
      windowMs: FOUR_HOURS,
    })),
    corpus: [],
  }).policies;

describe("rowRunsTarget", () => {
  it("accepts a row whose argv is the one this build derives for that target", () => {
    const policy = policiesFor({ platforms: ["airtable"] })[0]!;
    expect(rowRunsTarget({ definition: resyncDefinitionFor({ policy }), policy })).toBe(true);
  });

  it("refuses a row named for one target whose argv runs ANOTHER", () => {
    const policies = policiesFor({ platforms: ["airtable", "clerk"] });
    // Counterexample: `resync-atlas-airtable.json` running `--atlas clerk` made the
    // freshness page report Airtable as current on the strength of the filename alone.
    const imposter: RecipeDefinition = {
      ...resyncDefinitionFor({ policy: policies[0]! }),
      params: { argv: ["recipe", "resync", "--atlas", "clerk"] },
    };
    expect(rowRunsTarget({ definition: imposter, policy: policies[0]! })).toBe(false);
  });

  it("refuses a row whose KIND this tick would never dispatch, however right its argv", () => {
    const policy = policiesFor({ platforms: ["airtable"] })[0]!;
    // Counterexample: `investigate` parses, so the row exists and looks scheduled, but
    // `automation run-due` reports it "not mine" and never runs it — a target unwatched behind a current page.
    const briefing: RecipeDefinition = { ...resyncDefinitionFor({ policy }), kind: "investigate" };
    expect(rowRunsTarget({ definition: briefing, policy })).toBe(false);
  });

  it("refuses a row the DISPATCHER would refuse, here an extra params key its strict schema rejects", () => {
    const policy = policiesFor({ platforms: ["airtable"] })[0]!;
    // Counterexample: `verbRunParamsSchema` is `.strict()`, so `planVerbRun` refuses and
    // `run-due` never dispatches — while the page read the target as current. Three passes each found a
    // different field deciding dispatch, which is why this now asks the planner rather than mirroring it.
    const base = resyncDefinitionFor({ policy });
    const extra: RecipeDefinition = { ...base, params: { ...base.params, note: "mine" } };
    expect(rowRunsTarget({ definition: extra, policy })).toBe(false);
  });

  it("refuses a row whose argv is missing or malformed", () => {
    const policy = policiesFor({ platforms: ["airtable"] })[0]!;
    const broken: RecipeDefinition = { ...resyncDefinitionFor({ policy }), params: {} };
    expect(rowRunsTarget({ definition: broken, policy })).toBe(false);
  });
});
