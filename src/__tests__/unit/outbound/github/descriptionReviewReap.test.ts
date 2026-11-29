/*
 * The reap's pure half: which preparations are spent, which pools are this home's packet pools, and the one plan a
 * report prints and an apply carries out.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../../lib/result.js";
import { buildDescriptionManifest, manifestSha256Of } from "../../../../outbound/github/descriptionReview.js";
import {
  type DescriptionReviewReapFacts,
  decideDescriptionReviewReap,
  decidePacketPoolIdentity,
  decidePreparationReap,
  type PoolReapFact,
  treesOutsidePools,
} from "../../../../outbound/github/descriptionReviewReap.js";
import { DescriptionReviewReapErrors } from "../../../../outbound/github/descriptionReviewReapErrors.js";
import type { RegisteredTrees } from "../../../../outbound/github/descriptionReviewReapTrees.js";
import type { DescriptionReviewReceipt } from "../../../../outbound/github/descriptionReviewTypes.js";
import { snapshotPoolKey } from "../../../../worktree/snapshotPoolPath.js";

const PREPARATIONS = "/h/pr-description-reviews/preparations";
const POOLS = "/t/slopweaver-snap-pool";

const MANIFEST = buildDescriptionManifest({
  baseBranch: "main",
  body: "A description.",
  changeDigest: "c".repeat(64),
  comments: [],
  existingComments: [],
  images: [],
  repository: "acme/widgets",
  rulesSha256: "r".repeat(64),
  title: "fix(widgets): a title",
});
const MANIFEST_SHA = manifestSha256Of({ manifest: MANIFEST });

/** The common git dir a preparation's packet repository has. */
function gitDirOf({ id }: { id: string }): string {
  return `${PREPARATIONS}/${id}/repo/.git`;
}

/** The pool a preparation's packet would mint. */
function poolOf({ id }: { id: string }): string {
  return `${POOLS}/${snapshotPoolKey({ commonGitDir: gitDirOf({ id }) })}`;
}

/** A receipt naming a preparation, at a schema and verdict. */
function receipt({
  id,
  schemaVersion,
  verdict,
  manifestSha256 = MANIFEST_SHA,
}: {
  id: string;
  schemaVersion: 2 | 3 | 4;
  verdict: "CLEAN" | "BROKEN";
  manifestSha256?: string;
}): DescriptionReviewReceipt {
  const fields = {
    manifest: MANIFEST,
    manifestSha256,
    preparationId: id,
    preparedBy: null,
    receiptId: `receipt-${id}`,
    recordedAtIso: "2026-11-28T00:00:00.000Z",
    recordedBy: null,
    reviewer: "codex" as const,
    reviewId: `pass-${id}`,
    summary: "a summary",
    verdict,
  };
  if (schemaVersion === 4) {
    return { ...fields, historicalReviewThreadIds: [], reviewedTreeDelta: [], schemaVersion };
  }
  if (schemaVersion === 3) {
    return { ...fields, historicalReviewThreadIds: [], schemaVersion };
  }
  return { ...fields, schemaVersion };
}

const FREE = { kind: "claimable", marker: "state.free" } as const;

/** A packet pool for a preparation, idle and ready unless overridden. */
function packetPool({
  id,
  repository = { kind: "gone" },
  slots = [FREE],
  unexpectedEntries = [],
}: {
  id: string;
  repository?: Extract<PoolReapFact, { kind: "packet" }>["repository"];
  slots?: Extract<PoolReapFact, { kind: "packet" }>["slots"];
  unexpectedEntries?: readonly string[];
}): PoolReapFact {
  return {
    commonGitDir: gitDirOf({ id }),
    kind: "packet",
    poolRoot: poolOf({ id }),
    preparationId: id,
    repoRoot: `${PREPARATIONS}/${id}/repo`,
    repository,
    slots,
    unexpectedEntries,
  };
}

/** A recorded preparation over the fixture manifest, with no tree registered against its packet unless given. */
function recorded({
  id,
  registeredTrees = { kind: "read", trees: [] },
}: {
  id: string;
  registeredTrees?: RegisteredTrees;
}): DescriptionReviewReapFacts["preparations"][number] {
  return { kind: "recorded", manifestSha256: MANIFEST_SHA, preparationId: id, registeredTrees };
}

