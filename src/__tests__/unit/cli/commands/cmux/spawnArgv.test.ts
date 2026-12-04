/**
 * `resolveSpawnArgv` — every `cmux spawn` refusal that needs the argv alone. None of these reads the plan register,
 * so the unit sandbox, which has no store, answers each one as a usage error rather than the store's error.
 */
import { describe, expect, it } from "vitest";

import { resolveSpawnArgv } from "../../../../../cli/commands/cmux/spawnArgv.js";
import { EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { CHAIR_SUCCESSOR_LAUNCHER } from "../../../../../cmux/chairSuccessorLauncher.js";

/** Build an argv the router would hand the verb: `[node, cli, cmux, spawn, …rest]`. */
function spawnArgv({ rest }: { rest: readonly string[] }): readonly string[] {
  return ["node", "slopweaver", "cmux", "spawn", ...rest];
}

describe("resolveSpawnArgv", () => {
  it("refuses a missing slug, a missing --model, a bad --effort and a --timeout-seconds with no --wait", () => {
    const refusals = [
      [],
      ["a-doc"],
      ["a-doc", "--model", "sonnet", "--effort", "nonsense"],
      ["a-doc", "--model", "sonnet", "--timeout-seconds", "10"],
    ].map((rest) => resolveSpawnArgv({ argv: spawnArgv({ rest }), launcher: undefined }));
    expect(refusals).toEqual([EXIT_USAGE, EXIT_USAGE, EXIT_USAGE, EXIT_USAGE]);
  });

  it("settles the slug, the model and the passed effort when every flag is well formed", () => {
    const settled = resolveSpawnArgv({
      argv: spawnArgv({ rest: ["a-doc", "--model", "sonnet", "--effort", "high"] }),
      launcher: undefined,
    });
    // A refusal is a number, whose destructured fields are undefined, so the equality below fails on one.
    const { argvPins, slug } = settled as Exclude<typeof settled, number>;
    expect({ argvPins, slug }).toEqual({ argvPins: { effort: "high", model: "sonnet" }, slug: "a-doc" });
  });

  it("refuses a typed --model fable, which can name no launcher, with the hatch closed", () => {
    expect(process.env["ALLOW_FABLE_OVERRIDE"]).toBeUndefined();
    const refused = resolveSpawnArgv({
      argv: spawnArgv({ rest: ["acme-chair", "--model", "fable"] }),
      launcher: undefined,
    });
    expect(refused).toBe(EXIT_USAGE);
  });

  it("lets the chair-successor launcher's --model fable through to the doc's role check", () => {
    const settled = resolveSpawnArgv({
      argv: spawnArgv({ rest: ["acme-chair", "--model", "fable"] }),
      launcher: CHAIR_SUCCESSOR_LAUNCHER,
    });
    const { argvPins, slug } = settled as Exclude<typeof settled, number>;
    expect({ argvPins, slug }).toEqual({ argvPins: { effort: undefined, model: "fable" }, slug: "acme-chair" });
  });

  it("never lifts the missing --model refusal for the launcher", () => {
    expect(resolveSpawnArgv({ argv: spawnArgv({ rest: ["acme-chair"] }), launcher: CHAIR_SUCCESSOR_LAUNCHER })).toBe(
      EXIT_USAGE,
    );
  });
});
