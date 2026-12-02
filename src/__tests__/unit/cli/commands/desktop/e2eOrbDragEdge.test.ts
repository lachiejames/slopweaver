import { describe, expect, it } from "vitest";

import { pastTheLeftEdge } from "../../../../../cli/commands/desktop/e2eOrbDragEdge.js";
import type { WindowGeometry } from "../../../../../cli/commands/desktop/e2eOrbPointer.js";

/** A drag window grown over a work area offset by a menu bar, at a non-unit zoom. */
const GEOMETRY: WindowGeometry = {
  bounds: { height: 939, width: 1480, x: 32, y: 33 },
  workArea: { height: 957, width: 1512, x: 0, y: 25 },
  zoom: 1.25,
};

describe("pastTheLeftEdge", () => {
  it("aims twelve points left of the window's own edge, at the height asked for", () => {
    expect(pastTheLeftEdge({ geometry: GEOMETRY, y: 503.5 })).toEqual({ x: 20, y: 503.5 });
  });

  it("aims off the screen's left when the window sits at its left edge", () => {
    const flush = { ...GEOMETRY, bounds: { ...GEOMETRY.bounds, x: 0 } };
    expect(pastTheLeftEdge({ geometry: flush, y: 0 })).toEqual({ x: -12, y: 0 });
  });
});