describe("decidePreparationReap", () => {
  it("keeps a preparation no receipt names, since a review of it may still be recorded", () => {
    expect(decidePreparationReap({ receipt: undefined })).toStrictEqual({ kind: "keep", reason: "no-receipt" });
  });

  it("takes one whose schema-4 receipt stores the delta, CLEAN or BROKEN", () => {
    const take = { kind: "take", reason: "self-contained-receipt" };
    expect(decidePreparationReap({ receipt: receipt({ id: "p", schemaVersion: 4, verdict: "CLEAN" }) })).toStrictEqual(
      take,
    );
    expect(decidePreparationReap({ receipt: receipt({ id: "p", schemaVersion: 4, verdict: "BROKEN" }) })).toStrictEqual(
      take,
    );
  });

  it("keeps one whose earlier CLEAN receipt a carry still reads, and takes an earlier BROKEN one", () => {
    for (const schemaVersion of [2, 3] as const) {
      expect(decidePreparationReap({ receipt: receipt({ id: "p", schemaVersion, verdict: "CLEAN" }) })).toStrictEqual({
        kind: "keep",
        reason: "clean-packet-receipt",
      });
      expect(decidePreparationReap({ receipt: receipt({ id: "p", schemaVersion, verdict: "BROKEN" }) })).toStrictEqual({
        kind: "take",
        reason: "broken-packet-receipt",
      });
    }
  });
});

describe("decidePacketPoolIdentity", () => {
  it("names the packet a pool of this home's preparation was keyed for", () => {
    expect(
      decidePacketPoolIdentity({
        commonGitDir: gitDirOf({ id: "prep-1" }),
        poolRoot: poolOf({ id: "prep-1" }),
        preparationsRoot: PREPARATIONS,
      }),
    ).toStrictEqual({
      commonGitDir: gitDirOf({ id: "prep-1" }),
      kind: "packet",
      preparationId: "prep-1",
      repoRoot: `${PREPARATIONS}/prep-1/repo`,
    });
  });

  it("refuses an ordinary repository and a packet-shaped path under another home", () => {
    const ordinary = "/Users/someone/dev/widgets/.git";
    const otherHome = "/other/pr-description-reviews/preparations/prep-1/repo/.git";
    for (const commonGitDir of [ordinary, otherHome, `${PREPARATIONS}-old/prep-1/repo/.git`]) {
      expect(
        decidePacketPoolIdentity({
          commonGitDir,
          poolRoot: `${POOLS}/${snapshotPoolKey({ commonGitDir })}`,
          preparationsRoot: PREPARATIONS,
        }),
      ).toStrictEqual({ kind: "not-packet", reason: "other-home" });
    }
  });

  it("refuses a path under this home's preparations that is not one packet's repository", () => {
    const shapes = [
      `${PREPARATIONS}/prep-1/repo/.git/worktrees/x`,
      `${PREPARATIONS}/prep-1/other/.git`,
      `${PREPARATIONS}/../prep-1/repo/.git`,
      `${PREPARATIONS}/./repo/.git`,
      `${PREPARATIONS}//repo/.git`,
      `${PREPARATIONS}/prep-1/repo/.git/`,
      `${PREPARATIONS}/prep-1/repo`,
    ];
    expect(shapes.length).toBeGreaterThan(0);
    for (const commonGitDir of shapes) {
      expect(
        decidePacketPoolIdentity({
          commonGitDir,
          poolRoot: `${POOLS}/${snapshotPoolKey({ commonGitDir })}`,
          preparationsRoot: PREPARATIONS,
        }),
      ).toStrictEqual({ kind: "not-packet", reason: "wrong-shape" });
    }
  });

  it("refuses a pool directory its identity's key does not name", () => {
    expect(
      decidePacketPoolIdentity({
        commonGitDir: gitDirOf({ id: "prep-1" }),
        poolRoot: poolOf({ id: "prep-2" }),
        preparationsRoot: PREPARATIONS,
      }),
    ).toStrictEqual({ kind: "not-packet", reason: "wrong-key" });
  });
});

