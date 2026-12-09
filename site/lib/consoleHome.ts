/**
 * The console's one reading of the state home, and every path it serves from under it — the site's half of
 * `src/stateHome.ts`, which the site cannot import. `src/__tests__/unit/stateHome.guard.test.ts` refuses a home
 * path built anywhere else in `site/`, so a second resolution cannot drift from this one.
 *
 * The home is the one the console was STARTED with: `scripts/docs-site.sh` resolves `$SLOPWEAVER_HOME` the same
 * way. The console's saved readings and run records sit under the cache root, named by the launcher
 * (`./savedReadings.ts`, `src/cacheHome.ts`); the one rebuildable store it SERVES, the channel-media previews, is
 * found under the home's own cache directory by {@link consoleHomeCacheDir}.
 */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";

/**
 * The home this console was started with: `$SLOPWEAVER_HOME` when set and not blank, else `~/.slopweaver`.
 *
 * @returns the absolute home
 */
export function consoleHome(): string {
  const fromEnv = process.env["SLOPWEAVER_HOME"];
  if (fromEnv !== undefined && fromEnv.trim() !== "") {
    return resolve(fromEnv);
  }
  return join(homedir(), ".slopweaver");
}

/**
 * The cache root the CLI keeps rebuildable files under — the site's half of `src/cacheHome.ts`'s
 * `slopweaverCacheRootOf`, which the site cannot import (`__tests__/unit/consoleHomeCache.test.ts` holds the two to
 * agreement): `$SLOPWEAVER_CACHE_HOME` when set and not blank, else `~/Library/Caches/slopweaver` on darwin,
 * `$XDG_CACHE_HOME/slopweaver` or `~/.cache/slopweaver` elsewhere.
 *
 * @param env the environment to read, this process's by default
 * @param platform the operating system, which picks the default
 * @param userHome the user's own home directory
 * @returns the absolute cache root
 */
export function consoleCacheRoot({
  env = process.env,
  platform = process.platform,
  userHome = homedir(),
}: {
  env?: Readonly<Record<string, string | undefined>>;
  platform?: NodeJS.Platform;
  userHome?: string;
} = {}): string {
  const override = env["SLOPWEAVER_CACHE_HOME"];
  if (override !== undefined && override.trim() !== "") {
    return resolve(override);
  }
  if (platform === "darwin") {
    return join(userHome, "Library", "Caches", "slopweaver");
  }
  const xdg = env["XDG_CACHE_HOME"];
  if (xdg !== undefined && xdg.trim() !== "") {
    return join(resolve(xdg), "slopweaver");
  }
  return join(userHome, ".cache", "slopweaver");
}

/**
 * The directory the CLI keeps one home's rebuildable files in — the site's half of `src/homeCache.ts`'s
 * `homeCachePaths`: `<cache>/homes/<first 32 hex of the SHA-256 of the home's real path>`.
 *
 * @param home the state home; this console's own by default
 * @param cacheRoot the cache root; {@link consoleCacheRoot}'s by default
 * @returns the directory, or `undefined` when the home has no real path (so nothing was ever kept for it)
 */
export function consoleHomeCacheDir({
  home = consoleHome(),
  cacheRoot = consoleCacheRoot(),
}: { home?: string; cacheRoot?: string } = {}): string | undefined {
  let realHome: string;
  try {
    realHome = realpathSync(home);
  } catch {
    return undefined;
  }
  return join(cacheRoot, "homes", createHash("sha256").update(realHome, "utf8").digest("hex").slice(0, 32));
}

/**
 * The home a PROOF console's test calls are paid from: `$SLOPWEAVER_TALK_PLAN_HOME`, set only by `slopweaver desktop
 * e2e --proof-home` when it starts a worktree console on a fresh proof home, so the test instance's call routes its
 * paying plan from the owner's register, read in place, while its call file lands in the proof home. `undefined`
 * when unset, blank or relative — every console the owner runs — and then no call carries `--plan-home`.
 *
 * @param env the environment to read, this process's by default
 * @returns the absolute plan home, or `undefined`
 */
