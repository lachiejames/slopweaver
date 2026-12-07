/** `session attribute`'s flags — every refusal named before anything is read, and a whole request when they hold. */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "#lib/result.js";

import { attributeRequestOf } from "../../../../../cli/commands/session/attributeRequest.js";

const NOW = "2026-12-07T11:00:00.000Z";

describe("attributeRequestOf", () => {
  it("builds the request from the flags", () => {
    const request = attributeRequestOf({
      nowIso: NOW,
      rest: ["--by", "plan", "--days", "2", "--limit", "5", "--home", "/h", "--projects-dir", "/p", "--json"],
    });
    expect(request.isOk()).toBe(true);
    expect(unwrap(request)).toEqual({
      axis: "plan",
      home: "/h",
      json: true,
      limit: 5,
      projectsDir: "/p",
      window: {
        days: ["2026-12-05", "2026-12-06"],
        sinceIso: "2026-12-05T00:00:00.000Z",
        untilIso: "2026-12-07T00:00:00.000Z",
      },
    });
  });

  it("refuses a positional, an unknown axis, a malformed number and a window clash, each by its code", () => {
    const codeOf = ({ rest }: { rest: readonly string[] }): string => {
      const request = attributeRequestOf({ nowIso: NOW, rest });
      expect(request.isErr()).toBe(true);
      return unwrapErr(request).code;
    };
    expect(codeOf({ rest: ["--by", "row", "extra"] })).toBe("FLAGS_REFUSED");
    expect(codeOf({ rest: [] })).toBe("AXIS_UNKNOWN");
    expect(codeOf({ rest: ["--by", "row", "--limit", "many"] })).toBe("FLAGS_REFUSED");
    expect(codeOf({ rest: ["--by", "row", "--days", "3", "--since", "2026-12-01T00:00:00Z"] })).toBe(
      "WINDOW_FLAGS_CONFLICT",
    );
  });
});
