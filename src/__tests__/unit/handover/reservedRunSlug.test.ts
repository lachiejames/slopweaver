import { describe, expect, it } from "vitest";

import { isReservedRunSlug, RESERVED_RUN_SLUG_PREFIX } from "../../../handover/reservedRunSlug.js";

describe("isReservedRunSlug", () => {
  it("reserves exactly the acme- prefix", () => {
    expect(RESERVED_RUN_SLUG_PREFIX).toBe("acme-");
    expect(isReservedRunSlug({ slug: "acme-three-part-run" })).toBe(true);
  });

  it("leaves acme anywhere but the start, another case, and the bare word unreserved", () => {
    const admitted = ["close-acme-run", "Acme-run", "acme", "acmerun-two-parts"];

    expect(admitted.map((slug) => isReservedRunSlug({ slug }))).toEqual([false, false, false, false]);
  });
});
