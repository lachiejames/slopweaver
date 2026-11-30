/*
 * The plan register as the Fleet page's usage block reads it off the shell's live state: hidden on a fixture page,
 * named only off a current answer.
 */
import { describe, expect, it } from "vitest";

import type { PlanLimitsView } from "../../components/live/readPlanLimits";
import { fleetPlanRegisterReadOf } from "../../lib/fleetPlanRegister";
import type { LiveState } from "../../lib/liveState";

/** A register reading with one plan per provider, its accounts synthetic. */
const VIEW: PlanLimitsView = {
  plans: [
    { alias: "plan-one", allowance: "weekly-window", email: "admin@example.invalid", percent: 100, provider: "claude" },
    { alias: "codex-two", allowance: "weekly-window", email: undefined, percent: 40, provider: "codex" },
  ],
  unadoptedWhy: undefined,
};

/** That reading, current. */
const READY: LiveState<PlanLimitsView> = {
  fixture: undefined,
  observedAtIso: "2026-11-30T00:00:00.000Z",
  phase: "ready",
  stampedByRoute: true,
  value: VIEW,
};

/** A current reading of a register that holds no plan. */
const READY_EMPTY: LiveState<PlanLimitsView> = { ...READY, value: { plans: [], unadoptedWhy: undefined } };

describe("fleetPlanRegisterReadOf", () => {
  it("names each plan's alias and provider, in the register's order, off a current answer", () => {
    expect(fleetPlanRegisterReadOf({ fixture: undefined, state: READY })).toEqual({
      phase: "ready",
      plans: [
        { alias: "plan-one", host: "claude" },
        { alias: "codex-two", host: "codex" },
      ],
    });
  });

  it("hides the register on a fixture page even when the shell holds a current answer", () => {
    expect(fleetPlanRegisterReadOf({ fixture: "2026-10-07", state: READY })).toEqual({ phase: "hidden" });
  });

  it("reads a handed-over answer being re-read as in flight, and one kept over a failed read as not measured", () => {
    expect([
      fleetPlanRegisterReadOf({ fixture: undefined, state: { ...READY, refreshing: true } }),
      fleetPlanRegisterReadOf({ fixture: undefined, state: { ...READY, stale: { why: "exit 1" } } }),
    ]).toEqual([{ phase: "loading" }, { phase: "not-measured", why: "exit 1" }]);
  });

  it("keeps a read in flight in flight and a failed read failed, with the route's reason", () => {
    expect([
      fleetPlanRegisterReadOf({ fixture: undefined, state: { phase: "loading" } }),
      fleetPlanRegisterReadOf({ fixture: undefined, state: { phase: "not-measured", why: "timed out after 20s" } }),
    ]).toEqual([{ phase: "loading" }, { phase: "not-measured", why: "timed out after 20s" }]);
  });

  it("reads a register holding no plan as a current answer naming none, never as a failure", () => {
    expect(fleetPlanRegisterReadOf({ fixture: undefined, state: READY_EMPTY })).toEqual({ phase: "ready", plans: [] });
  });
});
