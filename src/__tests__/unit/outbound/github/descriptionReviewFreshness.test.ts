/*
 * Whether a description review's reviewer was fresh: a Codex review counts whoever records it, and a Claude fallback
 * review counts only when a visible session other than the preparer records it.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { decideReviewerFreshness } from "../../../../outbound/github/descriptionReview.js";

const PREPARED_BY = { host: "claude-code" as const, id: "a0000006-0000-4000-8000-000000000007" };
const OTHER_SESSION = { host: "claude-code" as const, id: "a0000008-0000-4000-8000-000000000009" };

describe("decideReviewerFreshness", () => {
  it("takes a Codex review whoever records it, the preparer included", () => {
    const decided = decideReviewerFreshness({ preparedBy: PREPARED_BY, recordedBy: PREPARED_BY, reviewer: "codex" });
    expect(unwrap(decided)).toBe("codex");
  });

  it("refuses a Claude fallback review recorded by the session that prepared the packet", () => {
    const decided = decideReviewerFreshness({
      preparedBy: PREPARED_BY,
      recordedBy: PREPARED_BY,
      reviewer: "claude-fallback",
    });
    const failure = unwrapErr(decided);
    expect(failure.code).toBe("REVIEWER_NOT_FRESH");
    expect(failure.message).toContain(`session ${PREPARED_BY.id} prepared this packet`);
  });

  it("takes a Claude fallback review recorded by a different visible session", () => {
    const decided = decideReviewerFreshness({
      preparedBy: PREPARED_BY,
      recordedBy: OTHER_SESSION,
      reviewer: "claude-fallback",
    });
    expect(unwrap(decided)).toBe("claude-fallback");
  });

  it("reads the same id under another host as another session", () => {
    const codexThread = { host: "codex" as const, id: PREPARED_BY.id };
    const decided = decideReviewerFreshness({
      preparedBy: PREPARED_BY,
      recordedBy: codexThread,
      reviewer: "claude-fallback",
    });
    expect(unwrap(decided)).toBe("claude-fallback");
  });

  it("refuses a fallback review when the recording session cannot be named", () => {
    const failure = unwrapErr(
      decideReviewerFreshness({ preparedBy: PREPARED_BY, recordedBy: null, reviewer: "claude-fallback" }),
    );
    expect(failure.message).toContain("names no visible session");
  });

  it("refuses a fallback review of a packet prepared outside any visible session", () => {
    const failure = unwrapErr(
      decideReviewerFreshness({ preparedBy: null, recordedBy: OTHER_SESSION, reviewer: "claude-fallback" }),
    );
    expect(failure.message).toContain("prepared outside any visible session");
  });
});
