/**
 * What one invocation of a built CLI does before any verb: run; restart on its checkout's source; for a console child
 * that met a rebuild in flight, restart on the fresh build; or refuse. The staleness judgement is `./guard.ts`'s; the
 * wait is `./consoleRebuildWait.ts`'s; the source restart is `./sourceRestart.ts`'s; this module is the order between
 * them, which is the part a test has to pin.
 *
 * The order is load-bearing:
 *
 * 1. An open `SLOPWEAVER_ALLOW_STALE_BUILD` is honoured inside `guardBuiltTree`, before anything here, so neither the
 *    console marker nor the source restart can close or delay the hatch.
 * 2. Only a refusal carrying `staleSource` — a valid manifest over a checkout that is there — goes anywhere but a
 *    refusal. An unreadable manifest or a vanished checkout refuses as it stands.
 * 3. A process already running source (`runsFromSource`, `./guard.ts`) refuses as it stands, console child or not:
 *    it neither restarts on source nor waits to restart on a build, so no restart can loop.
 * 4. A console child waits that refusal out — for no longer than its caller's bound leaves it — and only a rebuild of
 *    THAT checkout ends the wait. A bound it cannot read, or one with no time left, refuses at once.
 * 5. A verb that needs the built tree itself (`./sourceFallbackPolicy.ts`) refuses as it stands.
 * 6. Every other caller restarts on the checkout's source when that source can run there, and refuses as it stands
 *    when it cannot — the refusal's lines never change, so the remedy it names is the same either way.
 */
import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Result } from "#lib/result.js";
import {
  CONSOLE_CHILD_ENV,
  CONSOLE_REBUILD_WAIT_MS,
  consoleRebuildBoundMs,
  type RebuildWaitSeams,
  readConsoleChildBound,
  waitForFreshBuild,
} from "./consoleRebuildWait.js";
import { guardBuiltTree, hatchIsOpen, STALE_BUILD_ENV } from "./guard.js";
import { sourceFallbackAllowed } from "./sourceFallbackPolicy.js";
import type { SourceLaunch, SourceLaunchError } from "./sourceRestart.js";
import { scanSourceStamps } from "./sourceScan.js";
import { BUILD_MANIFEST_FILE, parseBuildManifest, stalenessOf } from "./staleness.js";

/**
 * A wait in seconds as a line prints it: whole seconds stay whole, anything else to a tenth, rounded DOWN so a
 * line never states more time than the wait really has.
 *
 * @param waitMs the wait in milliseconds
 * @returns the seconds, without the unit
 */
function secondsOf({ waitMs }: { waitMs: number }): string {
  return String(Math.floor(waitMs / 100) / 10);
}

/**
 * The line a console child prints the moment it starts waiting, before the wait's first manifest read — so a rebuild
 * landing after it is one this wait sees, never one the first judgement already read as fresh. The console reads it
 * back to name a kill or a refusal as the rebuild it was (`site/lib/consoleRebuild.ts` restates its opening).
 *
 * @param waitMs the wait this child is allowed, inside its caller's bound
 * @returns the line
 */
export function waitingLine({ waitMs }: { waitMs: number }): string {
  return `slopweaver: [stale-build] this build is stale; this console read waits up to ${secondsOf({ waitMs })}s for a rebuild to land.`;
}

/**
 * The line above the refusal when a console child's wait ran out with no fresh build.
 *
 * @param waitMs the wait this child was allowed
 * @returns the line
 */
export function waitExpiredLine({ waitMs }: { waitMs: number }): string {
  return `slopweaver: [stale-build] this console read waited ${secondsOf({ waitMs })}s for a rebuild, and no fresh build landed.`;
}

/**
 * The line above the refusal when a console child's caller left it no time to wait at all.
 *
 * @param boundMs the caller's bound
 * @returns the line
 */
export function noWaitLeftLine({ boundMs }: { boundMs: number }): string {
  return `slopweaver: [stale-build] this console read had no time left inside its caller's ${secondsOf({ waitMs: boundMs })}s bound to wait for a rebuild.`;
}

/**
 * The line a console child prints when a rebuild landed during its wait, just before it restarts on it.
 *
 * @param waitedMs how far into the wait the fresh build was judged
 * @returns the line
 */
function rebuildLandedLine({ waitedMs }: { waitedMs: number }): string {
  return `slopweaver: [stale-build] a rebuild landed ${String(waitedMs)}ms into this console read — restarting on the fresh build.`;
}

