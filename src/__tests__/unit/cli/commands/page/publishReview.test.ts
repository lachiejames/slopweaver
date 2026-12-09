/*
 * The review half of `page publish`: no `--review` is refused unless the hatch is open, an open hatch publishes a
 * WAIVED record rather than a silent page, a false citation refuses with its own message, and a cut that moved
 * since its review needs `--review-changed`.
 */
import { describe, expect, it } from "vitest";

import { pagePublishReview, readCitedPass } from "../../../../../cli/commands/page/publishReview.js";
import type { CodexArtifactRecord } from "../../../../../codex/types.js";
import { ok, unwrap, unwrapErr } from "../../../../../lib/result.js";
import { PageReviewErrors } from "../../../../../pages/reviewErrors.js";
import type { PageReviewReads } from "../../../../../pages/reviewResolve.js";
import {
  CODEX_PASS_FIXTURE_OUTAGE,
  memoryCodexPassPort,
  memoryCodexPassStore,
  unavailableCodexPassPort,
} from "../../../../codexPassFixture.js";
import {
  FIXTURE_DIFF_SHA,
  FIXTURE_FRAGMENT_SHA,
  fixtureCodexRecord,
  fixturePreparation,
} from "../../../../pageReviewFixture.js";

const NOW = "2026-11-03T07:00:00.000Z";

/** Reads that know the given Codex passes and an empty fallback store. */
function reads({ passes = {} }: { passes?: Record<string, CodexArtifactRecord> }): PageReviewReads {
  return {
    commitFacts: () => ok({ diffSha256: FIXTURE_DIFF_SHA, fragmentSha256: FIXTURE_FRAGMENT_SHA }),
    readPass: ({ artifactId }) => Promise.resolve(ok(passes[artifactId])),
    readPreparation: () => ok(fixturePreparation()),
    scanFallback: async () =>
      ok({
        foreign: 0,
        foreignModes: [],
        foreignReceipts: [],
        unboundReceipts: [],
        pending: 0,
        pendingPlans: 0,
        planReceipts: [],
        problems: [],
        receipts: [],
        unreadable: 0,
      }),
  };
}

/** One decision over the given citations. */
function decide({
  reviewIds = [],
  reviewChanged,
  reviewWaived = false,
}: {
  reviewIds?: readonly string[];
  reviewChanged?: string;
  reviewWaived?: boolean;
}): ReturnType<typeof pagePublishReview> {
  return pagePublishReview({
    fragment: "<title>Queue</title><p>hi</p>",
    home: "/h",
    publishedAtIso: NOW,
    reads: reads({ passes: { "pass-1": fixtureCodexRecord() } }),
    reviewChanged,
    reviewIds,
    reviewWaived,
    slug: "queue",
  });
}

describe("pagePublishReview", () => {
  it("refuses a page citing no review with the unreviewed-page hatch's lines", async () => {
    const lines = unwrapErr(await decide({}));
    expect(lines[0]).toContain("slopweaver page publish blocked because the page cites no review");
    expect(lines[0]).toContain('("queue" was passed no --review)');
    expect(lines[2]).toContain("SLOPWEAVER_ALLOW_UNREVIEWED_PAGE=1");
  });

  it("publishes a WAIVED record under the open hatch, never a silent page", async () => {
    const record = unwrap(await decide({ reviewWaived: true }));
    expect(record).toMatchObject({ hatch: "unreviewed-page", slug: "queue", status: "waived" });
  });

  it("refuses a citation naming nothing even with the hatch open, since a false review is a fact", async () => {
    const lines = unwrapErr(await decide({ reviewIds: ["nope"], reviewWaived: true }));
    expect(lines).toStrictEqual([PageReviewErrors.reviewNotFound({ reviewId: "nope" }).message]);
  });

  it("needs --review-changed when the published bytes are not the reviewed cut", async () => {
    const lines = unwrapErr(await decide({ reviewIds: ["pass-1"] }));
    expect(lines[0]).toContain('--review-changed "<what you changed after the review>" is required');
  });

  it("records the review and what changed after it", async () => {
    const record = unwrap(await decide({ reviewChanged: "tightened the opening", reviewIds: ["pass-1"] }));
    expect(record).toMatchObject({ changedAfterReview: "tightened the opening", status: "reviewed" });
  });
});

describe("readCitedPass", () => {
  const HOME = "/no/home/is/read";
  const PASS_ID = "00000000-0000-4000-8000-0000000000a9";

  it("answers no record for an id the store holds no row for, so the fallback store is asked next", async () => {
    const port = memoryCodexPassPort();
    expect(unwrap(await readCitedPass({ artifactId: PASS_ID, home: HOME, port }))).toBe(undefined);
    expect(unwrap(await readCitedPass({ artifactId: "../escape", home: HOME, port }))).toBe(undefined);
  });

  it("refuses a row that is stored but will not decode, rather than calling the pass absent", async () => {
    const store = memoryCodexPassStore();
    store.rows.set(PASS_ID, {
      artifactBytes: null,
      id: PASS_ID,
      recordBytes: Buffer.from("{not json"),
      unprojectable: false,
    });
    const port = memoryCodexPassPort({ store });
    expect(unwrapErr(await readCitedPass({ artifactId: PASS_ID, home: HOME, port }))).toStrictEqual(
      PageReviewErrors.reviewUnreadable({ path: `codex_pass/${PASS_ID}`, reviewId: PASS_ID }),
    );
  });

  it("refuses an unreachable store as unavailable, never as no such review", async () => {
    expect(
      unwrapErr(await readCitedPass({ artifactId: PASS_ID, home: HOME, port: unavailableCodexPassPort() })),
    ).toStrictEqual(
      PageReviewErrors.passStoreUnavailable({ detail: CODEX_PASS_FIXTURE_OUTAGE.message, reviewId: PASS_ID }),
    );
  });
});
