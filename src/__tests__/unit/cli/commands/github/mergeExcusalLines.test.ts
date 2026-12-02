/**
 * The description-excused removals a `github merge` report prints: evidence above the findings, never a
 * finding itself, so it can change no verdict.
 */
import { describe, expect, it } from "vitest";
import { descriptionExcusalLines, mergeVerdict } from "../../../../../cli/commands/github/mergeCore.js";
import type { DescriptionExcusedDeletion, MergeFinding } from "../../../../../outbound/github/mergeGuard.js";

const FLEET_EXCUSAL: DescriptionExcusedDeletion = {
  alias: "fleet",
  deleted: 254,
  path: "src/cli/commands/fleet/resumeCold.ts",
};

const TALK_FINDING: MergeFinding = {
  detail: "293 line(s) removed from a path the description never names",
  kind: "unmentioned-deletion",
  subject: "src/cli/commands/talk/offerRun.ts",
};

describe("descriptionExcusalLines", () => {
  it("names the alias that excused each removal, quoted, with its removed-line count", () => {
    expect(descriptionExcusalLines({ excusals: [FLEET_EXCUSAL] })).toEqual([
      "description-excused deletions  (1)",
      '  named by "fleet": src/cli/commands/fleet/resumeCold.ts (-254)',
    ]);
  });

  it("prints nothing when nothing was excused", () => {
    expect(descriptionExcusalLines({ excusals: [] })).toEqual([]);
  });
});

describe("mergeVerdict with description excusals", () => {
  it("prints the excusals first on a clean verdict", () => {
    const verdict = mergeVerdict({
      acknowledge: [],
      acknowledgeAll: false,
      admin: false,
      descriptionExcusals: [FLEET_EXCUSAL],
      findings: [],
      reason: undefined,
    });
    expect(verdict.refused).toBe(false);
    expect(verdict.lines.slice(0, 3)).toEqual([
      "description-excused deletions  (1)",
      '  named by "fleet": src/cli/commands/fleet/resumeCold.ts (-254)',
      "clean: no findings against the measured diff, the base branch's history, or the orchestration board.",
    ]);
  });

  it("changes no verdict: the same finding refuses with or without an excusal beside it", () => {
    const refusedWith = [[], [FLEET_EXCUSAL]].map(
      (descriptionExcusals) =>
        mergeVerdict({
          acknowledge: [],
          acknowledgeAll: false,
          admin: false,
          descriptionExcusals,
          findings: [TALK_FINDING],
          reason: undefined,
        }).refused,
    );
    expect(refusedWith).toEqual([true, true]);
  });

  it("is not acknowledged away: --acknowledge-all still prints every excusal line", () => {
    const verdict = mergeVerdict({
      acknowledge: [],
      acknowledgeAll: true,
      admin: false,
      descriptionExcusals: [FLEET_EXCUSAL],
      findings: [TALK_FINDING],
      reason: "reviewed by hand",
    });
    expect(verdict.lines[1]).toBe('  named by "fleet": src/cli/commands/fleet/resumeCold.ts (-254)');
  });
});
