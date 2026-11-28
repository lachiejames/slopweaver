/**
 * `github pr review-reap` over a synthetic home and pool parent: the count removes nothing, `--apply` removes what
 * the count named, and a refused scan exits 1 with nothing removed.
 */

import { existsSync, mkdirSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  type GithubPrReviewReapDeps,
  runGithubPrReviewReap,
} from "../../../../../cli/commands/github/prDescriptionReviewReapRun.js";
import { preparationsDirectory } from "../../../../../outbound/github/descriptionReviewStore.js";
import {
  leaseReapPool,
  reapLedgerClasses,
  reapScratchDir,
  reapWorld,
  releaseReapFixtures,
  selfContainedReapReceipt,
  storeReapReceipt,
  writeReapPreparation,
} from "../../../../descriptionReviewReapFixture.js";
import { REAL_GIT_TIMEOUT_MS } from "../../../../tempGitRepo.js";

afterEach(() => {
  releaseReapFixtures();
});

/** Edges over a pool parent, capturing both output channels. */
function edges({ poolParent }: { poolParent: string }): {
  deps: GithubPrReviewReapDeps;
  out: string[];
  diagnostics: string[];
} {
  const out: string[] = [];
  const diagnostics: string[] = [];
  return {
    deps: {
      env: {},
      nowIso: () => "2026-11-29T00:00:00.000Z",
      out: ({ line }) => {
        out.push(line);
      },
      poolParent,
      writeDiagnostic: ({ line }) => {
        diagnostics.push(line);
      },
    },
    diagnostics,
    out,
  };
}

/** A home holding one reviewed packet whose pool is idle; its paths. */
function reviewedPacket(): {
  home: string;
  poolParent: string;
  ledgerPath: string;
  poolRoot: string;
  repoRoot: string;
} {
  const { home, ledgerPath, poolParent } = reapWorld();
  const { preparation, repoRoot } = writeReapPreparation({ home, preparationId: "prep-a" });
  storeReapReceipt({ home, receipt: selfContainedReapReceipt({ preparation, verdict: "CLEAN" }) });
  const poolRoot = leaseReapPool({ keep: false, poolParent, repoRoot });
  return { home, ledgerPath, poolParent, poolRoot, repoRoot };
}

describe("github pr review-reap", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("counts without --apply and removes nothing", () => {
    const { home, ledgerPath, poolParent, poolRoot, repoRoot } = reviewedPacket();
    const { deps, out } = edges({ poolParent });

    const code = runGithubPrReviewReap({ deps, rest: ["--home", home] });

    expect(code).toBe(0);
    expect(out[0]).toBe("review-reap: would remove 1 snapshot pool(s) and 1 spent preparation(s)");
    expect(out.at(-1)).toBe("  nothing was removed: re-run with --apply");
    expect([existsSync(poolRoot), existsSync(repoRoot), existsSync(ledgerPath)]).toEqual([true, true, false]);
  });

  it("removes what the count named with --apply, and journals each", () => {
    const { home, ledgerPath, poolParent, poolRoot, repoRoot } = reviewedPacket();
    const { deps, out } = edges({ poolParent });

    const code = runGithubPrReviewReap({ deps, rest: ["--apply", "--home", home] });

    expect(code).toBe(0);
    expect(out.at(-1)).toContain("  removed 1 pool(s) and 1 preparation(s), freeing ");
    expect(out.at(-1)).toContain("; 0 moved since the count and were kept");
    expect([existsSync(poolRoot), existsSync(repoRoot)]).toEqual([false, false]);
    expect(reapLedgerClasses({ ledgerPath })).toEqual([
      "snapshot-pool/description-review-pool",
      "pr-description-reviews/spent-preparation",
    ]);
  });

  it("prints one JSON document with --json", () => {
    const { home, poolParent } = reviewedPacket();
    const { deps, out } = edges({ poolParent });

    const code = runGithubPrReviewReap({ deps, rest: ["--json", "--home", home] });

    const report = JSON.parse(out[0]!) as { apply: boolean; plan: { preparationsToTake: unknown[] } };
    expect([code, out.length, report.apply, report.plan.preparationsToTake.length]).toEqual([0, 1, false, 1]);
  });

  it("exits 1 with nothing removed when the scan is refused", () => {
    const { home, poolParent } = reapWorld();
    mkdirSync(join(preparationsDirectory({ home }), ".."), { recursive: true });
    symlinkSync(reapScratchDir({ prefix: "sw-reap-linked-" }), preparationsDirectory({ home }));
    const { deps, diagnostics, out } = edges({ poolParent });

    const code = runGithubPrReviewReap({ deps, rest: ["--apply", "--home", home] });

    expect([code, out.length]).toEqual([1, 0]);
    expect(diagnostics[0]).toContain("nothing was removed: the preparations directory ");
  });

  it("refuses an unknown flag with the usage line", () => {
    const { deps, diagnostics } = edges({ poolParent: reapScratchDir({ prefix: "sw-reap-pool-" }) });

    const code = runGithubPrReviewReap({ deps, rest: ["--force"] });

    expect(code).toBe(2);
    expect(diagnostics.at(-1)).toContain("usage: slopweaver github pr review-reap ");
  });
});
