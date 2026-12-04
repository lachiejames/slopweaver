/**
 * How an e2e test instance ended. Closing runs the instance's own quit, `will-quit` handler included, so a close that
 * had to fall back to killing the process is the failure a desktop quit change most needs a walk to catch, not a detail
 * to hide: it fails the run.
 */

/** A test instance's end: closed by its own quit, or killed after closing threw, and how long either took. */
export interface E2eClose {
  readonly kind: "closed" | "killed";
  readonly elapsedMs: number;
}

/**
 * The line a walk prints for its instance's end.
 *
 * @param close how the instance ended
 * @returns `closed in <n> ms`, or `killed after <n> ms: …` naming why that fails the run
 */
export function e2eCloseLine({ close }: { close: E2eClose }): string {
  const ms = String(close.elapsedMs);
  if (close.kind === "closed") {
    return `closed in ${ms} ms`;
  }
  return `killed after ${ms} ms: the test instance's quit threw, so its process was killed`;
}

/**
 * What stopped a run: the call leg's own stop first, else a walk instance that had to be killed rather than closed.
 *
 * @param called what stopped the call leg, `undefined` when nothing did
 * @param close how the walk's instance ended, `undefined` when the run walked no steps and launched none
 * @returns the stop line, or `undefined` when nothing stopped the run
 */
export function e2eRunFatal({
  called,
  close,
}: {
  called: string | undefined;
  close: E2eClose | undefined;
}): string | undefined {
  if (called !== undefined) {
    return called;
  }
  if (close === undefined || close.kind === "closed") {
    return undefined;
  }
  return e2eCloseLine({ close });
}
