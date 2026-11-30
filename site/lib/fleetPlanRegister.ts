/**
 * The plan register as the Fleet page's usage block reads and draws it: the shell's own `plans list --json` reading
 * (`../components/console/shellPlans.tsx`), narrowed to each plan's alias and model host, judged for whether it is a
 * current answer, and turned into each host's register line. Pure, so the rules are unit tests.
 *
 * Three rules, each because the alternative is a line the owner would have to second-guess:
 *
 * - **A fixture page draws no register at all.** The shell's reading is this machine's live register, never part of a
 *   frozen capture, so beside a fixture's seats it would put the owner's real plans on a page that is meant to show
 *   none. The line is left out, never replaced with "not read": the register WAS read, by the shell.
 * - **Only a current answer names plans.** A reading handed over on mount and being re-read, or the last answer kept
 *   over a read that failed, is not what the register holds now, so it draws the spinner or the staleness mark the
 *   rest of the block draws for the same states.
 * - **The register names a host's plans only where the capacity reading names none.** Once that reading carries even
 *   one of the host's plans the line is left out, so two readings taken at different instants are never set side by
 *   side: a plan the register holds and the capacity reading does not is not reconciled here.
 */
import type { PlanHost, PlanLimit } from "../components/live/readPlanLimits";
import type { LiveState } from "./liveState";
import type { HostFigure } from "./planMeters";

/** One plan the register holds, as the usage block names it. */
export interface RegisteredPlan {
  readonly alias: string;
  readonly host: PlanHost;
}

/** The register as the usage block stands on it: left out, in flight, not read with why, or a current answer. */
export type FleetPlanRegisterRead =
  | { readonly phase: "hidden" }
  | { readonly phase: "loading" }
  | { readonly phase: "not-measured"; readonly why: string }
  | { readonly phase: "ready"; readonly plans: readonly RegisteredPlan[] };

/**
 * The register as the usage block reads it, off the shell's live state for it and the page's fixture.
 *
 * @param fixture the capture `?fixture=` names, when the page is frozen on one
 * @param state the shell's live state for `plans list --json`
 * @returns hidden on a fixture page, loading while a read is in flight or re-reading a handed-over answer, not
 *   measured with why for a failed read or one kept over it, else the plans, in the register's order
 */
export function fleetPlanRegisterReadOf({
  fixture,
  state,
}: {
  fixture: string | undefined;
  state: LiveState<{ readonly plans: readonly Pick<PlanLimit, "alias" | "provider">[] }>;
}): FleetPlanRegisterRead {
  if (fixture !== undefined) {
    return { phase: "hidden" };
  }
  if (state.phase === "loading") {
    return { phase: "loading" };
  }
  if (state.phase === "not-measured") {
    return { phase: "not-measured", why: state.why };
  }
  if (state.stale !== undefined) {
    return { phase: "not-measured", why: state.stale.why };
  }
  if (state.refreshing === true) {
    return { phase: "loading" };
  }
  return {
    phase: "ready",
    plans: state.value.plans.map((plan) => ({ alias: plan.alias, host: plan.provider })),
  };
}

/** What the register line's spinner or staleness mark names. */
const REGISTER_SUBJECT = "the plan register";

/** The words beside the register line's staleness mark. */
const REGISTER_NOT_READ = "register not read";

/**
 * The register line for one host: the plans the register holds, drawn only while the capacity reading names none.
 *
 * @param name the host as the line says it, in `holds no Claude plan`
 * @param namedByCapacity whether the capacity reading in hand carries at least one of this host's plans
 * @returns the figure, or `undefined` when the capacity reading names the plans or the page is on a fixture
 */
export function registerLineOf({
  host,
  name,
  register,
  namedByCapacity,
}: {
  host: PlanHost;
  name: "Claude" | "Codex";
  register: FleetPlanRegisterRead;
  namedByCapacity: boolean;
}): HostFigure | undefined {
  if (register.phase === "hidden" || namedByCapacity) {
    return undefined;
  }
  if (register.phase === "loading") {
    return { kind: "reading", subject: REGISTER_SUBJECT };
  }
  if (register.phase === "not-measured") {
    return { kind: "unread", shortWords: REGISTER_NOT_READ, subject: REGISTER_SUBJECT, why: register.why };
  }
  const aliases = register.plans.filter((plan) => plan.host === host).map((plan) => plan.alias);
  if (aliases.length === 0) {
    return { kind: "words", words: `the plan register holds no ${name} plan` };
  }
  return { kind: "words", words: `the plan register holds ${aliases.join(", ")}` };
}
