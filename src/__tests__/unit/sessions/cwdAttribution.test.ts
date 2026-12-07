/** {@link cwdIsWithin} — the one directory-join rule `value sample` and `session attribute` share. */
import { describe, expect, it } from "vitest";

import { cwdIsWithin } from "../../../sessions/cwdAttribution.js";

describe("cwdIsWithin", () => {
  it("holds the directory itself and anything beneath it", () => {
    expect(cwdIsWithin({ ancestor: "/work/a", cwd: "/work/a" })).toBe(true);
    expect(cwdIsWithin({ ancestor: "/work/a", cwd: "/work/a/src/lib" })).toBe(true);
    expect(cwdIsWithin({ ancestor: "/work/a/", cwd: "/work/a/src" })).toBe(true);
  });

  it("never holds a sibling that merely shares a prefix, an ancestor, or an empty path", () => {
    expect(cwdIsWithin({ ancestor: "/work/a", cwd: "/work/ab" })).toBe(false);
    expect(cwdIsWithin({ ancestor: "/work/a/b", cwd: "/work/a" })).toBe(false);
    expect(cwdIsWithin({ ancestor: "", cwd: "/work/a" })).toBe(false);
    expect(cwdIsWithin({ ancestor: "/work/a", cwd: "" })).toBe(false);
  });
});
