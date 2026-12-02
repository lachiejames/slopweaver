/**
 * `listed` — a list-carrying `turn` failure keeps one line per problem and joins them into its message the way
 * the `string[]` it replaced was printed.
 */
import { describe, expect, it } from "vitest";

import { listed } from "../../../../../cli/commands/turn/errorShapes.js";

describe("listed", () => {
  it("keeps every reason and joins them into the message", () => {
    expect(listed({ code: "INPUTS_MISSING", reasons: ["--brief is required", "--answer is required"] })).toStrictEqual({
      code: "INPUTS_MISSING",
      message: "--brief is required; --answer is required",
      reasons: ["--brief is required", "--answer is required"],
    });
  });

  it("carries an empty message for no reasons", () => {
    expect(listed({ code: "UPSTREAM_REFUSED", reasons: [] })).toStrictEqual({
      code: "UPSTREAM_REFUSED",
      message: "",
      reasons: [],
    });
  });
});
