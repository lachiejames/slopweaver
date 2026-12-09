import { describe, expect, it } from "vitest";
import { projectLandingRows } from "../../../monitor/landingSource.js";

/** One `github landing --json` document holding a single row waiting on a code owner. */
function landingDocument({ number = 891, action = "blocked-on" }: { number?: number; action?: string } = {}): string {
  return JSON.stringify({
    rows: [
      {
        action,
        blockedOn: ["@acme/platform"],
        number,
        queue: { kind: "not-queued" },
        repoSlug: "lachiejames/slopweaver",
        title: "A step only the owner's hands can take reaches the owner where the owner is looking",
      },
    ],
  });
}

describe("projectLandingRows", () => {
  it("projects every row onto the fields the condition turns on", () => {
    const projected = projectLandingRows({ document: JSON.parse(landingDocument()) });
    expect(projected).toEqual({
      rows: [
        {
          action: "blocked-on",
          blockedOn: ["@acme/platform"],
          ciRed: false,
          number: 891,
          queueKind: "not-queued",
          repoSlug: "lachiejames/slopweaver",
          title: "A step only the owner's hands can take reaches the owner where the owner is looking",
        },
      ],
    });
  });

  it("says why rather than reporting an empty set when the document is not an object", () => {
    expect(projectLandingRows({ document: [] })).toEqual({ because: "the landing document is not a JSON object" });
  });

  it("says why when the document carries no rows array", () => {
    expect(projectLandingRows({ document: { tally: { ready: 0 } } })).toEqual({
      because: "the landing document has no `rows` array",
    });
  });

  it("names the row when a field the condition needs has gone", () => {
    const projected = projectLandingRows({
      document: { rows: [{ number: 891, repoSlug: "lachiejames/slopweaver", title: "t" }] },
    });
    expect(projected).toEqual({ because: "landing row lachiejames/slopweaver#891 has no `action`" });
  });

  it("names the row when the queue state has gone", () => {
    const projected = projectLandingRows({
      document: { rows: [{ action: "blocked-on", number: 891, repoSlug: "lachiejames/slopweaver", title: "t" }] },
    });
    expect(projected).toEqual({ because: "landing row lachiejames/slopweaver#891 has no `queue.kind`" });
  });

  it("projects a failed ci-green test as red", () => {
    const document = {
      rows: [
        {
          action: "blocked-on",
          number: 893,
          queue: { kind: "not-queued" },
          repoSlug: "acme/acme-admin",
          tests: [
            { id: "undrafted", verdict: "pass", why: "it is not a draft" },
            { id: "ci-green", verdict: "fail", why: "94/95 passed, 1 failed, 0 pending" },
          ],
          title: "a red code-owner wait",
        },
      ],
    };
    const projected = projectLandingRows({ document });
    expect(projected).toEqual({
      rows: [
        {
          action: "blocked-on",
          blockedOn: [],
          ciRed: true,
          number: 893,
          queueKind: "not-queued",
          repoSlug: "acme/acme-admin",
          title: "a red code-owner wait",
        },
      ],
    });
  });

  it("projects an advisory-only red as red though its ci-green PASSED, which keeps it off the owner's screen", () => {
    const document = {
      rows: [
        {
          action: "blocked-on",
          ciFailure: { kind: "red", required: false },
          number: 894,
          queue: { kind: "not-queued" },
          repoSlug: "acme/acme-admin",
          tests: [{ id: "ci-green", verdict: "pass", why: "every context staging requires passed" }],
          title: "an advisory-only red waiting on a code owner",
        },
      ],
    };
    const projected = projectLandingRows({ document });
    expect(projected).toEqual({
      rows: [
        {
          action: "blocked-on",
          blockedOn: [],
          ciRed: true,
          number: 894,
          queueKind: "not-queued",
          repoSlug: "acme/acme-admin",
          title: "an advisory-only red waiting on a code owner",
        },
      ],
    });
  });

  it("reads a missing blockedOn as nobody rather than as a broken row", () => {
    const projected = projectLandingRows({
      document: {
        rows: [
          { action: "press", number: 892, queue: { kind: "queued" }, repoSlug: "lachiejames/slopweaver", title: "t" },
        ],
      },
    });
    expect(projected).toEqual({
      rows: [
        {
          action: "press",
          blockedOn: [],
          ciRed: false,
          number: 892,
          queueKind: "queued",
          repoSlug: "lachiejames/slopweaver",
          title: "t",
        },
      ],
    });
  });
});
