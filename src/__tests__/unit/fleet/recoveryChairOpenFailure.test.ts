/**
 * The chair-open failure factory: one code per cause, each message the text a Recovery attempt reports, and a slug
 * only on the causes that follow a written doc.
 */
import { describe, expect, it } from "vitest";

import { FleetErrors } from "../../../fleet/errors.js";
import { RecoveryChairOpenFailures } from "../../../fleet/recoveryChairOpenFailure.js";
import { boundedReason } from "../../../fleet/recoveryCheck.js";

const SLUG = "fresh-supervisor-handoff-9041";

describe("RecoveryChairOpenFailures", () => {
  it("names a missing main checkout with every reason the lookup gave, and no slug", () => {
    expect(RecoveryChairOpenFailures.mainCheckoutUnavailable({ reasons: ["no repo", "no worktree"] })).toEqual({
      code: "MAIN_CHECKOUT_UNAVAILABLE",
      message: "no main checkout to seat the chair in: no repo; no worktree",
    });
  });

  it("carries a successor write's own message, and no slug", () => {
    const cause = FleetErrors.chairRetireFailed({ detail: "disk full", slug: SLUG });
    expect(RecoveryChairOpenFailures.successorDocWriteFailed({ cause })).toEqual({
      code: "SUCCESSOR_DOC_WRITE_FAILED",
      message: `${SLUG}'s board row could not be closed: disk full`,
    });
  });

  it("names a deferred spawn by its own code, with the spawn's reason and the doc's slug", () => {
    expect(RecoveryChairOpenFailures.spawnDeferred({ reason: "deferred (exit 4)", slug: SLUG })).toEqual({
      code: "SPAWN_DEFERRED",
      message: "deferred (exit 4)",
      slug: SLUG,
    });
  });

  it("keeps a non-zero spawn's exit code beside its reason and slug", () => {
    expect(RecoveryChairOpenFailures.spawnExitedNonzero({ exitCode: 2, reason: "usage", slug: SLUG })).toEqual({
      code: "SPAWN_EXITED_NONZERO",
      exitCode: 2,
      message: "usage",
      slug: SLUG,
    });
  });

  it("says a clean exit left no ledger row for the doc", () => {
    expect(RecoveryChairOpenFailures.spawnExitedZeroUnrecorded({ slug: SLUG })).toEqual({
      code: "SPAWN_EXITED_ZERO_UNRECORDED",
      message: `the spawn exited 0 and the ledger names no open app session for ${SLUG}`,
      slug: SLUG,
    });
  });

  it("bounds a spawn reason as the attempt it becomes does", () => {
    const long = "x".repeat(5_000);
    const message = RecoveryChairOpenFailures.spawnExitedNonzero({ exitCode: 1, reason: long, slug: SLUG }).message;
    expect(message).toBe(boundedReason({ text: long }));
    expect(message).not.toBe(long);
  });
});
