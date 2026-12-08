/**
 * Where the two captured-turn sources live on this machine — the one decision the `dictations` and
 * `codex-messages` legs make about a path OUTSIDE the state home. Pure: every input is passed in.
 *
 * An explicit flag always wins. Without one, a source is read only when the import runs against the default home,
 * `~/.slopweaver` itself: the same rule `claudeProjectsForHome` (`./claudeMemorySync.ts`) applies to Claude Code's
 * memory, and for the same reason — a `--home` rehearsal or a test must never read the operator's own dictations
 * into a throwaway home. So for any other home, no flag means the source is not read, and the leg says so.
 *
 * A resolved source is then judged against the owner's protect list before a byte of it is read, the way `store
 * status` judges bronze (`../protectedBronze.ts`): a source reaching a `no-access` entry is WITHHELD — a note
 * naming the entry, nothing listed, nothing opened. MEASURED before this: `store import-fleet --only dictations
 * --dry-run` projected 1820 recordings out of a Superwhisper folder the owner had marked `no-access`.
 */
import { join, resolve } from "node:path";

import { protectionHitAny } from "../../protectedPaths/decide.js";
import type { ProtectedPath } from "../../protectedPaths/registry.js";

/** What every resolution is given. */
interface CaptureSourceInput {
  /** The directory a flag named, if one did. */
  readonly flag: string | undefined;
  /** The state home the import runs against. */
  readonly home: string;
  /** `~/.slopweaver` — the one home whose user's sources are read by default. */
  readonly defaultHome: string;
  /** The account's home directory. */
  readonly userHome: string;
}

/**
 * The dictations folder for this import.
 *
 * @returns the flag's directory; `<user home>/Documents/superwhisper/recordings` (Superwhisper's own default, the one
 *   layout read today) for the default home; or `undefined` when neither applies
 */
export function resolveDictationsFolder({ flag, home, defaultHome, userHome }: CaptureSourceInput): string | undefined {
  if (flag !== undefined) {
    return flag;
  }
  if (resolve(home) !== resolve(defaultHome)) {
    return undefined;
  }
  return join(userHome, "Documents", "superwhisper", "recordings");
}

/**
 * The Codex home for this import.
 *
 * @param codexHomeEnv `$CODEX_HOME`, which Codex itself honours, when set
 * @returns the flag's directory; `$CODEX_HOME` or `<user home>/.codex` for the default home; or `undefined` when
 *   neither applies
 */
export function resolveCodexHome({
  flag,
  home,
  defaultHome,
  userHome,
  codexHomeEnv,
}: CaptureSourceInput & { codexHomeEnv: string | undefined }): string | undefined {
  if (flag !== undefined) {
    return flag;
  }
  if (resolve(home) !== resolve(defaultHome)) {
    return undefined;
  }
  if (codexHomeEnv !== undefined && codexHomeEnv !== "") {
    return codexHomeEnv;
  }
  return join(userHome, ".codex");
}

/**
 * The protect-list entry a captured-turn source reaches, judged as a SEARCH before anything under it is listed or
 * opened: refused at or under a `no-access` path, or at an ancestor of one, since the leg reads the whole tree.
 *
 * @param spellings the source as resolved and its real path, so a symlink into a protected tree is caught too
 * @param entries the owner's protect-list entries
 * @returns the entry that withholds the source, or `undefined` when the protect list allows it
 */
export function captureSourceWithheldBy({
  spellings,
  entries,
}: {
  spellings: readonly string[];
  entries: readonly ProtectedPath[];
}): ProtectedPath | undefined {
  return protectionHitAny({ access: "search", entries, targets: spellings });
}

/**
 * The notes a leg prints when the owner's protect list withholds its source — the import's own NOT SCANNED line,
 * split in two because two absolute paths and the owner's reason on one line outrun a terminal.
 *
 * @param source the source the leg would have read
 * @param entry the `no-access` entry it reaches
 * @returns the two notes: what was withheld and by which entry, then why and that nothing was read
 */
export function sourceWithheldNotes({ source, entry }: { source: string; entry: ProtectedPath }): readonly string[] {
  // One line whatever the owner typed, as `store status` prints its own.
  const why = entry.why.replace(/\s+/gu, " ");
  return [
    `NOT READ — ${source} reaches ${entry.path}, no-access on the owner's protect list`,
    `none of it was read; the owner's reason: ${why}`,
  ];
}

/**
 * The note a leg prints when its source was not resolved for this home.
 *
 * @param flag the flag that would name the source
 * @returns the note
 */
export function sourceNotResolvedNote({ flag }: { flag: string }): string {
  return `not read: this is not the default home ~/.slopweaver, so its user's own files are left alone — pass ${flag} <dir> to read one`;
}
