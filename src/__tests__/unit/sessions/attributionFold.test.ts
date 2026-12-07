/**
 * The attribution fold — one pass counted once whatever its attempts, its measured counters summed field by field
 * whether it was measured whole, in part or not at all, and Claude usage priced only where the card names its model.
 */
import { describe, expect, it } from "vitest";

import { addPass, addTranscript, closeAccumulator, emptyAccumulator } from "../../../sessions/attributionFold.js";
import { passAt } from "./attributionFixtures.js";

describe("the attribution fold", () => {
  it("counts each pass once by how much of it was measured, summing only what was", () => {
    const acc = emptyAccumulator();
    const at = "2026-12-05T10:00:00.000Z";
    addPass({
      into: acc,
      record: passAt({ artifactId: "a", createdAtIso: at, repoRoot: "/w", threads: [{ id: "t", measured: true }] }),
    });
    addPass({
      into: acc,
      record: passAt({
        artifactId: "b",
        createdAtIso: at,
        repoRoot: "/w",
        threads: [
          { id: "t", measured: false },
          { id: "t", measured: true },
        ],
      }),
    });
    addPass({
      into: acc,
      record: passAt({ artifactId: "c", createdAtIso: at, repoRoot: "/w", threads: [{ id: null, measured: false }] }),
    });
    expect(closeAccumulator({ acc }).codex).toEqual({
      completePasses: 1,
      measuredSubtotal: {
        cache_write_input_tokens: 0,
        cached_input_tokens: 1200,
        input_tokens: 2000,
        output_tokens: 100,
        reasoning_output_tokens: 40,
      },
      partialPasses: 1,
      passes: 3,
      unmeasuredPasses: 1,
    });
  });

  it("counts a model the weight card does not name, and prices only the rest", () => {
    const acc = emptyAccumulator();
    const totals = { cacheCreationTokens: 0, cacheReadTokens: 0, inputTokens: 100, outputTokens: 10, turns: 2 };
    addTranscript({
      into: acc,
      usage: [
        { model: "claude-sonnet-5-20260101", totals },
        { model: "<synthetic>", totals },
      ],
    });
    const claude = closeAccumulator({ acc }).claude;
    expect(claude.units).toBe(150);
    expect([claude.coveredTurns, claude.totalTurns, claude.usage.outputTokens]).toEqual([2, 4, 20]);
    expect(claude.excludedModels).toEqual(["<synthetic>"]);
  });
});
