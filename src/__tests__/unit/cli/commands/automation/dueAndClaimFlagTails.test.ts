/**
 * The flag tails of `automation due` and `automation claim`: pure parsing, with no home and no clock.
 */
import { describe, expect, it } from "vitest";

import { productionRecipeClaimDeps } from "../../../../../cli/commands/automation/claim.js";
import { parseRecipeClaimArgs } from "../../../../../cli/commands/automation/claimArgs.js";
import { parseRecipeDueArgs } from "../../../../../cli/commands/automation/due.js";
import { RecipeCommandErrors } from "../../../../../cli/commands/automation/errors.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

describe("the flag tails", () => {
  it("defaults recipe due to the ambient home and no json", () => {
    const parsed = parseRecipeDueArgs({ defaultHome: "/tmp/example", rest: [] });
    expect(parsed.isOk()).toBe(true);
    expect(unwrap(parsed)).toEqual({ brief: false, home: "/tmp/example", json: false });
  });

  it("refuses a stamping release that quotes no claim id", () => {
    const parsed = parseRecipeClaimArgs({
      defaultHome: "/tmp/example",
      rest: ["knock-alerts", "--release", "--exit-code", "0"],
    });
    expect(unwrapErr(parsed)).toEqual(RecipeCommandErrors.settlingClaimIdMissing());
    expect(unwrapErr(parsed).message).toBe(
      "a release carrying --exit-code settles the firing, so it must quote the --claim-id it was given " +
        "when the row was claimed — without it a worker whose lease expired would settle its successor's",
    );
  });

  it("refuses a claim with no --by, because a claim nobody holds cannot be chased", () => {
    const parsed = parseRecipeClaimArgs({ defaultHome: "/tmp/example", rest: ["knock-alerts"] });
    expect(unwrapErr(parsed)).toEqual(RecipeCommandErrors.claimantMissing());
    expect(unwrapErr(parsed).message).toBe(
      "automation claim needs --by <who> — a claim nobody holds is a row nobody can be chased through",
    );
  });

  it("allows a release with no --by", () => {
    const parsed = parseRecipeClaimArgs({ defaultHome: "/tmp/example", rest: ["knock-alerts", "--release"] });
    expect(parsed.isOk()).toBe(true);
  });

  it("builds production deps whose clock reads a real instant", () => {
    expect(Number.isNaN(Date.parse(productionRecipeClaimDeps().now()))).toBe(false);
  });
});
