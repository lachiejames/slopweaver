/**
 * `github release`'s effectful shell, and the narrow release `github merge --admin` calls, over the REAL hold register,
 * hold journal and supervisor stream ports on in-memory stores (`./holdRunHarness.ts`) — no mocks. A test asserts
 * what was WRITTEN, JOURNALLED and PUBLISHED by reading each store back, rather than what was printed about it.
 *
 * Every store is in memory, so the home is only the key each one is addressed by: a path nothing creates, which a
 * retired-file import reads as absent exactly as it reads a fresh directory.
 */
import { describe, expect, it } from "vitest";

import type { MergeHoldDeps } from "../../../../../cli/commands/github/holdDeps.js";
import {
  releaseHeldPullRequest,
  releaseHold,
  runGithubRelease,
} from "../../../../../cli/commands/github/releaseRun.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../../cli/exitCodes.js";
import type { SupervisorEvent } from "../../../../../events/event.js";
import type { HoldLedgerRow } from "../../../../../outbound/github/holdLedger.js";
import { DEFAULT_HOLD_STALE_MINUTES, type MergeHold } from "../../../../../outbound/github/mergeHold.js";
import { MergeHoldStoreErrors } from "../../../../../outbound/github/mergeHoldErrors.js";
import { type MemoryMergeHoldDeps, unavailableMergeHoldPort } from "../../../../mergeHoldFake.js";
import { FIXTURE_OUTAGE_REASON } from "../../../../singletonRegisterFixture.js";
import {
  FRESH,
  fixtureHold,
  holdHarness,
  journalledRows,
  NOW,
  publishedEvents,
  racedAfterReadDeps,
  storedHolds,
} from "./holdRunHarness.js";

const home = "/nonexistent/slopweaver-release-run-home";

/** One standing hold; a case overrides only the field it is about. */
function hold(over: Partial<MergeHold> = {}): MergeHold {
  return fixtureHold({ over });
}

/** The edges over in-memory stores seeded with a starting set of holds, defaulting the clock. */
function harness({
  holds = [],
  nowIso = NOW,
}: { holds?: readonly MergeHold[]; nowIso?: string } = {}): MemoryMergeHoldDeps {
  return holdHarness({ holds, home, nowIso });
}

/** The holds the register now stands at. */
function stored({ h }: { h: MemoryMergeHoldDeps }): Promise<readonly MergeHold[]> {
  return storedHolds({ h, home });
}

/** Every event the supervisor stream now holds, oldest first. */
function published({ h }: { h: MemoryMergeHoldDeps }): Promise<readonly SupervisorEvent[]> {
  return publishedEvents({ h, home });
}

/** Every row the hold journal now holds, oldest first. */
function journalled({ h }: { h: MemoryMergeHoldDeps }): Promise<readonly HoldLedgerRow[]> {
  return journalledRows({ h, home });
}

/** The same edges, with another writer moving the register right after this run's read. */
function racedAfterRead({ deps, h }: { deps: MergeHoldDeps; h: MemoryMergeHoldDeps }): MergeHoldDeps {
  return racedAfterReadDeps({ deps, h, home });
}

/** A full `github release` argv, since the verb slices four leading tokens off it. */
function releaseArgv({ rest }: { rest: readonly string[] }): readonly string[] {
  return ["node", "slopweaver", "github", "release", ...rest, "--home", home];
}