export function consoleTalkPlanHome({ env = process.env }: { env?: NodeJS.ProcessEnv } = {}): string | undefined {
  const fromEnv = env["SLOPWEAVER_TALK_PLAN_HOME"];
  if (fromEnv === undefined || fromEnv.trim() === "" || !isAbsolute(fromEnv)) {
    return undefined;
  }
  return fromEnv;
}

/**
 * The files one transcript batch can write, which the route announces before it spawns the verb (`./writerIntent.ts`):
 * the card-landing ledger (`src/talk/cardLandingStore.ts`) and the call's own file (`src/talk/callStore.ts`). The
 * ledger's intent goes up first and comes down last, since every fence waits on the ledger last
 * (`src/talk/writerRunIntent.ts`).
 *
 * @param callId the call the batch is for, already read as a v4 UUID
 * @returns both paths under {@link consoleHome}, named so the ledger's is never picked by position
 */
export function consoleTranscriptWrites({ callId }: { callId: string }): {
  readonly ledger: string;
  readonly call: string;
} {
  const home = consoleHome();
  return { call: join(home, "talk", "calls", `${callId}.jsonl`), ledger: join(home, "talk", "card-landings.jsonl") };
}

/**
 * The paths under {@link consoleHome} the console serves files from, each written by the CLI, plus the one ledger the
 * console writes itself.
 *
 * @param home the state home, given only by a test that writes into a throwaway one
 * @returns the pages directory (`src/pages/publish.ts`), the draft-media store (`src/admit/slackDraftMediaStore.ts`),
 *   the hand-step picture store (`src/hand/shotStore.ts`), and the console sync failure ledger the monitor sweep reads
 *   (`src/live/consoleSyncFailureStore.ts`) with its fallback at the home root for a row that ledger refused, both
 *   written by `./consoleSyncFailureAppend.ts` because the failure they record can be the CLI itself not starting;
 *   and the owner's private-terms file with its waiting proposals (`src/hygiene/privateTermsStore.ts`), read only by
 *   `./privateTermProposalRead.ts` for the open card that asks the owner to confirm them, and by
 *   `./privateTermsListRead.ts` for the open card carrying `private-terms:list`
 */
export function consoleHomePaths({ home = consoleHome() }: { home?: string } = {}): {
  readonly pages: string;
  readonly draftMedia: string;
  readonly handShots: string;
  readonly consoleSyncFailures: string;
  readonly consoleSyncFailureAppendFailures: string;
  readonly privateTerms: string;
  readonly privateTermProposals: string;
} {
  return {
    consoleSyncFailureAppendFailures: join(home, "console-sync-failure-append-failures.jsonl"),
    consoleSyncFailures: join(home, "live", "console-sync-failures.jsonl"),
    draftMedia: join(home, "queue", "slack-draft-media"),
    handShots: join(home, "hand-steps", "shots"),
    pages: join(home, "pages"),
    privateTermProposals: join(home, "hygiene", "private-term-proposals"),
    privateTerms: join(home, "hygiene", "private-terms.tsv"),
  };
}

/**
 * The secret holding the store's connection string, which the Queue's store listener reads when
 * `SLOPWEAVER_STORE_URL` is empty (`./storeQueuePostgres.ts`) — `src/store/config.ts`'s `STORE_URL_SECRET` under the
 * home's `secrets/`.
 *
 * @param home the home it sits under; this console's own by default
 * @returns the absolute path of `secrets/store-url`
 */
export function consoleStoreUrlSecret({ home = consoleHome() }: { home?: string } = {}): string {
  return join(home, "secrets", "store-url");
}

/**
 * One directory the Queue's change broker watches (`./liveChangesServer.ts`), resolved here so its home paths have
 * this one owner like every other: the relative directories themselves are `./queueLiveChanges.ts`'s
 * `queueWatchRoots`, read off each register's own files.
 *
 * @param dir the directory relative to the home, `/`-separated, `""` for the home itself
 * @param home the home it sits under; this console's own by default
 * @returns the absolute directory
 */
export function consoleWatchedDir({ dir, home = consoleHome() }: { dir: string; home?: string }): string {
  return join(home, ...dir.split("/").filter((part) => part !== ""));
}
