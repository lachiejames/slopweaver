/**
 * A unified git patch read into file sections and numbered lines, for the checks a description review settles from
 * the change set itself before any reviewer runs. Pure: the packet's `change/diff.patch` text in, sections out.
 *
 * Each hunk is read by its header's counts, so a content line that happens to start `diff --git` or `@@` is never
 * mistaken for a header. Paths are decoded the way git quotes them (`#lib/gitPath.js`); the `a/` and `b/` side
 * prefixes are the ones `runGitChecked` pins (`src/codex/gitRun.ts`).
 */
import { unquoteGitPath } from "#lib/gitPath.js";

/**
 * One line inside a hunk, numbered on the side it belongs to.
 *
 * @internal — read through {@link PatchFile}; nothing outside this module names it.
 */
export type PatchLine =
  | { readonly kind: "add"; readonly hunk: number; readonly newLine: number; readonly text: string }
  | { readonly kind: "context"; readonly hunk: number; readonly newLine: number }
  | { readonly kind: "del"; readonly hunk: number; readonly oldLine: number; readonly text: string };

/** One file's section of the patch. */
export interface PatchFile {
  /** The old-side path, or null for an added file. */
  oldPath: string | null;
  /** The new-side path, or null for a deleted file. */
  newPath: string | null;
  /** True when git reported the file as renamed, so its unchanged lines were carried from the old path. */
  renamed: boolean;
  readonly lines: PatchLine[];
}

/** A unified hunk header: old start and count, new start and count, a count of one left out. */
const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u;

/** A path git printed on a header line, decoded, its trailing tab (git adds one after a name with a space) dropped. */
function printedPath({ printed }: { printed: string }): string {
  return unquoteGitPath({ line: printed.endsWith("\t") ? printed.slice(0, -1) : printed });
}

/** A `---` or `+++` header's path with its `a/` or `b/` side prefix dropped, or null for `/dev/null`. */
function sidePath({ printed, prefix }: { printed: string; prefix: string }): string | null {
  const path = printedPath({ printed });
  if (path === "/dev/null") {
    return null;
  }
  return path.startsWith(prefix) ? path.slice(prefix.length) : path;
}

/** Where a walk through a hunk stands: what each side still owes, and the next number on each side. */
interface HunkCursor {
  hunk: number;
  oldLeft: number;
  newLeft: number;
  oldLine: number;
  newLine: number;
}

/** Read one line inside a hunk into the file, advancing the cursor; false when it is not a hunk line at all. */
function readHunkLine({ raw, file, cursor }: { raw: string; file: PatchFile; cursor: HunkCursor }): boolean {
  const marker = raw[0];
  if (marker === "+") {
    file.lines.push({ hunk: cursor.hunk, kind: "add", newLine: cursor.newLine, text: raw.slice(1) });
    cursor.newLeft -= 1;
    cursor.newLine += 1;
    return true;
  }
  if (marker === "-") {
    file.lines.push({ hunk: cursor.hunk, kind: "del", oldLine: cursor.oldLine, text: raw.slice(1) });
    cursor.oldLeft -= 1;
    cursor.oldLine += 1;
    return true;
  }
  if (marker === " " || raw === "") {
    file.lines.push({ hunk: cursor.hunk, kind: "context", newLine: cursor.newLine });
    cursor.oldLeft -= 1;
    cursor.newLeft -= 1;
    cursor.oldLine += 1;
    cursor.newLine += 1;
    return true;
  }
  // "\ No newline at end of file" is a marker, not a line of either side.
  return marker === "\\";
}

/** Open a hunk on the cursor when `raw` is a hunk header; false when it is not one. */
function openHunk({ raw, cursor }: { raw: string; cursor: HunkCursor }): boolean {
  const header = HUNK_HEADER.exec(raw);
  if (header === null) {
    return false;
  }
  cursor.hunk += 1;
  cursor.oldLine = Number(header[1]);
  cursor.oldLeft = header[2] === undefined ? 1 : Number(header[2]);
  cursor.newLine = Number(header[3]);
  cursor.newLeft = header[4] === undefined ? 1 : Number(header[4]);
  return true;
}

/** Read one header line of a file section into the file it belongs to, opening a new one on `diff --git`. */
function readHeaderLine({ raw, files }: { raw: string; files: PatchFile[] }): void {
  if (raw.startsWith("diff --git ")) {
    files.push({ lines: [], newPath: null, oldPath: null, renamed: false });
    return;
  }
  const file = files.at(-1);
  if (file === undefined) {
    return;
  }
  if (raw.startsWith("rename from ")) {
    file.oldPath = printedPath({ printed: raw.slice("rename from ".length) });
  } else if (raw.startsWith("rename to ")) {
    file.newPath = printedPath({ printed: raw.slice("rename to ".length) });
    file.renamed = true;
  } else if (raw.startsWith("--- ")) {
    file.oldPath = sidePath({ prefix: "a/", printed: raw.slice(4) });
  } else if (raw.startsWith("+++ ")) {
    file.newPath = sidePath({ prefix: "b/", printed: raw.slice(4) });
  }
}

/**
 * Every file section of a unified git patch, each hunk read by its header's counts.
 *
 * @param patch the unified patch text, exactly as git printed it
 * @returns one section per `diff --git` header, in patch order
 */
export function patchFiles({ patch }: { patch: string }): readonly PatchFile[] {
  const files: PatchFile[] = [];
  const cursor: HunkCursor = { hunk: -1, newLeft: 0, newLine: 0, oldLeft: 0, oldLine: 0 };
  for (const raw of patch.split("\n")) {
    const file = files.at(-1);
    if (file === undefined) {
      readHeaderLine({ files, raw });
      continue;
    }
    const inHunk = cursor.oldLeft > 0 || cursor.newLeft > 0;
    if ((inHunk && readHunkLine({ cursor, file, raw })) || openHunk({ cursor, raw })) {
      continue;
    }
    cursor.oldLeft = 0;
    cursor.newLeft = 0;
    readHeaderLine({ files, raw });
  }
  return files;
}
