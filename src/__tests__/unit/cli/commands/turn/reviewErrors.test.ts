/**
 * `ReviewCommandErrors` — the review verb's own factories live in their own module, and every one of them is still
 * raised through `TurnCommandErrors` by the same name, as the identical function rather than a copy.
 */
import { describe, expect, it } from "vitest";

import { TurnCommandErrors } from "../../../../../cli/commands/turn/errors.js";
import { ReviewCommandErrors } from "../../../../../cli/commands/turn/reviewErrors.js";

describe("ReviewCommandErrors", () => {
  it("is spread whole into TurnCommandErrors", () => {
    const names = Object.keys(ReviewCommandErrors);
    expect(names.length).toBeGreaterThan(0);

    const missing = names.filter(
      (name) =>
        TurnCommandErrors[name as keyof typeof TurnCommandErrors] !==
        ReviewCommandErrors[name as keyof typeof ReviewCommandErrors],
    );
    expect(missing).toEqual([]);
  });

  it("names the reviewer it refuses beside by its harness", () => {
    const refusal = ReviewCommandErrors.packetWithoutClock({
      packetPath: "/h/packet.md",
      session: { handle: "app:abc-1", harness: "app" },
    });

    expect(refusal.code).toBe("PACKET_WITHOUT_CLOCK");
    expect(refusal.workspaceRef).toBe("app:abc-1");
    expect(refusal.message).toContain("close the reviewer with slopweaver cmux close app:abc-1 --harness app");
  });
});
