import { describe, expect, it } from "vitest";

import { besideShot } from "../../../../../cli/commands/desktop/e2eOrbDrag.js";

describe("besideShot", () => {
  it("puts the edge record beside the step's photograph", () => {
    expect(besideShot({ shot: "/proof/run/orb-drag.png", suffix: "-edge.json" })).toBe("/proof/run/orb-drag-edge.json");
  });

  it("replaces only the photograph's own extension, never a .png earlier in the path", () => {
    expect(besideShot({ shot: "/proof/a.png/orb-drag.png", suffix: "-held-top-left.png" })).toBe(
      "/proof/a.png/orb-drag-held-top-left.png",
    );
  });
});
