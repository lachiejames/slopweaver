/*
 * What `github pr review-record` says once its receipt is stored and the packet's preparation is released: nothing
 * when the release removed it, and why on the diagnostic channel when it was kept. The release itself is a plain fake
 * passed in, so no store is touched; the receipt and carry half runs end to end in
 * `src/__tests__/subprocess/cli/commands/github/prDescriptionReviewUnitCarryRun.test.ts`.
 */
import { describe, expect, it } from "vitest";

import { err, ok, type Result } from "#lib/result.js";

import { releasePacket } from "../../../../../cli/commands/github/prDescriptionReviewRecordReceipt.js";
import {
  type DescriptionReviewReapError,
  DescriptionReviewReapErrors,
} from "../../../../../outbound/github/descriptionReviewReapErrors.js";
import type { DescriptionReviewReapOutcome } from "../../../../../outbound/github/descriptionReviewReapStore.js";

const REMOVED: DescriptionReviewReapOutcome = {
  failures: [],
  freedBytes: 10,
  movedReasons: [],
  movedSinceReport: 0,
  poolsRemoved: 1,
  preparationsRemoved: 1,
};

/** Release `prep-1` against a fake that answers `outcome`, and return the sessions it was asked for and the lines. */
function released({ outcome }: { outcome: Result<DescriptionReviewReapOutcome, DescriptionReviewReapError> }): {
  sessions: string[];
  lines: string[];
} {
  const sessions: string[] = [];
  const lines: string[] = [];
  releasePacket({
    deps: {
      releasePreparation: ({ session }) => {
        sessions.push(session);
        return outcome;
      },
      writeDiagnostic: ({ line }) => {
        lines.push(line);
      },
    },
    home: "/h",
    preparationId: "prep-1",
  });
  return { lines, sessions };
}

describe("releasePacket", () => {
  it("says nothing when the release removed the preparation, under the packet's own session name", () => {
    expect(released({ outcome: ok(REMOVED) })).toStrictEqual({
      lines: [],
      sessions: ["description-review:prep-1"],
    });
  });

  it("says the preparation was kept, and why, when the release fails", () => {
    const failure = DescriptionReviewReapErrors.ledgerFailed({ detail: "disk full", preparationId: "prep-1" });
    expect(released({ outcome: err(failure) }).lines).toStrictEqual([
      `review-record: the receipt is stored, but preparation prep-1 was kept: ${failure.message}`,
    ]);
  });

  it("names what holds a kept preparation when no step said why", () => {
    expect(released({ outcome: ok({ ...REMOVED, preparationsRemoved: 0 }) }).lines).toStrictEqual([
      "review-record: the receipt is stored, but preparation prep-1 was kept: a live review holds its snapshot pool, a tree is registered against its packet, or its record moved; `github pr review-reap` removes it once that clears",
    ]);
  });

  it("prints each step's note, then points at them, when a kept preparation's steps said why", () => {
    const outcome = ok({
      ...REMOVED,
      movedReasons: [{ code: "POOL_TAKEN", message: "a review took it" }],
      preparationsRemoved: 0,
    });
    expect(released({ outcome }).lines).toStrictEqual([
      "review-record: the receipt is stored; POOL_TAKEN: a review took it",
      "review-record: the receipt is stored, but preparation prep-1 was kept: as the line(s) above say; `github pr review-reap` removes it once that clears",
    ]);
  });
});
