/**
 * The two `talk offer` flags that belong to the desktop e2e test instance — `--test-instance e2e`, which mints a call
 * with none of the owner's state, and `--plan-home`, which routes that call's paying plan from another home's register,
 * read in place — and which home each half of an offer reads once they are parsed. Split from `./args.ts`.
 *
 * `--plan-home` exists for `desktop e2e --proof-home`: the worktree console records into a fresh proof home that holds no
 * plan register, so the console names the owner's home for the plan alone (`SLOPWEAVER_TALK_PLAN_HOME`) and no
 * register or credential is ever copied. It is refused on any call that is not the test instance's.
 */
import { isAbsolute } from "node:path";

import { err, ok, type Result } from "#lib/result.js";
import { stringOf } from "./flagValues.js";
import { type TalkOfferArgsError, TalkOfferArgsErrors } from "./offerArgsErrors.js";

/** The test instance's two flags, read. */
export interface OfferInstanceArgs {
  /**
   * `e2e` when the desktop test instance placed this call (`--test-instance e2e`, passed only by the console's offer
   * route for an `e2e-voice` press): its reopen reminder is read off the test instance's own previous call, never
   * any call of the owner's. `undefined` on every call of the owner's.
   */
  readonly testInstance: "e2e" | undefined;
  /**
   * The home whose plan register pays for a test instance's call (`--plan-home`, with `--test-instance e2e` only): a
   * proof home holds no register, so the owner's is read in place. `undefined` routes from the verb's own home.
   */
  readonly planHome: string | undefined;
}

/**
 * Read `--test-instance` and `--plan-home` off the parsed flag values.
 *
 * @param values the parsed `talk offer` flag values
 * @returns both, or why one is refused: an unknown instance, a plan home without the test instance, or a relative one
 */
export function offerInstanceOf({
  values,
}: {
  values: Readonly<Record<string, string | boolean>>;
}): Result<OfferInstanceArgs, TalkOfferArgsError> {
  const instance = stringOf({ value: values["test-instance"] });
  if (instance !== undefined && instance !== "e2e") {
    return err(TalkOfferArgsErrors.testInstanceUnknown({ value: instance }));
  }
  const planHome = stringOf({ value: values["plan-home"] });
  if (planHome !== undefined && instance === undefined) {
    return err(TalkOfferArgsErrors.planHomeRefused({ value: planHome, why: "no-test-instance" }));
  }
  if (planHome !== undefined && !isAbsolute(planHome)) {
    return err(TalkOfferArgsErrors.planHomeRefused({ value: planHome, why: "relative" }));
  }
  return ok({ planHome, testInstance: instance });
}

/**
 * Which home each half of a `talk offer` reads: the paying row is routed from `routeHome`, everything the call is minted
 * with from `contextHome`. One home for both on every call of the owner's; a test instance's call with `--plan-home`
 * routes from that home and mints from its own.
 *
 * @param args the parsed `--plan-home`
 * @param home the home the verb runs against (`--home`, else this machine's)
 * @returns the two homes
 */
export function offerHomesOf({ args, home }: { args: Pick<OfferInstanceArgs, "planHome">; home: string }): {
  readonly contextHome: string;
  readonly routeHome: string;
} {
  if (args.planHome === undefined) {
    return { contextHome: home, routeHome: home };
  }
  return { contextHome: home, routeHome: args.planHome };
}