/**
 * The ONE line a source restart prints, to stderr, every time: which checkout, that its build is behind and why, that
 * its source is what runs, and what restores the fast path. Stdout is the verb's alone.
 *
 * @param root the checkout whose source runs
 * @param why the first difference, as the staleness judgement words it
 * @returns the line
 */
export function sourceFallbackLine({ root, why }: { root: string; why: string }): string {
  return `slopweaver: [stale-build] ${root}: the build is behind (${why}); running this checkout's source; \`slopweaver dev build\` restores the fast path.`;
}

/** The disposition, and the lines to print before acting on it. A source restart carries the checkout it runs. */
export type InvocationGuard =
  | { readonly disposition: "run" | "refuse" | "restart"; readonly lines: readonly string[] }
  | { readonly disposition: "source"; readonly lines: readonly [string]; readonly source: SourceLaunch };

/**
 * Wait seams that judge a replacement fresh only when it names the checkout the stale manifest named — one the
 * guard just found standing — so a replacement naming any other directory is never fresh: an existing non-checkout
 * scans empty and would match empty stamps.
 *
 * @param judgedText the stale manifest's text, which must parse
 * @param seams the seams to pin
 * @returns the pinned seams
 */
export function pinnedToJudgedRoot({
  judgedText,
  seams,
}: {
  judgedText: string;
  seams: RebuildWaitSeams;
}): RebuildWaitSeams {
  const judgedRoot = parseBuildManifest({ text: judgedText })!.root;
  return {
    ...seams,
    isFresh: ({ text }) => parseBuildManifest({ text })?.root === judgedRoot && seams.isFresh({ text }),
  };
}

/**
 * How long a console child may wait for a rebuild, read from its caller's bound: the full cap when no bound was
 * given, what is left of the bound when one was, and a refusal — the reason above the guard's own lines — when the
 * bound is malformed or leaves nothing.
 *
 * @param env the process environment the bound is read from
 * @param processElapsedMs how long this process has already run
 * @param refusalLines the guard's own refusal lines, printed under the reason
 * @returns the wait allowed, or the refusal's lines
 */
function consoleChildWait({
  env,
  processElapsedMs,
  refusalLines,
}: {
  env: NodeJS.ProcessEnv;
  processElapsedMs: number;
  refusalLines: readonly string[];
}):
  { readonly kind: "wait"; readonly waitMs: number } | { readonly kind: "refuse"; readonly lines: readonly string[] } {
  const bound = readConsoleChildBound({ env });
  if (bound.isErr()) {
    // A caller's bug: no wait at all, since nothing says how long the caller will let one run.
    const reason = `slopweaver: [stale-build] ${bound.error.message}, so this console read does not wait.`;
    return { kind: "refuse", lines: [reason, ...refusalLines] };
  }
  if (bound.value === null) {
    return { kind: "wait", waitMs: CONSOLE_REBUILD_WAIT_MS };
  }
  const waitMs = consoleRebuildBoundMs({ boundMs: bound.value, elapsedMs: processElapsedMs });
  if (waitMs === 0) {
    return { kind: "refuse", lines: [noWaitLeftLine({ boundMs: bound.value }), ...refusalLines] };
  }
  return { kind: "wait", waitMs };
}

/**
 * Judge one invocation: run a fresh build, restart a stale one on its checkout's source, wait out a rebuild in flight
 * when, and only when, a console child met one, or refuse.
 *
 * @param announce prints {@link waitingLine} BEFORE a console child waits, so a wait is never silent and a watcher
 *   can tell a wait from a hang
 * @param argv the canonical process argv, whose noun and verb say whether the verb needs the built tree itself
 * @param builtRoot the built tree's own directory, absolute
 * @param env the process environment — the hatch, the console marker and the caller's bound are all read from it
 * @param processElapsedMs how long this process has already run, spent from the caller's bound before any wait
 * @param fromSource whether THIS process already runs TypeScript source (`runsFromSource`, `./guard.ts`); a source run never
 *   restarts on source again nor waits to restart on a build, whatever manifest sits where it looks, so no restart
 *   can loop
 * @param sourceLaunch whether the stale manifest's checkout can run its own source; production passes
 *   `productionSourceLaunch`
 * @param waitSeams the wait's clock, pause, manifest read and judgement
 * @returns run, source, restart or refuse, with the lines that say so
 */
