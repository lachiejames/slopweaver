/**
 * `automation edit` in `cli/manifests/automationEdit.ts` quotes its usage from the leaf the command prints, declares a
 * local-state write routed through no door, and is spread into the automation noun unchanged.
 */
import { describe, expect, it } from "vitest";

import { RECIPE_EDIT_USAGE } from "../../../../cli/commands/automation/editUsage.js";
import { automationManifest } from "../../../../cli/manifests/automation.js";
import { automationEditManifest } from "../../../../cli/manifests/automationEdit.js";

describe("automationEditManifest", () => {
  it("declares exactly the edit verb, quoting its usage from the leaf", () => {
    expect(Object.keys(automationEditManifest)).toEqual(["edit"]);
    expect(automationEditManifest["edit"]!.meta.usage).toBe(RECIPE_EDIT_USAGE);
  });

  it("declares a local-state write with no door, and is spread into the automation noun", () => {
    expect([
      automationEditManifest["edit"]!.meta.effect,
      automationEditManifest["edit"]!.meta.doorRouted,
      automationEditManifest["edit"]!.meta.dryParseSafe,
    ]).toEqual(["local-state", false, true]);
    expect(automationManifest["edit"]).toStrictEqual(automationEditManifest["edit"]);
  });
});