describe("decideDescriptionReviewReap", () => {
  it("takes a spent preparation and its idle pool, deregistering through a repository still there", () => {
    const plan = unwrap(
      decideDescriptionReviewReap({
        facts: {
          pools: [packetPool({ id: "a", repository: { kind: "present", proven: true } })],
          preparations: [recorded({ id: "a" })],
          receipts: [receipt({ id: "a", schemaVersion: 4, verdict: "CLEAN" })],
        },
      }),
    );
    expect(plan.poolsToTake).toStrictEqual([
      {
        commonGitDir: gitDirOf({ id: "a" }),
        poolRoot: poolOf({ id: "a" }),
        preparationId: "a",
        repository: { kind: "present", repoRoot: `${PREPARATIONS}/a/repo` },
      },
    ]);
    expect(plan.preparationsToTake).toStrictEqual([
      { manifestSha256: MANIFEST_SHA, preparationId: "a", reason: "self-contained-receipt" },
    ]);
  });

  it("takes a pool whose preparation is already gone, against the common git dir it named", () => {
    const plan = unwrap(
      decideDescriptionReviewReap({ facts: { pools: [packetPool({ id: "gone" })], preparations: [], receipts: [] } }),
    );
    expect(plan.poolsToTake).toStrictEqual([
      {
        commonGitDir: gitDirOf({ id: "gone" }),
        poolRoot: poolOf({ id: "gone" }),
        preparationId: "gone",
        repository: { commonGitDir: gitDirOf({ id: "gone" }), kind: "gone" },
      },
    ]);
    expect(plan.preparationsToTake).toStrictEqual([]);
  });

  it("takes an idle pool of a preparation it keeps, since a later pass remints it", () => {
    const plan = unwrap(
      decideDescriptionReviewReap({
        facts: {
          pools: [packetPool({ id: "waiting", repository: { kind: "present", proven: true } })],
          preparations: [recorded({ id: "waiting" })],
          receipts: [],
        },
      }),
    );
    expect(plan.poolsToTake.map((pool) => pool.preparationId)).toStrictEqual(["waiting"]);
    expect([plan.preparationsToTake, plan.retained.noReceipt]).toStrictEqual([[], 1]);
  });

  it("keeps a whole pool, and the spent preparation behind it, while any slot is live or unknown", () => {
    const blocked = [
      packetPool({ id: "live", slots: [FREE, { kind: "blocked", reason: "live-holder" }] }),
      packetPool({ id: "odd", slots: [{ kind: "blocked", reason: "unknown-marker" }] }),
      packetPool({ id: "minting", unexpectedEntries: [".mint-abc"] }),
    ];
    const plan = unwrap(
      decideDescriptionReviewReap({
        facts: {
          pools: blocked,
          preparations: [recorded({ id: "live" }), recorded({ id: "odd" }), recorded({ id: "minting" })],
          receipts: ["live", "odd", "minting"].map((id) => receipt({ id, schemaVersion: 4, verdict: "BROKEN" })),
        },
      }),
    );
    expect([plan.poolsToTake, plan.preparationsToTake]).toStrictEqual([[], []]);
    expect([plan.retained.liveOrUnknownPool, plan.retained.heldByPool]).toStrictEqual([3, 3]);
  });

  it("keeps a pool whose repository is there but is not the packet its preparation recorded", () => {
    const plan = unwrap(
      decideDescriptionReviewReap({
        facts: {
          pools: [packetPool({ id: "replaced", repository: { kind: "present", proven: false } })],
          preparations: [recorded({ id: "replaced" })],
          receipts: [receipt({ id: "replaced", schemaVersion: 4, verdict: "CLEAN" })],
        },
      }),
    );
    expect([plan.poolsToTake, plan.preparationsToTake]).toStrictEqual([[], []]);
    expect([plan.retained.unprovenPool, plan.retained.heldByPool]).toStrictEqual([1, 1]);
  });

  it("keeps a spent preparation while a tree outside every taken pool is registered against its packet", () => {
    const elsewhere = { kind: "read", trees: ["/other-temp/slopweaver-snap-pool/abc/slot-0/tree"] } as const;
    const fresh = { kind: "read", trees: ["/t/slopweaver-snap-x/tree"] } as const;
    const plan = unwrap(
      decideDescriptionReviewReap({
        facts: {
          pools: [],
          preparations: [
            recorded({ id: "elsewhere", registeredTrees: elsewhere }),
            recorded({ id: "fresh", registeredTrees: fresh }),
          ],
          receipts: ["elsewhere", "fresh"].map((id) => receipt({ id, schemaVersion: 4, verdict: "CLEAN" })),
        },
      }),
    );
    expect([plan.preparationsToTake, plan.retained.heldByTree]).toStrictEqual([[], 2]);
  });

  it("keeps a spent preparation whose registrations could not be read, since unknown is live", () => {
    const unknown = { detail: "ENOENT: gitdir", kind: "unreadable" } as const;
    const plan = unwrap(
      decideDescriptionReviewReap({
        facts: {
          pools: [],
          preparations: [recorded({ id: "a", registeredTrees: unknown })],
          receipts: [receipt({ id: "a", schemaVersion: 4, verdict: "BROKEN" })],
        },
      }),
    );
    expect([plan.preparationsToTake, plan.retained.heldByTree]).toStrictEqual([[], 1]);
  });

  it("takes a spent preparation whose only registered trees sit in the pool it takes, spelled under /private", () => {
    const slots = { kind: "read", trees: [`/private${poolOf({ id: "a" })}/slot-0/tree`] } as const;
    const plan = unwrap(
      decideDescriptionReviewReap({
        facts: {
          pools: [packetPool({ id: "a", repository: { kind: "present", proven: true } })],
          preparations: [recorded({ id: "a", registeredTrees: slots })],
          receipts: [receipt({ id: "a", schemaVersion: 4, verdict: "CLEAN" })],
        },
      }),
    );
    expect([plan.preparationsToTake.map((one) => one.preparationId), plan.retained.heldByTree]).toStrictEqual([
      ["a"],
      0,
    ]);
  });

  it("counts every kept preparation and pool by why, and takes the rest", () => {
    const plan = unwrap(
      decideDescriptionReviewReap({
        facts: {
          pools: [
            { kind: "not-packet", poolRoot: `${POOLS}/0123456789abcdef`, reason: "other-home" },
            { kind: "not-packet", poolRoot: `${POOLS}/fedcba9876543210`, reason: "no-identity" },
          ],
          preparations: [
            recorded({ id: "none" }),
            recorded({ id: "legacy-clean" }),
            recorded({ id: "legacy-broken" }),
            recorded({ id: "fresh" }),
            { kind: "unrecorded", preparationId: "writing" },
            { kind: "unreadable", preparationId: "schema-one" },
          ],
          receipts: [
            receipt({ id: "schema-one", schemaVersion: 4, verdict: "CLEAN" }),
            receipt({ id: "legacy-clean", schemaVersion: 3, verdict: "CLEAN" }),
            receipt({ id: "legacy-broken", schemaVersion: 2, verdict: "BROKEN" }),
            receipt({ id: "fresh", schemaVersion: 4, verdict: "CLEAN" }),
          ],
        },
      }),
    );
    expect(plan.preparationsToTake.map((one) => [one.preparationId, one.reason])).toStrictEqual([
      ["legacy-broken", "broken-packet-receipt"],
      ["fresh", "self-contained-receipt"],
    ]);
    expect(plan.retained).toStrictEqual({
      cleanPacketReceipt: 1,
      heldByPool: 0,
      heldByTree: 0,
      ineligiblePool: 2,
      liveOrUnknownPool: 0,
      noReceipt: 1,
      unprovenPool: 0,
      unreadable: 1,
      unrecorded: 1,
    });
  });

  it("removes nothing when a receipt is not of the preparation it names", () => {
    const failure = unwrapErr(
      decideDescriptionReviewReap({
        facts: {
          pools: [packetPool({ id: "other" })],
          preparations: [recorded({ id: "a" })],
          receipts: [receipt({ id: "a", manifestSha256: "9".repeat(64), schemaVersion: 4, verdict: "CLEAN" })],
        },
      }),
    );
    expect(failure.code).toBe("REAP_RECEIPT_MISMATCH");
    expect(failure.message).toBe("nothing was removed: preparation a is not the packet receipt receipt-a reviewed");
  });

  it("removes nothing when two receipts name one preparation, or one names a preparation still being written", () => {
    const twice = unwrapErr(
      decideDescriptionReviewReap({
        facts: {
          pools: [],
          preparations: [recorded({ id: "a" })],
          receipts: [
            receipt({ id: "a", schemaVersion: 4, verdict: "CLEAN" }),
            receipt({ id: "a", schemaVersion: 4, verdict: "BROKEN" }),
          ],
        },
      }),
    );
    const unrecorded = unwrapErr(
      decideDescriptionReviewReap({
        facts: {
          pools: [],
          preparations: [{ kind: "unrecorded", preparationId: "a" }],
          receipts: [receipt({ id: "a", schemaVersion: 4, verdict: "CLEAN" })],
        },
      }),
    );
    expect(twice.message).toBe(
      "nothing was removed: preparation a is named by 2 receipts, so which review owns it is not known",
    );
    expect(unrecorded.message).toBe("nothing was removed: preparation a has no record, yet receipt receipt-a names it");
  });
});

