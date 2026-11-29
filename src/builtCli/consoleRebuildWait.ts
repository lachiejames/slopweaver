/**
 * A console read that meets a stale build WAITS for the rebuild a pull starts, then restarts on the fresh one.
 *
 * MEASURED: the main checkout fast-forwarded, and 27 s later the owner opened a briefing from its
 * Queue card. Every console page's root layout reads `org show --json` (`site/lib/placementOrganisationLive.ts`); the
 * built CLI's staleness guard refused it because the pull had moved the source and the post-merge `dev build` had not
 * finished, so the whole console drew "Organisation required" and "Its command stopped with a technical error" — and
 * kept drawing it until they reloaded. Repro in any built checkout: `slopweaver dev build`, `touch src/cli/index.ts`,
 * `SLOPWEAVER_LAUNCHER_QUIET=1 ./bin/slopweaver org show --json` exits 1 with the `[stale-build]` refusal.
 *
 * The guard's rule stands: no verb is ever DISPATCHED from a stale build, and an ordinary
 * invocation still refuses at once. What changes is one caller. A child the console launched carries
 * {@link CONSOLE_CHILD_ENV} (`site/lib/launcherQuiet.ts` sets it), and for that child alone a valid-but-stale build is
 * read as a rebuild in flight: it polls the manifest — cheap, one small read — and judges a manifest only once its text
 * changes. `dev build` deletes the manifest before it emits and writes it only after the emitted tree's smoke run
 * passed (`src/cli/commands/dev/build.ts`), so a new manifest that judges fresh is a finished build. Then the process
 * restarts on it (`./restart.ts`) instead of resuming: its own modules were loaded from the tree the rebuild has just
 * overwritten. No fresh build inside the bound, and it refuses exactly as before, one line longer.
 *
 * **The wait fits inside the caller's own bound.** The console kills a child at the timeout its route gave it
 * (`site/lib/spawnVerb.ts`), and most of those are 10 to 20 s, so a fixed 30 s wait was killed before it could pay
 * off and the page read the kill as a store that could not be read. So the console hands the child that bound as
 * {@link CONSOLE_CHILD_BOUND_ENV}, and the wait is {@link consoleRebuildBoundMs}: the bound, less what this process has
 * already spent, less {@link REFUSAL_RESERVE_MS}, never more than {@link CONSOLE_REBUILD_WAIT_MS}. A child with no
 * bound — a seat or a person setting the marker by hand — waits the whole cap, exactly as it always has.
 *
 * The marker opens nothing: it is not a hatch and never runs stale code. `SLOPWEAVER_ALLOW_STALE_BUILD` remains the
 * only way to do that, and an open hatch is honoured before any wait.
 */
import { err, ok, type Result } from "#lib/result.js";

/** The marker a console child carries — restated in `site/lib/launcherQuiet.ts`, which `site/` cannot import from here. */
export const CONSOLE_CHILD_ENV = "SLOPWEAVER_CONSOLE_CHILD";

/**
 * The caller's own bound on a console child, in whole milliseconds: how long after it launched the child the console
 * kills it. Restated in `site/lib/launcherQuiet.ts` for the reason {@link CONSOLE_CHILD_ENV} is. A DURATION, never an
 * instant, so no wall clock crosses the two processes: the child spends it against its own monotonic clock.
 */
export const CONSOLE_CHILD_BOUND_ENV = "SLOPWEAVER_CONSOLE_CHILD_BOUND_MS";

/**
 * The most a console child ever waits for a fresh build. MEASURED on this machine, unloaded:
 * `slopweaver dev build` emitted 8,420 files in 9.1 s and then ran its smoke run; a pull's hook installs first, and
 * a loaded machine is slower, so the cap is about three of those. It is a property of the BUILD, not of any caller:
 * the caller's bound narrows it ({@link consoleRebuildBoundMs}), never widens it.
 */
export const CONSOLE_REBUILD_WAIT_MS = 30_000;

/**
 * What a console child keeps back from its caller's bound when it waits: the launcher's work before Node starts,
 * which this process's clock never saw, then printing its refusal and exiting before the console's kill. Policy, not
 * a measurement — the same 2 s answer reserve `src/codex/fleetRead.ts` keeps. It does not promise a verb restarted on
 * a build landing at the wait's edge finishes; the console reports that kill as the rebuild it was.
 */
export const REFUSAL_RESERVE_MS = 2_000;

/** How often the manifest is read while waiting. One small file read, never a source scan. */
export const CONSOLE_REBUILD_POLL_MS = 250;

/** A bound variable that is set but holds no whole number of milliseconds — a caller's bug, never read as "no bound". */
export interface MalformedConsoleChildBoundError {
  readonly code: "MALFORMED_CONSOLE_CHILD_BOUND";
  readonly message: string;
  readonly raw: string;
}

/** Every way reading the caller's bound fails. */
export type ConsoleChildBoundError = MalformedConsoleChildBoundError;

/** Builds each {@link ConsoleChildBoundError}. */
export const ConsoleChildBoundErrors = {
  malformed: ({ raw }: { raw: string }): MalformedConsoleChildBoundError => ({
    code: "MALFORMED_CONSOLE_CHILD_BOUND",
    message: `${CONSOLE_CHILD_BOUND_ENV} is not a whole number of milliseconds: ${JSON.stringify(raw)}`,
    raw,
  }),
} as const;

