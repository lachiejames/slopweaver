/**
 * What one commit's desktop build is compiled from — the paths `exportCommit` (`prebuildHeld.ts`) archives — and
 * whether two commits differ in them. One list, so a stage judged current by its inputs is judged on exactly what the
 * build would have compiled.
 */
import { err, ok, type Result } from "#lib/result.js";
import { desktopScriptArchivePaths } from "../../../desktop/desktopScriptArchivePaths.js";
import { type DesktopInstallError, DesktopInstallErrors } from "../../../desktop/errors.js";
import type { InstallSeams } from "./installSeams.js";

/**
 * What one commit's export carries: `desktop/`, plus every repository path its committed `desktop/package.json`
 * scripts name through `..` (`desktopScriptArchivePaths`), the compiler owner `scripts/tsc-owner.sh` among them.
 *
 * @param root the checkout whose object store holds the commit
 * @param sha the commit whose manifest names the paths
 * @returns the repository paths, or the step that could not read the manifest
 */
export function buildInputPaths({
  seams,
  root,
  sha,
}: {
  seams: Pick<InstallSeams, "run">;
  root: string;
  sha: string;
}): Result<readonly string[], DesktopInstallError> {
  const manifest = `${sha}:desktop/package.json`;
  return seams.run({ args: ["show", manifest], command: "git", cwd: root }).andThen((text) => {
    const extra = desktopScriptArchivePaths({ text });
    if (extra.isErr()) {
      const command = `git show ${sha.slice(0, 9)}:desktop/package.json`;
      return err(DesktopInstallErrors.stepFailed({ command, detail: extra.error.message }));
    }
    return ok(["desktop", ...extra.value]);
  });
}

/**
 * Each path as a LITERAL pathspec: a raw `:/foo` is git's top-level magic and selects `foo`, so a script naming
 * `../:/foo` would reach the wrong file. MEASURED in a throwaway repo tracking `foo` and `:/foo`:
 * `git ls-tree -r HEAD -- ":/foo"` lists `foo`, and `-- ":(literal):/foo"` lists `:/foo`, for `git archive` too.
 *
 * @param paths repository paths, as {@link buildInputPaths} returns them
 * @returns the pathspecs, in the same order
 */
export function literalPathspecs({ paths }: { paths: readonly string[] }): readonly string[] {
  return paths.map((path) => `:(literal)${path}`);
}

/**
 * Whether the desktop build's inputs differ between a built commit and the commit the install would build, read over
 * the latter's own paths. Both manifests sit inside `desktop/`, so a commit whose scripts reach another path already
 * differs there.
 *
 * @param root the checkout holding both commits
 * @param from the commit a build was made from
 * @param to the commit the install would build
 * @returns false only when git lists no differing path; true when it lists one, or could not say
 */
export function buildInputsDiffer({
  seams,
  root,
  from,
  to,
}: {
  seams: Pick<InstallSeams, "run">;
  root: string;
  from: string;
  to: string;
}): boolean {
  const paths = buildInputPaths({ root, seams, sha: to });
  if (paths.isErr()) {
    return true;
  }
  const pathspecs = literalPathspecs({ paths: paths.value });
  const diff = seams.run({ args: ["diff", "--name-only", from, to, "--", ...pathspecs], command: "git", cwd: root });
  return diff.isErr() || diff.value.trim() !== "";
}
