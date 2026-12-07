/**
 * The one rule that joins a recorded working directory to a seat's: the same directory, or one beneath it.
 *
 * `value sample` and `session attribute` both join a transcript (or a Codex pass's checkout) back to the seat the
 * session ledger spawned there, and two copies of this rule would drift. Path SEGMENTS, never a raw prefix: `/work/a`
 * holds `/work/a/b` and never `/work/ab`.
 *
 * Pure.
 */

/**
 * Whether `cwd` is `ancestor` or a directory beneath it.
 *
 * @param ancestor the seat's recorded directory
 * @param cwd the directory a transcript or pass recorded
 * @returns true when `cwd` sits at or under `ancestor`
 */
export function cwdIsWithin({ ancestor, cwd }: { ancestor: string; cwd: string }): boolean {
  if (ancestor === "" || cwd === "") {
    return false;
  }
  const base = ancestor.endsWith("/") ? ancestor.slice(0, -1) : ancestor;
  return cwd === base || cwd.startsWith(`${base}/`);
}