/**
 * Read the bound the console handed this child, if it handed one — validated here, at the edge, and never trusted raw.
 *
 * @param env the environment to read, `process.env` at the composition root
 * @returns the bound in milliseconds, null when no caller set one, or why the value set is not a bound
 */
export function readConsoleChildBound({
  env,
}: {
  env: Readonly<Record<string, string | undefined>>;
}): Result<number | null, ConsoleChildBoundError> {
  const raw = env[CONSOLE_CHILD_BOUND_ENV];
  if (raw === undefined) {
    return ok(null);
  }
  const boundMs = Number(raw);
  // Canonical digits only — what `String()` of a whole number writes — so a padded "020000" is a caller's bug too.
  if (!/^(?:0|[1-9]\d*)$/u.test(raw) || !Number.isSafeInteger(boundMs)) {
    return err(ConsoleChildBoundErrors.malformed({ raw }));
  }
  return ok(boundMs);
}

/**
 * How long a console child may wait for a rebuild inside its caller's bound: the bound, less what this process has
 * already run, less {@link REFUSAL_RESERVE_MS}, capped at {@link CONSOLE_REBUILD_WAIT_MS} and never below zero.
 *
 * @param boundMs the caller's bound, from {@link readConsoleChildBound}
 * @param elapsedMs how long this process has already run — `performance.now()`, which Node counts from its own start
 * @returns the wait, in milliseconds; zero means no time is left to wait at all
 */
export function consoleRebuildBoundMs({ boundMs, elapsedMs }: { boundMs: number; elapsedMs: number }): number {
  return Math.max(0, Math.min(CONSOLE_REBUILD_WAIT_MS, boundMs - elapsedMs - REFUSAL_RESERVE_MS));
}

/** What a waiting child does next: pause and read again, or stop. */
export type RebuildPollStep = { readonly kind: "poll"; readonly delayMs: number } | { readonly kind: "timed-out" };

/**
 * The next step of a wait, from how long it has run. Pure: one fixed deadline, measured from the wait's start, and
 * a pause never reaching past it.
 *
 * @param elapsedMs how long the wait has run so far
 * @param waitMs the whole wait this one is allowed
 * @returns pause for the next read, or stop
 */
export function rebuildPollStep({ elapsedMs, waitMs }: { elapsedMs: number; waitMs: number }): RebuildPollStep {
  const remaining = waitMs - elapsedMs;
  if (remaining <= 0) {
    return { kind: "timed-out" };
  }
  return { delayMs: Math.min(CONSOLE_REBUILD_POLL_MS, remaining), kind: "poll" };
}

/** How a wait ended, and how long it took. */
export interface RebuildWaitOutcome {
  readonly kind: "fresh" | "timed-out";
  readonly waitedMs: number;
}

/** The effects a wait needs, each a plain function so a test drives the whole loop without a clock or a build. */
export interface RebuildWaitSeams {
  readonly nowMs: () => number;
  readonly pause: (options: { readonly ms: number }) => Promise<void>;
  /** The manifest's text as it stands, or `undefined` while there is none — mid-emit. */
  readonly readManifest: () => string | undefined;
  /** Whether a manifest's text describes a finished build of the source as it stands now. */
  readonly isFresh: (options: { readonly text: string }) => boolean;
}

/**
 * Wait for a manifest that judges fresh, reading the text each poll and judging only a text not judged before.
 *
 * A replacement that is itself stale — the source moved again under the rebuild — becomes the text judged, and the
 * wait goes on to the SAME deadline.
 *
 * @param judgedText the stale manifest's text the guard already judged, so it is not judged again
 * @param seams the clock, the pause, the read and the judgement
 * @param waitMs the whole wait allowed — {@link consoleRebuildBoundMs} for a console child, the cap for a parent
 * @returns fresh once a finished build lands, or timed-out at the bound
 */
export async function waitForFreshBuild({
  judgedText,
  seams,
  waitMs,
}: {
  judgedText: string;
  seams: RebuildWaitSeams;
  waitMs: number;
}): Promise<RebuildWaitOutcome> {
  const startedMs = seams.nowMs();
  const elapsedMs = (): number => seams.nowMs() - startedMs;
  const pastDeadline = (): boolean => rebuildPollStep({ elapsedMs: elapsedMs(), waitMs }).kind === "timed-out";
  let judged = judgedText;
  // One read after a pause. A timer fires late under a blocked event loop, and a read can cross the deadline, so
  // the deadline is read again before each of the read and the judgement starts.
  const readOnce = (): "fresh" | "timed-out" | "continue" => {
    if (pastDeadline()) {
      return "timed-out";
    }
    const text = seams.readManifest();
    if (text === undefined || text === judged) {
      return "continue";
    }
    if (pastDeadline()) {
      return "timed-out";
    }
    judged = text;
    return seams.isFresh({ text }) ? "fresh" : "continue";
  };
  for (;;) {
    const step = rebuildPollStep({ elapsedMs: elapsedMs(), waitMs });
    if (step.kind === "timed-out") {
      return { kind: "timed-out", waitedMs: elapsedMs() };
    }
    await seams.pause({ ms: step.delayMs });
    const verdict = readOnce();
    if (verdict !== "continue") {
      return { kind: verdict, waitedMs: elapsedMs() };
    }
  }
}
