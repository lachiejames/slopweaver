/*
 * `talk offer --test-instance e2e`: the console's `e2e-voice` mint marks the desktop test's call, so the verb judges a
 * reopen against the test instance's own calls alone (`src/talk/e2eReopenProbe.ts`). Absent, the call is the owner's.
 * `--plan-home` rides only beside it: a worktree console proving a call into a proof home routes its paying row from the
 * owner's register, read in place (`desktop e2e --proof-home`).
 */
import { describe, expect, it } from "vitest";

import { parseOfferArgs } from "../../../cli/commands/talk/args.js";
import { TalkOfferArgsErrors } from "../../../cli/commands/talk/offerArgsErrors.js";
import { offerHomesOf } from "../../../cli/commands/talk/offerInstanceArgs.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

describe("parseOfferArgs --test-instance", () => {
  it("marks a call the desktop test instance placed, and refuses any other instance", () => {
    expect(unwrap(parseOfferArgs({ rest: ["--test-instance", "e2e"] })).testInstance).toBe("e2e");
    expect(unwrap(parseOfferArgs({ rest: [] })).testInstance).toBe(undefined);
    expect(unwrapErr(parseOfferArgs({ rest: ["--test-instance", "staging"] }))).toEqual(
      TalkOfferArgsErrors.testInstanceUnknown({ value: "staging" }),
    );
  });
});

describe("parseOfferArgs --plan-home", () => {
  it("takes an absolute plan home beside the test instance", () => {
    const parsed = unwrap(
      parseOfferArgs({ rest: ["--test-instance", "e2e", "--plan-home", "/Users/acme/.slopweaver"] }),
    );
    expect(parsed.planHome).toBe("/Users/acme/.slopweaver");
  });

  it("is absent on every call of the owner's", () => {
    expect(unwrap(parseOfferArgs({ rest: [] })).planHome).toBe(undefined);
  });

  it("refuses a plan home on a call that is not the test instance's", () => {
    expect(unwrapErr(parseOfferArgs({ rest: ["--plan-home", "/Users/acme/.slopweaver"] }))).toEqual(
      TalkOfferArgsErrors.planHomeRefused({ value: "/Users/acme/.slopweaver", why: "no-test-instance" }),
    );
  });

  it("refuses a relative plan home", () => {
    expect(unwrapErr(parseOfferArgs({ rest: ["--test-instance", "e2e", "--plan-home", "rel/home"] })).code).toBe(
      "PLAN_HOME_REFUSED",
    );
  });
});

describe("offerHomesOf", () => {
  it("routes and mints from one home when no plan home is named", () => {
    expect(offerHomesOf({ args: { planHome: undefined }, home: "/proof" })).toEqual({
      contextHome: "/proof",
      routeHome: "/proof",
    });
  });

  it("routes from the plan home and mints from the call's own home", () => {
    expect(offerHomesOf({ args: { planHome: "/live" }, home: "/proof" })).toEqual({
      contextHome: "/proof",
      routeHome: "/live",
    });
  });
});