export async function guardInvocation({
  announce,
  argv,
  builtRoot,
  env,
  fromSource,
  processElapsedMs,
  sourceLaunch,
  waitSeams,
}: {
  announce: (line: string) => void;
  argv: readonly string[];
  builtRoot: string;
  env: NodeJS.ProcessEnv;
  fromSource: boolean;
  processElapsedMs: number;
  sourceLaunch: (options: { root: string }) => Result<SourceLaunch, SourceLaunchError>;
  waitSeams: RebuildWaitSeams;
}): Promise<InvocationGuard> {
  const outcome = guardBuiltTree({ builtRoot, hatchOpen: hatchIsOpen({ value: env[STALE_BUILD_ENV] }) });
  if (!outcome.refuse) {
    return { disposition: "run", lines: outcome.lines };
  }
  const stale = outcome.staleSource;
  // A source run neither restarts on source nor waits to restart on a build: a stale manifest where it looks (beside
  // `src/`, only ever written by an `--out` naming that directory) draws the plain refusal, console child or not.
  if (stale === undefined || fromSource) {
    return { disposition: "refuse", lines: outcome.lines };
  }
  if (!hatchIsOpen({ value: env[CONSOLE_CHILD_ENV] })) {
    if (!sourceFallbackAllowed({ argv })) {
      return { disposition: "refuse", lines: outcome.lines };
    }
    const launch = sourceLaunch({ root: stale.root });
    if (launch.isErr()) {
      return { disposition: "refuse", lines: outcome.lines };
    }
    return {
      disposition: "source",
      lines: [sourceFallbackLine({ root: stale.root, why: stale.why })],
      source: launch.value,
    };
  }
  const allowed = consoleChildWait({ env, processElapsedMs, refusalLines: outcome.lines });
  if (allowed.kind === "refuse") {
    return { disposition: "refuse", lines: allowed.lines };
  }
  const { waitMs } = allowed;
  const judgedText = stale.manifestText;
  announce(waitingLine({ waitMs }));
  const waited = await waitForFreshBuild({
    judgedText,
    seams: pinnedToJudgedRoot({ judgedText, seams: waitSeams }),
    waitMs,
  });
  if (waited.kind === "fresh") {
    return { disposition: "restart", lines: [rebuildLandedLine({ waitedMs: waited.waitedMs })] };
  }
  return { disposition: "refuse", lines: [waitExpiredLine({ waitMs }), ...outcome.lines] };
}

/**
 * Whether a manifest's text describes a finished build of the source as it stands now: it parses, its checkout is
 * there, and not one stamp differs.
 *
 * @param text the manifest's text
 * @returns true for a fresh build
 */
function manifestIsFresh({ text }: { text: string }): boolean {
  const manifest = parseBuildManifest({ text });
  if (manifest === undefined || !existsSync(manifest.root)) {
    return false;
  }
  try {
    // `stalenessOf` reads a path recorded more than once as stale, for this judgement and the first guard's alike.
    return !stalenessOf({ current: scanSourceStamps({ root: manifest.root }), manifest }).stale;
  } catch {
    // A root gone between the check above and the scan, or one that is no directory, is NOT YET like an unreadable
    // manifest: the wait's own deadline ends it, never a throw out of the poll.
    return false;
  }
}

/**
 * The real wait: the wall clock, a timer, and the manifest beside the built tree.
 *
 * A manifest that cannot be read is NOT YET, never a verdict: `dev build` deletes it before it emits, so a read
 * racing that delete is the build in progress, and the wait's own deadline is what ends a wait that never sees one.
 *
 * @param builtRoot the built tree's own directory, absolute
 * @returns the seams {@link guardInvocation} waits with
 */
export function productionWaitSeams({ builtRoot }: { builtRoot: string }): RebuildWaitSeams {
  const manifestPath = join(builtRoot, BUILD_MANIFEST_FILE);
  return {
    isFresh: manifestIsFresh,
    // Monotonic, so a wall-clock correction mid-wait can neither stretch nor cut the wait.
    nowMs: () => performance.now(),
    pause: ({ ms }) =>
      new Promise<void>((resolve) => {
        setTimeout(resolve, ms);
      }),
    readManifest: () => {
      // Only a regular file is read, and the check is on the descriptor that is read: a FIFO or a device would block
      // a synchronous read past the wait's deadline, so the open never blocks and a swap after it reads nothing new.
      let fd: number | undefined;
      try {
        fd = openSync(manifestPath, constants.O_RDONLY | constants.O_NONBLOCK);
        if (!fstatSync(fd).isFile()) {
          return undefined;
        }
        return readFileSync(fd, "utf8");
      } catch {
        return undefined;
      } finally {
        if (fd !== undefined) {
          closeSync(fd);
        }
      }
    },
  };
}
