/**
 * The refusal a recovery pass — whole or one-seat — and its dry run all record when the plan register will not read.
 * Pure: the refusal is built from the read's message alone.
 */
import { describe, expect, it } from "vitest";

import { unreadableRegisterRefusal } from "../../../../../cli/commands/fleet/resumeOpen.js";

describe("unreadableRegisterRefusal", () => {
  it("is a configuration STORE_REFUSED that says no seat was touched and carries the read's own words", () => {
    expect(unreadableRegisterRefusal({ message: "plans.json: unexpected token" })).toEqual({
      code: "STORE_REFUSED",
      message: "the plan register could not be read, so no seat was touched: plans.json: unexpected token",
      storeRefusal: "configuration",
    });
  });
});
