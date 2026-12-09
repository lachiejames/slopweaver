// Who a line asks is asserted in `../../review/vulnReviewerChoice.test.ts`; this file decodes the roster. The store
// port over it is `./reviewerMapStore.test.ts`.
// deleted-with-code: readVulnReviewerMap
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { decodeVulnReviewerMap, VulnReviewerErrors } from "../../../../live/vuln/reviewerMap.js";

const MAP = {
  defaults: ["rosa-org", "jasper-org"],
  fallbacks: ["tobias-org"],
  logins: { "jasper-org": "U-JASPER", "tobias-org": "U-TOBIAS", "Rosa-Org": "U-ROSA" },
};

const SOURCE = "/home/reviewers.json";

/** Decode the given document as if read from {@link SOURCE}. */
function decodeOf({ value }: { value: unknown }) {
  return decodeVulnReviewerMap({ source: SOURCE, value });
}

describe("decodeVulnReviewerMap", () => {
  it("reads a well-formed roster, logins lower-cased so a roster entry finds its person", () => {
    const map = unwrap(decodeOf({ value: MAP }));

    expect(map).toEqual({
      defaults: ["rosa-org", "jasper-org"],
      fallbacks: ["tobias-org"],
      logins: { "jasper-org": "U-JASPER", "rosa-org": "U-ROSA", "tobias-org": "U-TOBIAS" },
    });
  });

  it("strips a CODEOWNERS `@` from a login, because the `@` is notation", () => {
    const map = unwrap(decodeOf({ value: { ...MAP, defaults: ["@rosa-org"] } }));

    expect(map.defaults).toEqual(["rosa-org"]);
  });

  it("ignores a team table: a team never maps to a person", () => {
    const map = unwrap(decodeOf({ value: { ...MAP, teams: { "org/eng": "U-SADIE" } } }));

    expect(Object.keys(map)).toEqual(["defaults", "fallbacks", "logins"]);
  });

  it("refuses a map with no defaults as invalid, naming the source and the shape it expects", () => {
    const error = unwrapErr(decodeOf({ value: { ...MAP, defaults: [] } }));

    expect([error.code, error.source]).toEqual(["REVIEWER_MAP_INVALID", SOURCE]);
    expect(error.message).toContain("`defaults` (a non-empty list of logins)");
  });

  it("refuses a map missing its fallbacks list rather than reading it as none", () => {
    const error = unwrapErr(decodeOf({ value: { defaults: MAP.defaults, logins: MAP.logins } }));

    expect(error.message).toContain("`fallbacks` (a list of logins)");
  });

  it("refuses a roster login with no person, naming it", () => {
    const error = unwrapErr(decodeOf({ value: { ...MAP, fallbacks: ["nobody-org"] } }));

    expect(error.message).toContain("nobody-org is on the roster but not under `logins`");
  });

  it("refuses a roster login only an object's prototype answers for, rather than reading it as mapped", () => {
    const error = unwrapErr(decodeOf({ value: { ...MAP, fallbacks: ["constructor"] } }));

    expect(error.message).toContain("constructor is on the roster but not under `logins`");
  });

  it("refuses a login mapped to an empty person key, with the factory's own error", () => {
    const error = unwrapErr(decodeOf({ value: { ...MAP, logins: { ...MAP.logins, "jasper-org": "" } } }));

    expect(error.code).toBe(VulnReviewerErrors.invalid({ source: SOURCE, why: "x" }).code);
  });

  it("refuses a value that is not an object at all", () => {
    expect(unwrapErr(decodeOf({ value: "not a map" })).code).toBe("REVIEWER_MAP_INVALID");
  });
});

describe("VulnReviewerErrors", () => {
  it("names the verb that sets a roster when none is set", () => {
    expect(VulnReviewerErrors.missing().message).toContain("vulnerability-fix reviewers set --file <path>");
  });
});