describe("treesOutsidePools", () => {
  it("answers the trees under no pool root, reading /private/var and /var as one and a sibling prefix as outside", () => {
    expect(
      treesOutsidePools({
        poolRoots: ["/var/folders/x/T/slopweaver-snap-pool/abc"],
        trees: [
          "/private/var/folders/x/T/slopweaver-snap-pool/abc/slot-0/tree",
          "/var/folders/x/T/slopweaver-snap-pool/abcd/slot-0/tree",
          "/var/folders/x/T/slopweaver-snap-1/tree",
        ],
      }),
    ).toStrictEqual([
      "/var/folders/x/T/slopweaver-snap-pool/abcd/slot-0/tree",
      "/var/folders/x/T/slopweaver-snap-1/tree",
    ]);
  });

  it("answers every tree when the plan takes no pool, and none when there are none", () => {
    expect([
      treesOutsidePools({ poolRoots: [], trees: ["/t/a/tree"] }),
      treesOutsidePools({ poolRoots: ["/t/p"], trees: [] }),
    ]).toStrictEqual([["/t/a/tree"], []]);
  });
});

describe("DescriptionReviewReapErrors", () => {
  it("words each removal failure with the preparation it kept or lost", () => {
    const preparationId = "a";
    expect(
      [
        DescriptionReviewReapErrors.ledgerFailed({ detail: "EACCES", preparationId }),
        DescriptionReviewReapErrors.poolBlocked({ code: "POOL_SLOT_HELD", detail: "slot 0", preparationId }),
        DescriptionReviewReapErrors.preparationRemoveFailed({ detail: "EBUSY", preparationId }),
        DescriptionReviewReapErrors.poolAppeared({ preparationId }),
        DescriptionReviewReapErrors.treeRegistered({ preparationId }),
        DescriptionReviewReapErrors.leftAside({ detail: "ENOTEMPTY", preparationId, trash: "/p/.trash-1" }),
        DescriptionReviewReapErrors.witnessFailed({ detail: "a is still there", preparationId }),
        DescriptionReviewReapErrors.scanFailed({ detail: "the pools directory is a link" }),
      ].map((error) => [error.code, error.message]),
    ).toStrictEqual([
      ["REAP_LEDGER_FAILED", "preparation a was removed but its reclaim-ledger row could not be written (EACCES)"],
      [
        "REAP_POOL_BLOCKED",
        "preparation a was kept because its snapshot pool was not removed (POOL_SLOT_HELD: slot 0)",
      ],
      ["REAP_PREPARATION_REMOVE_FAILED", "preparation a could not be removed (EBUSY)"],
      ["REAP_POOL_APPEARED", "preparation a was put back: a snapshot pool keyed to its packet appeared before removal"],
      [
        "REAP_TREE_REGISTERED",
        "preparation a was put back: a tree registered against its packet is still there, or a registration could not be read",
      ],
      [
        "REAP_LEFT_ASIDE",
        "preparation a was stopped after its rename and is left at /p/.trash-1 (ENOTEMPTY); every later count keeps it",
      ],
      ["REAP_WITNESS_FAILED", "preparation a's removal witness failed: a is still there"],
      ["REAP_SCAN_FAILED", "nothing was removed: the pools directory is a link"],
    ]);
  });
});
