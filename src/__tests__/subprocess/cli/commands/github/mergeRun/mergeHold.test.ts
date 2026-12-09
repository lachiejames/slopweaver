/**
 * The `github merge` effectful shell under a standing merge hold. Fast tests inject plain fake edges (no mocks):
 * the hold register, journal and stream are plain objects of functions, and a register that cannot be read refuses
 * the merge — it fails closed.
 */
import { describe, expect, it } from "vitest";
import { type GithubMergeDeps, runGithubMerge } from "../../../../../../cli/commands/github/mergeRun.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../../../cli/exitCodes.js";
import { err, ok, type Result } from "../../../../../../lib/result.js";
import { unmeasurable } from "../../../../../../measurement/status.js";
import { DEFAULT_HOLD_STALE_MINUTES, type MergeHold } from "../../../../../../outbound/github/mergeHold.js";
import { type MergeHoldStoreError, MergeHoldStoreErrors } from "../../../../../../outbound/github/mergeHoldErrors.js";
import type { MergeHoldRead } from "../../../../../../outbound/github/mergeHoldStore.js";
import { capturingOut, depsWith, VERB_ARGV } from "./harness.js";

/** The hold the merge-hold cases start from — one pull request of `owner/name`, placed five minutes before the test clock. */
function heldPr32(): MergeHold {
  return {
    atIso: "2026-08-28T01:55:00.000Z",
    holder: "another-session",
    pr: 32,
    repo: "owner/name",
    staleMinutes: DEFAULT_HOLD_STALE_MINUTES,
    staleWarnedAtIso: undefined,
    why: "rebase hell — main moved twice under it",
  };
}

/** A seam no case here may reach: it throws, naming what reaching it would have meant. */
function unexpected({ what }: { what: string }): never {
  throw new Error(what);
}

/**
 * The hold edges over one register read, with every write seam failing loudly.
 *
 * Loudly on purpose: the holds in these cases are FRESH, so a merge that reads them must neither warn about
 * them nor rewrite the register. A silent fake would let either regress unnoticed.
 *
 * @param read what the register read answers
 */
function holdDepsWith({
  read,
}: {
  read: () => Promise<Result<MergeHoldRead, MergeHoldStoreError>>;
}): GithubMergeDeps["hold"] {
  return {
    events: {
      advanceCursor: () => unexpected({ what: "a fresh hold moves no cursor" }),
      append: () => unexpected({ what: "a fresh hold publishes nothing" }),
      readAfter: () => unexpected({ what: "a merge reads no stream" }),
      readCursor: () => unexpected({ what: "a merge reads no cursor" }),
      readTail: () => unexpected({ what: "a merge reads no stream" }),
    },
    holdLedger: {
      append: () => unexpected({ what: "a fresh hold journals nothing" }),
      recent: () => unexpected({ what: "a merge reads no journal" }),
    },
    holderLive: () => unmeasurable<boolean>({ why: "this fake asks no registry" }),
    holds: {
      read,
      replace: () => unexpected({ what: "consulting a fresh hold must not rewrite the register" }),
    },
    nowIso: () => "2026-08-28T02:00:00.000Z",
    out: () => undefined,
    sessionId: () => undefined,
  };
}

/** The hold edges over a register standing at `holds`. */
function standing({ holds }: { holds: readonly MergeHold[] }): GithubMergeDeps["hold"] {
  return holdDepsWith({ read: () => Promise.resolve(ok({ holds, revision: 1 })) });
}

describe("the merge hold", () => {
  it("refuses a merge for a pull request the hold does not name, before resolving the repository", async () => {
    const captured = capturingOut();
    const code = await runGithubMerge({
      argv: [...VERB_ARGV, "--number", "41"],
      deps: depsWith({
        hold: standing({ holds: [heldPr32()] }),
        out: captured.out,
        resolveRepoRoot: () => {
          throw new Error("the hold refuses before any git work happens");
        },
      }),
    });

    expect(code).toBe(EXIT_ERROR);
    expect(captured.lines[0]).toContain("owner/name#32 owns the merge queue, and this invocation is for #41");
    expect(captured.lines[1]).toBe("refused: why: rebase hell — main moved twice under it");
  });

  it("refuses a report that names no pull request, since it cannot be shown to be the held one", async () => {
    const captured = capturingOut();
    const code = await runGithubMerge({
      argv: [...VERB_ARGV],
      deps: depsWith({ hold: standing({ holds: [heldPr32()] }), out: captured.out }),
    });

    expect(code).toBe(EXIT_ERROR);
    expect(captured.lines.some((line) => line.includes("--number <n>"))).toBe(true);
  });

  it("lets the HELD pull request through, and says the hold is not blocking it", async () => {
    const captured = capturingOut();
    const code = await runGithubMerge({
      argv: [...VERB_ARGV, "--number", "32"],
      deps: depsWith({ hold: standing({ holds: [heldPr32()] }), out: captured.out }),
    });

    expect(code).toBe(EXIT_OK);
    expect(captured.lines[0]).toContain("this IS the held pull request owner/name#32");
    expect(captured.lines.some((line) => line.startsWith("clean:"))).toBe(true);
  });

  it("leaves a merge in a DIFFERENT repository untouched", async () => {
    const captured = capturingOut();
    const code = await runGithubMerge({
      argv: [...VERB_ARGV, "--number", "41"],
      deps: depsWith({
        hold: standing({ holds: [{ ...heldPr32(), repo: "owner/other" }] }),
        out: captured.out,
      }),
    });

    expect(code).toBe(EXIT_OK);
    expect(captured.lines[0]).toBe("slopweaver github merge — owner/name  feature -> main");
  });

  it("says nothing at all about a hold when none stands", async () => {
    const captured = capturingOut();
    const code = await runGithubMerge({
      argv: [...VERB_ARGV, "--number", "41"],
      deps: depsWith({ hold: standing({ holds: [] }), out: captured.out }),
    });

    expect(code).toBe(EXIT_OK);
    expect(captured.lines.some((line) => line.includes("merge hold"))).toBe(false);
  });

  it("refuses the merge when the hold register cannot be read, before resolving the repository", async () => {
    const captured = capturingOut();
    const outage = MergeHoldStoreErrors.storeUnavailable({ doing: "be opened", reason: "connect ECONNREFUSED" });
    const code = await runGithubMerge({
      argv: [...VERB_ARGV, "--number", "41"],
      deps: depsWith({
        hold: holdDepsWith({ read: () => Promise.resolve(err(outage)) }),
        out: captured.out,
        resolveRepoRoot: () => {
          throw new Error("an unreadable hold refuses before any git work happens");
        },
      }),
    });

    expect(code).toBe(EXIT_ERROR);
    expect(captured.lines).toEqual([`refused: ${outage.message}`]);
  });
});
