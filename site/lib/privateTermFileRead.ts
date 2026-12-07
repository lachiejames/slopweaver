/**
 * Read one file of the owner's private-terms store without following a link anywhere on its way, the hardened read
 * both of the console's private-word reads share: the proposals a card names (`./privateTermProposalRead.ts`) and the
 * whole current list (`./privateTermsListRead.ts`).
 *
 * The home and every directory under it are checked for a link, and the file is opened with `O_NOFOLLOW`, so a link
 * planted in the store cannot point either read at another file. The directories ABOVE the home are the owner's own
 * filesystem and are not checked (on macOS the temp root itself sits under one). A read never returns the text of a
 * file it refused, only one of the closed outcomes below.
 */
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { directoriesBelow } from "./draftMediaServe";

/** The largest file either read opens. The terms file and a proposal are a few KiB; anything past this is not one. */
const MAX_FILE_BYTES = 1024 * 1024;

/** A file's bytes, or why they were not read: absent, a link on the way, or anything else. */
export type PrivateTermFileRead =
  | { readonly kind: "read"; readonly bytes: Buffer }
  | { readonly kind: "absent" }
  | { readonly kind: "linked" }
  | { readonly kind: "unreadable" };

/** Whether a path exists and is a symbolic link. A path that does not exist is not one. */
function isLink({ path }: { path: string }): boolean {
  try {
    return lstatSync(path).isSymbolicLink();
  } catch {
    return false;
  }
}

/**
 * Read one file under the home, capped at a mebibyte, following no link on its way.
 *
 * @param home the state home the file sits under; it and every directory below it down to the file are checked
 * @param path the file, inside the home
 * @returns the bytes, or the closed reason they were not read
 */
export function readPrivateTermFileNoFollow({ home, path }: { home: string; path: string }): PrivateTermFileRead {
  // The home itself is checked as well as every directory below it: `directoriesBelow` stops short of its top,
  // and O_NOFOLLOW guards only the last component, so a linked home would otherwise be followed.
  if ([home, ...directoriesBelow({ dir: dirname(path), top: home })].some((dir) => isLink({ path: dir }))) {
    return { kind: "linked" };
  }
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  } catch (error) {
    const code = error instanceof Error && "code" in error ? error.code : undefined;
    if (code === "ENOENT") {
      return { kind: "absent" };
    }
    if (code === "ELOOP") {
      return { kind: "linked" };
    }
    return { kind: "unreadable" };
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_FILE_BYTES) {
      return { kind: "unreadable" };
    }
    return { bytes: readFileSync(fd), kind: "read" };
  } catch {
    return { kind: "unreadable" };
  } finally {
    closeSync(fd);
  }
}
