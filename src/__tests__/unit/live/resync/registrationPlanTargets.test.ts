/**
 * Whether a row really runs the target its id names, and which ids cannot be tied to one file named for them — the two
 * reads the registration plan makes before it trusts what the definition store holds.
 */
import { describe, expect, it } from "vitest";

import type { RecipeDefinition } from "../../../../live/automation/definition.js";
import { buildResyncPolicies, type ResyncPolicy } from "../../../../live/resync/policy.js";
import { aliasedRecipeIds, resyncDefinitionFor, rowRunsTarget } from "../../../../live/resync/registrationPlan.js";

const FOUR_HOURS = 4 * 60 * 60 * 1000;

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

describe("aliasedRecipeIds", () => {
  const rows = policiesFor({ platforms: ["airtable", "braze"] }).map((policy) => resyncDefinitionFor({ policy }));

  it("answers nothing when every row sits in the one file named for it", () => {
    expect(
      aliasedRecipeIds({
        definitionFiles: ["resync-atlas-airtable.json", "resync-atlas-braze.json"],
        definitions: rows,
      }),
    ).toEqual([]);
  });

  it("answers an id read from a misnamed file", () => {
    expect(
      aliasedRecipeIds({ definitionFiles: ["zz-copy.json", "resync-atlas-braze.json"], definitions: rows }),
    ).toEqual(["resync-atlas-airtable"]);
  });

  it("answers an id that turns up in two files, once", () => {
    expect(
      aliasedRecipeIds({
        definitionFiles: ["resync-atlas-airtable.json", "zz-copy.json"],
        definitions: [rows[0]!, rows[0]!],
      }),
    ).toEqual(["resync-atlas-airtable"]);
  });

  it("answers every id when the file list does not line up, rather than trusting a pairing it cannot read", () => {
    expect(aliasedRecipeIds({ definitionFiles: ["resync-atlas-airtable.json"], definitions: rows })).toEqual([
      "resync-atlas-airtable",
      "resync-atlas-braze",
    ]);
  });
});
