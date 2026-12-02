/**
 * `messengerArmOf`: ChatGPT on a routed seat, Claude on a refused or unrouted one, and no arm on an unreadable
 * register — over every seat error and every route code the router can construct.
 */
import { describe, expect, it } from "vitest";

import { err, ok, unwrap, unwrapErr } from "#lib/result.js";
import type { CodexSeatRoute } from "../../../cmux/seatRoute.js";
import { type CodexSeatRouteError, CodexSeatRouteErrors } from "../../../cmux/seatRouteErrors.js";
import type { CodexRouteExclusion } from "../../../codex/fleetTypes.js";
import { type CodexSeatError, CodexSeatErrors } from "../../../codex/seatDecisionErrors.js";
import { messengerArmOf } from "../../../talk/messengerArm.js";

const ROUTE: CodexSeatRoute = {
  destination: { alias: "codex-one", codexHome: "/stores/codex-one" },
  why: "ranked first",
};

const EXCLUSION: CodexRouteExclusion = {
  destination: { alias: "codex-one", codexHome: "/stores/codex-one" },
  kind: "paused",
  reason: "paused by the owner",
};

/** One of every route error the router constructs, through its own factory. */
const ROUTE_ERRORS: readonly CodexSeatRouteError[] = [
  CodexSeatRouteErrors.noDestination(),
  CodexSeatRouteErrors.everyDestinationUnavailable({ exclusions: [EXCLUSION] }),
  CodexSeatRouteErrors.planNotRegistered({ alias: "codex-nine", registered: ["codex-one"] }),
  CodexSeatRouteErrors.planUnavailable({ exclusion: EXCLUSION }),
];

describe("messengerArmOf", () => {
  it("takes the ChatGPT arm on the routed row itself", () => {
    expect(unwrap(messengerArmOf({ seat: ok(ROUTE) }))).toStrictEqual({ arm: "chatgpt", route: ROUTE });
  });

  it("falls to the Claude card when every row is refused by the owner's thresholds", () => {
    const refused = CodexSeatErrors.seatRefused({ refusal: "codex-one is at its usage limit" });
    const seat = err<CodexSeatRoute, CodexSeatError>(refused);
    expect(unwrap(messengerArmOf({ seat }))).toStrictEqual({ arm: "claude", selectedBecause: refused });
  });

  it("falls to the Claude card on every route code the router can construct", () => {
    expect(ROUTE_ERRORS.map((route) => route.code)).toStrictEqual([
      "NO_CODEX_DESTINATION",
      "EVERY_DESTINATION_UNAVAILABLE",
      "PLAN_NOT_REGISTERED",
      "PLAN_UNAVAILABLE",
    ]);
    const arms = ROUTE_ERRORS.map((route) => {
      const unrouted = CodexSeatErrors.unrouted({ route });
      return unwrap(messengerArmOf({ seat: err<CodexSeatRoute, CodexSeatError>(unrouted) }));
    });
    expect(arms).toStrictEqual(
      ROUTE_ERRORS.map((route) => ({ arm: "claude", selectedBecause: CodexSeatErrors.unrouted({ route }) })),
    );
  });

  it("opens no arm on a register that would not decode: a broken file is not a plan that cannot pay", () => {
    const unreadable = CodexSeatErrors.registerUnreadable({ detail: "line 3 is not JSON" });
    const seat = err<CodexSeatRoute, CodexSeatError>(unreadable);
    expect(unwrapErr(messengerArmOf({ seat }))).toStrictEqual(unreadable);
  });
});
