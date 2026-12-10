/**
 * Where one home's REBUILDABLE files live: the readings, downloads and replaceable reports that once sat under
 * `$SLOPWEAVER_HOME/live`, now under the OS cache directory, keyed by the home.
 *
 * The home is moving whole into the local store, and none of these is store material: each is a copy of something a
 * provider re-serves, a report its producer rewrites on its next run, or a scheduling hint whose loss costs one cold
 * pass. So they sit beside the machine-level cache (`./cacheHome.ts`), at `<cache>/homes/<home key>/`, keyed by the
 * same SHA-256 of the home's real path the runtime directory uses (`./stateRuntime.ts`'s `homeKeyOf`) so two homes on
 * one machine never read each other's copy.
 *
 * Several of these hold a third party's PRIVATE, UNREDACTED bytes (a mail attachment, a Slack file), so every writer
 * makes its directories owner-only (`0700`) exactly as it did under the home.
 */
import { existsSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";

import { slopweaverCacheRoot } from "./cacheHome.js";
import { slopweaverHome } from "./homeDir.js";
import { type LiveHygienePaths, liveHygienePaths } from "./live/hygiene/paths.js";
import { homeKeyOf } from "./stateRuntime.js";

/** The one way resolving a home's cache directory fails. */
export interface HomeCacheError {
  readonly code: "HOME_CACHE_UNAVAILABLE";
  readonly message: string;
}

/** Every rebuildable file one home keeps under the cache directory. */
export interface HomeCachePaths {
  /** `<cache>/homes/<key>` — the home's own cache directory. */
  readonly root: string;
  /** `chatgpt-conversations/` — one `<id>/` per conversation `chatgpt conversation` pulled; ChatGPT re-serves it. */
  readonly chatgptConversations: string;
  /**
   * `codex-artifacts/` — one `<pass id>/artifact.md` per Codex pass, rendered from its `codex_pass` row for a session
   * to read; `codex artifact <id>` writes one again (`./codex/artifactCache.ts`). PRIVATE: a review of private source.
   */
  readonly codexArtifacts: string;
  /** `dev-lint-gate-seconds.json` — each gate's last whole-lane seconds; a scheduling hint (`./devLint/gateSeconds.ts`). */
  readonly devLintGateSecondsJson: string;
  /** `fathom/` — the browser relay's working directory for `fathom share` page reads. */
  readonly fathomDir: string;
  /**
   * `friction-review-published.json` — the last local date the Friction Review page was republished; losing it costs
   * one republish (`./reflect/frictionReviewPublish.ts`).
   */
  readonly frictionReviewPublishedJson: string;
  /** `github-pr-state/` — one complete open-PR snapshot per repository that GitHub re-serves (`./outbound/github/prStateStore.ts`). */
  readonly githubPrStateDir: string;
  /** The mail a Gmail verb fetched or read; Gmail re-serves every byte. PRIVATE and UNREDACTED. */
  readonly gmail: {
    /** `gmail/attachments/` — one `<message-id>/` per message `gmail attachment` fetched. */
    readonly attachments: string;
    /** `gmail/card-mail/` — one `<card-slug>.json` per triage card: the mail it pinned (`./live/gmail/cardMail.ts`). */
    readonly cardMail: string;
    /** `gmail/triage.json` — the latest `gmail triage --write` reading (`./live/gmail/triage.ts`). */
    readonly triageJson: string;
  };
  /** `hygiene/` — the fixed documents the daily hygiene rows replace whole (`./live/hygiene/paths.ts`). */
  readonly hygiene: LiveHygienePaths;
  /** `machine-series.jsonl` — the last hour of `machine series` samples, rewritten whole and bounded on every sample. */
  readonly machineSeriesJsonl: string;
  /** `outlook-attachments/` — one directory per message `outlook attachment` fetched. PRIVATE and UNREDACTED. */
  readonly outlookAttachments: string;
  /**
   * `talk/pack.json` — the console voice's context pack, rebuilt whole from the board, cmux, the chair's transcript,
   * git and the registers by `talk pack --write` and read by `talk offer` at mint (`./talk/packCache.ts`). PRIVATE: the
   * owner's own words and asks.
   */
  readonly talkPackJson: string;
  /** What a Slack read fetched, and the worklists recomputed from Slack and the store on every `--write`. */
  readonly slack: {
    /** `slack/channel-media/` — media a channel read fetched, fetched again on every read. */
    readonly channelMedia: string;
    /** `slack/file-reads/` — bodies `slack read-file` downloaded, keyed by file id. */
    readonly fileReads: string;
    /** `slack/thread-files/` — attachments `slack read-thread` downloaded, keyed by file id. */
    readonly threadFiles: string;
    /** `slack/owed.json` — the latest owed-reply worklist. */
    readonly owedJson: string;
    /** `slack/awaiting.json` — the latest awaiting-reply worklist. */
    readonly awaitingJson: string;
    /** `slack/finding-followups.json` — the latest finding follow-up worklist. */
    readonly findingFollowupsJson: string;
  };
}

/**
 * Every rebuildable path under one home's cache directory. Pure.
 *
 * @param directory the home's cache directory, `<cache>/homes/<home key>`
 * @returns the paths, none of them created
 */
export function homeCachePathsUnder({ directory }: { directory: string }): HomeCachePaths {
  return {
    chatgptConversations: join(directory, "chatgpt-conversations"),
    codexArtifacts: join(directory, "codex-artifacts"),
    devLintGateSecondsJson: join(directory, "dev-lint-gate-seconds.json"),
    fathomDir: join(directory, "fathom"),
    frictionReviewPublishedJson: join(directory, "friction-review-published.json"),
    githubPrStateDir: join(directory, "github-pr-state"),
    gmail: {
      attachments: join(directory, "gmail", "attachments"),
      cardMail: join(directory, "gmail", "card-mail"),
      triageJson: join(directory, "gmail", "triage.json"),
    },
    hygiene: liveHygienePaths({ root: join(directory, "hygiene") }),
    machineSeriesJsonl: join(directory, "machine-series.jsonl"),
    outlookAttachments: join(directory, "outlook-attachments"),
    root: directory,
    slack: {
      awaitingJson: join(directory, "slack", "awaiting.json"),
      channelMedia: join(directory, "slack", "channel-media"),
      fileReads: join(directory, "slack", "file-reads"),
      findingFollowupsJson: join(directory, "slack", "finding-followups.json"),
      owedJson: join(directory, "slack", "owed.json"),
      threadFiles: join(directory, "slack", "thread-files"),
    },
    talkPackJson: join(directory, "talk", "pack.json"),
  };
}

/**
 * Every rebuildable path for one home. Creates nothing: each writer makes its own directory, owner-only.
 *
 * @param home the Slopweaver home
 * @param cacheRoot the cache root; this process's own (`$SLOPWEAVER_CACHE_HOME`, else the OS's) when omitted
 * @returns the paths, or why the home's real path could not be read
 */
export function homeCachePaths({
  home,
  cacheRoot = slopweaverCacheRoot(),
}: {
  home: string;
  cacheRoot?: string;
}): Result<HomeCachePaths, HomeCacheError> {
  let realHome: string;
  try {
    realHome = realpathSync(home);
  } catch (cause) {
    return err({
      code: "HOME_CACHE_UNAVAILABLE",
      message: `the home cache directory is unavailable: the home ${home} has no real path: ${errorMessage({ error: cause })}`,
    });
  }
  // A cache root inside the home (a `$SLOPWEAVER_CACHE_HOME` under it) would put the home's rebuildable files back in
  // it, as `../stateRuntime.ts` refuses for the runtime root. Measured by `relative` on real paths where the root
  // exists, never a prefix, so a home of `/` contains everything.
  const fromHome = relative(realHome, realOrResolved({ path: cacheRoot }));
  if (fromHome === "" || (!fromHome.startsWith("..") && !isAbsolute(fromHome))) {
    return err({
      code: "HOME_CACHE_UNAVAILABLE",
      message: `the home cache directory is unavailable: the cache root ${cacheRoot} is inside the home ${realHome}`,
    });
  }
  return ok(homeCachePathsUnder({ directory: join(cacheRoot, "homes", homeKeyOf({ realHome })) }));
}

/**
 * A path's real path, read through its nearest existing ancestor when it is not made yet: a cache root a writer has
 * not created still lands wherever that ancestor's links point (on macOS `/var` is a link to `/private/var`).
 *
 * @returns the absolute real spelling of the path
 */
function realOrResolved({ path }: { path: string }): string {
  const absolute = resolve(path);
  let ancestor = absolute;
  while (!existsSync(ancestor) && dirname(ancestor) !== ancestor) {
    ancestor = dirname(ancestor);
  }
  try {
    return join(realpathSync(ancestor), relative(ancestor, absolute));
  } catch {
    // an ancestor that vanished between the two reads: its resolved spelling is the nearest honest answer
    return absolute;
  }
}

/**
 * {@link homeCachePaths} for a caller whose home is optional. An `if` that RETURNS rather than
 * `home ?? slopweaverHome()`: the ambient home standing in for an unspecified one is a decision a reader must see
 * (`no-silent-fallback`).
 *
 * @param home the Slopweaver home, or `undefined` for this process's own
 * @returns the paths, or why the home's real path could not be read
 */
export function homeCachePathsFor({ home }: { home: string | undefined }): Result<HomeCachePaths, HomeCacheError> {
  if (home === undefined) {
    return homeCachePaths({ home: slopweaverHome() });
  }
  return homeCachePaths({ home });
}
