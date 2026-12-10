/**
 * The rebuildable files that left `$SLOPWEAVER_HOME/live` (`../../homeCache.ts`): every one resolves under
 * `<cache>/homes/<home key>`, keyed exactly as the runtime directory is, and none under the home.
 */
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { homeCachePaths, homeCachePathsUnder } from "../../homeCache.js";
import { unwrap, unwrapErr } from "../../lib/result.js";
import { homeKeyOf } from "../../stateRuntime.js";

let home: string;
let cacheRoot: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "cache-home-"));
  cacheRoot = mkdtempSync(join(tmpdir(), "cache-root-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
  rmSync(cacheRoot, { force: true, recursive: true });
});

/**
 * Every leaf path of a nested path record.
 *
 * @returns each string the record holds, however deep
 */
function leaves({ record }: { record: Record<string, unknown> }): string[] {
  return Object.values(record).flatMap((value) =>
    typeof value === "string" ? [value] : leaves({ record: value as Record<string, unknown> }),
  );
}

describe("homeCachePathsUnder", () => {
  it("names every rebuildable file under the directory it is handed", () => {
    expect(homeCachePathsUnder({ directory: "/c/h" })).toEqual({
      chatgptConversations: "/c/h/chatgpt-conversations",
      codexArtifacts: "/c/h/codex-artifacts",
      devLintGateSecondsJson: "/c/h/dev-lint-gate-seconds.json",
      fathomDir: "/c/h/fathom",
      frictionReviewPublishedJson: "/c/h/friction-review-published.json",
      githubPrStateDir: "/c/h/github-pr-state",
      gmail: {
        attachments: "/c/h/gmail/attachments",
        cardMail: "/c/h/gmail/card-mail",
        triageJson: "/c/h/gmail/triage.json",
      },
      hygiene: {
        cycleReconcile: "/c/h/hygiene/cycle-reconcile.json",
        githubLanding: "/c/h/hygiene/github-landing.json",
        root: "/c/h/hygiene",
        sweepBoard: "/c/h/hygiene/sweep-board.jsonl",
        sweepBoardCensus: "/c/h/hygiene/sweep-board-census.json",
      },
      machineSeriesJsonl: "/c/h/machine-series.jsonl",
      outlookAttachments: "/c/h/outlook-attachments",
      root: "/c/h",
      slack: {
        awaitingJson: "/c/h/slack/awaiting.json",
        channelMedia: "/c/h/slack/channel-media",
        fileReads: "/c/h/slack/file-reads",
        findingFollowupsJson: "/c/h/slack/finding-followups.json",
        owedJson: "/c/h/slack/owed.json",
        threadFiles: "/c/h/slack/thread-files",
      },
      talkPackJson: "/c/h/talk/pack.json",
    });
  });
});

describe("homeCachePaths", () => {
  it("keys the home's directory by its real path, so two spellings of one home share it", () => {
    const linked = join(dirname(home), `${home.split("/").at(-1)!}-link`);
    symlinkSync(home, linked);
    const viaLink = unwrap(homeCachePaths({ cacheRoot, home: linked })).root;
    rmSync(linked, { force: true });
    const direct = unwrap(homeCachePaths({ cacheRoot, home })).root;
    expect([direct, viaLink]).toEqual([
      join(cacheRoot, "homes", homeKeyOf({ realHome: realpathSync(home) })),
      join(cacheRoot, "homes", homeKeyOf({ realHome: realpathSync(home) })),
    ]);
  });

  it("puts no leaf under the home", () => {
    const all = leaves({ record: { ...unwrap(homeCachePaths({ cacheRoot, home })) } });
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((path) => !relative(realpathSync(home), path).startsWith(".."))).toEqual([]);
  });

  it("gives two homes two directories", () => {
    const other = mkdtempSync(join(tmpdir(), "cache-other-"));
    const mine = unwrap(homeCachePaths({ cacheRoot, home })).root;
    const theirs = unwrap(homeCachePaths({ cacheRoot, home: other })).root;
    rmSync(other, { force: true, recursive: true });
    expect(mine).not.toBe(theirs);
  });

  it("refuses a cache root inside the home, made or not yet made, which would write the home's files back into it", () => {
    const made = join(home, "live");
    mkdirSync(made);
    const refusedMade = unwrapErr(homeCachePaths({ cacheRoot: made, home }));
    const refusedUnmade = unwrapErr(homeCachePaths({ cacheRoot: join(home, "later", "cache"), home }));
    const refusedHome = unwrapErr(homeCachePaths({ cacheRoot: home, home }));
    expect([refusedMade.code, refusedUnmade.code, refusedHome.code]).toEqual([
      "HOME_CACHE_UNAVAILABLE",
      "HOME_CACHE_UNAVAILABLE",
      "HOME_CACHE_UNAVAILABLE",
    ]);
    expect(refusedMade.message).toContain("is inside the home");
    expect(existsSync(join(home, "later"))).toBe(false);
  });

  it("refuses a home with no real path", () => {
    const refused = unwrapErr(homeCachePaths({ cacheRoot, home: join(home, "absent") }));
    expect(refused.code).toBe("HOME_CACHE_UNAVAILABLE");
    expect(refused.message).toContain("has no real path");
  });
});
