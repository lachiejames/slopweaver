/**
 * The chair-successor launcher's two halves: a Fable pin passes the argv only for the launcher, and a launcher spawn
 * opens only a `role: supervisor` doc. Both, never either.
 */
import { describe, expect, it } from "vitest";

import {
  argvModelRefusal,
  CHAIR_SUCCESSOR_LAUNCHER,
  launcherDocRefusal,
} from "../../../cmux/chairSuccessorLauncher.js";
import { spawnModelRefusal } from "../../../cmux/modelPin.js";

const SLUG = "acme-chair";
const CLOSED: Readonly<Record<string, string | undefined>> = {};
const OPEN: Readonly<Record<string, string | undefined>> = { ALLOW_FABLE_OVERRIDE: "1" };

describe("argvModelRefusal", () => {
  it("refuses a Fable pin with no launcher and the hatch closed, exactly as the ordinary refusal does", () => {
    const refusal = argvModelRefusal({ env: CLOSED, launcher: undefined, model: "fable", slug: SLUG });
    expect(refusal).toBe(spawnModelRefusal({ env: CLOSED, model: "fable", slug: SLUG }));
    expect(refusal).toContain("ALLOW_FABLE_OVERRIDE=1 slopweaver cmux spawn acme-chair --model fable");
  });

  it("lets the launcher's Fable pin through with the hatch closed, for every Fable spelling", () => {
    const passed = ["fable", "fable[1m]", "claude-fable-5"].map((model) =>
      argvModelRefusal({ env: CLOSED, launcher: CHAIR_SUCCESSOR_LAUNCHER, model, slug: SLUG }),
    );
    expect(passed).toEqual([undefined, undefined, undefined]);
  });

  it("refuses a Fable pin carried by a look-alike marker, which is not the launcher's own value", () => {
    const counterfeit = { kind: "chair-successor-launcher" } as const;
    expect(argvModelRefusal({ env: CLOSED, launcher: counterfeit, model: "fable", slug: SLUG })).toBe(
      spawnModelRefusal({ env: CLOSED, model: "fable", slug: SLUG }),
    );
  });

  it("still admits a typed Fable pin through the open hatch", () => {
    expect(argvModelRefusal({ env: OPEN, launcher: undefined, model: "fable", slug: SLUG })).toBeUndefined();
  });

  it("never lifts the missing-model refusal for the launcher", () => {
    const refusals = [undefined, "  "].map((model) =>
      argvModelRefusal({ env: OPEN, launcher: CHAIR_SUCCESSOR_LAUNCHER, model, slug: SLUG }),
    );
    expect(refusals).toEqual([
      spawnModelRefusal({ env: OPEN, model: undefined, slug: SLUG }),
      spawnModelRefusal({ env: OPEN, model: "  ", slug: SLUG }),
    ]);
    expect(refusals[0]).toContain("--model is required");
  });

  it("passes a non-Fable pin either way", () => {
    const passed = [undefined, CHAIR_SUCCESSOR_LAUNCHER].map((launcher) =>
      argvModelRefusal({ env: CLOSED, launcher, model: "gpt-5.6-sol", slug: SLUG }),
    );
    expect(passed).toEqual([undefined, undefined]);
  });
});

describe("launcherDocRefusal", () => {
  it("opens a role: supervisor doc for the launcher", () => {
    expect(launcherDocRefusal({ launcher: CHAIR_SUCCESSOR_LAUNCHER, role: "supervisor", slug: SLUG })).toBeUndefined();
  });

  it("refuses every other role, and no role, for the launcher", () => {
    const refusals = (["bot", "scheduler", "session", undefined] as const).map((role) =>
      launcherDocRefusal({ launcher: CHAIR_SUCCESSOR_LAUNCHER, role, slug: SLUG }),
    );
    expect(refusals.map((refusal) => refusal?.split(". ")[0])).toEqual([
      "the chair-successor launcher seats a supervisor and nothing else, and acme-chair's doc is role: bot",
      "the chair-successor launcher seats a supervisor and nothing else, and acme-chair's doc is role: scheduler",
      "the chair-successor launcher seats a supervisor and nothing else, and acme-chair's doc is role: session",
      "the chair-successor launcher seats a supervisor and nothing else, and acme-chair's doc names no role",
    ]);
  });

  it("never refuses a spawn the launcher did not run, whatever its role", () => {
    const passed = (["supervisor", "session", undefined] as const).map((role) =>
      launcherDocRefusal({ launcher: undefined, role, slug: SLUG }),
    );
    expect(passed).toEqual([undefined, undefined, undefined]);
  });
});