describe("runGithubRelease", () => {
  it("clears the hold and publishes `released` with the landed commit", async () => {
    const h = harness({ holds: [hold()] });

    const code = await runGithubRelease({
      argv: releaseArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--sha", "abc1234"] }),
      deps: h.deps,
    });

    expect(code).toBe(EXIT_OK);
    expect(await stored({ h })).toEqual([]);
    expect((await published({ h }))[0]!.why).toContain("landed as abc1234");
  });

  it("says so plainly when no landed commit was recorded", async () => {
    const h = harness({ holds: [hold()] });

    await runGithubRelease({ argv: releaseArgv({ rest: ["--pr", "32", "--repo", "owner/name"] }), deps: h.deps });

    expect((await published({ h }))[0]!.why).toContain("no landed commit was recorded");
  });

  it("refuses to release a hold held for a DIFFERENT pull request", async () => {
    const h = harness({ holds: [hold()] });

    const code = await runGithubRelease({
      argv: releaseArgv({ rest: ["--pr", "41", "--repo", "owner/name"] }),
      deps: h.deps,
    });

    expect(code).toBe(EXIT_ERROR);
    expect(await stored({ h })).toEqual([hold()]);
    expect(await published({ h })).toEqual([]);
  });

  it("succeeds quietly when nothing is held, so a release is safe to run twice", async () => {
    const h = harness();

    const code = await runGithubRelease({
      argv: releaseArgv({ rest: ["--pr", "32", "--repo", "owner/name"] }),
      deps: h.deps,
    });

    expect(code).toBe(EXIT_OK);
    expect(h.lines).toEqual(["no merge hold stands on owner/name."]);
  });

  it("refuses when another release landed between its read and its write, journalling nothing", async () => {
    const h = harness({ holds: [hold()] });

    const code = await runGithubRelease({
      argv: releaseArgv({ rest: ["--pr", "32", "--repo", "owner/name"] }),
      deps: racedAfterRead({ deps: h.deps, h }),
    });

    expect(code).toBe(EXIT_ERROR);
    expect(h.lines).toEqual([`refused: ${MergeHoldStoreErrors.revisionConflict({ expectedRevision: 1 }).message}`]);
    expect(await journalled({ h })).toEqual([]);
  });

  it("journals a `released` row carrying the duration and the landed commit", async () => {
    const h = harness({ holds: [hold()] });

    await runGithubRelease({
      argv: releaseArgv({ rest: ["--pr", "32", "--repo", "owner/name", "--sha", "abc1234"] }),
      deps: h.deps,
    });

    expect((await journalled({ h })).filter((row) => row.kind === "released")).toEqual([
      {
        atIso: NOW,
        heldAtIso: "2026-08-28T01:00:00.000Z",
        heldMinutes: 60,
        holder: "a-session",
        kind: "released",
        pr: 32,
        repo: "owner/name",
        schemaVersion: 1,
        sha: "abc1234",
        staleMinutes: DEFAULT_HOLD_STALE_MINUTES,
        why: "rebase hell",
      },
    ]);
  });

  it("journals no `released` row for a release it refused", async () => {
    const h = harness({ holds: [hold()], nowIso: FRESH });

    await runGithubRelease({ argv: releaseArgv({ rest: ["--pr", "41", "--repo", "owner/name"] }), deps: h.deps });

    expect(await journalled({ h })).toEqual([]);
  });

  it("leaves another repository's hold exactly where it is", async () => {
    const h = harness({ holds: [hold(), hold({ pr: 7, repo: "owner/other" })] });

    await releaseHold({ deps: h.deps, home, pr: 32, repo: "owner/name", sha: undefined });

    expect(await stored({ h })).toEqual([hold({ pr: 7, repo: "owner/other" })]);
  });
});

describe("releaseHeldPullRequest", () => {
  it("clears the hold when the merge that landed WAS the held pull request", async () => {
    const h = harness({ holds: [hold()] });

    await releaseHeldPullRequest({ deps: h.deps, home, pr: 32, repo: "owner/name", sha: "abc1234" });

    expect(await stored({ h })).toEqual([]);
  });

  it("leaves a hold standing when some OTHER pull request merged past it", async () => {
    const h = harness({ holds: [hold()] });

    await releaseHeldPullRequest({ deps: h.deps, home, pr: 41, repo: "owner/name", sha: "abc1234" });

    expect(await stored({ h })).toEqual([hold()]);
    expect(h.lines).toEqual([]);
  });

  it("says nothing at all when no hold stood, so an ordinary merge stays quiet", async () => {
    const h = harness();

    await releaseHeldPullRequest({ deps: h.deps, home, pr: 32, repo: "owner/name", sha: "abc1234" });

    expect(h.lines).toEqual([]);
    expect(await published({ h })).toEqual([]);
  });

  it("warns, naming the release command, when the hold could not be read after the merge landed", async () => {
    const h = harness();

    await releaseHeldPullRequest({
      deps: { ...h.deps, holds: unavailableMergeHoldPort() },
      home,
      pr: 32,
      repo: "owner/name",
      sha: "abc1234",
    });

    expect(h.lines).toEqual([
      `warning: ${MergeHoldStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }).message} — ` +
        "if owner/name#32 held the queue, release it with `slopweaver github release --pr 32 --repo owner/name --sha abc1234`",
    ]);
  });
});
