/**
 * The one-time import of the pictures a checkout before the store kept under `hand-steps/shots/`.
 *
 * The register moved first (`./registerPort.ts`, the `hand-steps` marker), so a store may already hold every line
 * that names a picture while the picture itself is still only a file. This import closes that gap on the first
 * operation of any connection, under its OWN marker, `hand-step-shots` (`../store/schema/homeFileImport.ts`), and
 * the register's marker is never touched:
 *
 * 1. The register, read from the store, names its pictures: every distinct well-formed `shot.sha256` a readable
 *    posting carries, in register order. Nothing else under the old directory is ever opened.
 * 2. Each named picture is read from where {@link handShotPath} puts it, never through a symbolic link, and kept
 *    only when it is within the cap, a PNG, and hashes to its name. A missing or corrupt one is simply ABSENT: the
 *    register still reads, the card draws no picture and the console answers its plain 404. Nothing here invents
 *    or repairs a byte.
 * 3. The valid pictures and the marker commit in one transaction (`../store/registerImport.ts`'s protocol): a racing
 *    loser inserts nothing and reads the winner's rows.
 * 4. The marker's digest frames each named digest with whatever bytes were found under it, so it states exactly
 *    what the import considered — and the old directory is never read again.
 *
 * A file that exists but cannot be read is a refusal rather than an absence, as every import's is: unreadable is not
 * the same fact as missing, and the import would otherwise settle for good without it.
 */
import { createHash } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { dirname } from "node:path";

import { firstLinkedEntry } from "#lib/pathContainment.js";
import { isNotFoundError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { stateHomePaths } from "../stateHome.js";
import { ensureImported, type ImportSource, type StoreStepFailure } from "../store/registerImport.js";

import { type HandStepError, HandStepErrors } from "./errors.js";
import type { HandRegisterRows, HandRegisterSeams, HandShotWrite } from "./registerPort.js";
import { checkedHandShotBytes, HAND_SHOT_BYTES_CAP, handShotPath, isHandShotDigest } from "./shotStore.js";
import { handRowsReadOf, type StoredHandRegister } from "./storedRegister.js";

/** One named picture as the old directory held it: its bytes, or `null` when nothing readable was there. */
export interface FoundHandShot {
  readonly sha256: string;
  readonly bytes: Buffer | null;
}

/**
 * Every picture the register names, once each, in register order. Pure.
 *
 * @param stored the register as the store holds it
 * @returns the distinct well-formed digests its readable postings carry
 */
export function referencedHandShotDigests({ stored }: { stored: StoredHandRegister }): readonly string[] {
  const seen = new Set<string>();
  for (const row of handRowsReadOf({ stored }).rows) {
    if (row.kind !== "posted") {
      continue;
    }
    const digest: unknown = row.step.shot?.sha256;
    if (isHandShotDigest(digest)) {
      seen.add(digest);
    }
  }
  return [...seen];
}

/**
 * The import source for what was found: each valid picture as a record, and the framed witness over every named
 * digest and the bytes found under it, valid or not. Pure.
 *
 * Absent when the register names no picture at all, since then nothing was considered.
 *
 * @param found each named digest with the bytes found under it, in register order
 * @returns the source the marker claim records
 */
export function handShotImportSource({ found }: { found: readonly FoundHandShot[] }): ImportSource<HandShotWrite> {
  if (found.length === 0) {
    return { state: "absent" };
  }
  const hash = createHash("sha256");
  let bytes = 0;
  const records: HandShotWrite[] = [];
  for (const { sha256, bytes: held } of found) {
    // Framed: a digest, then the length found (or -1 for nothing), then those bytes, so no two considerations hash
    // alike by sliding one blob's bytes into the next's name.
    hash.update(`${sha256}\u0000${held === null ? "-1" : String(held.length)}\u0000`);
    if (held === null) {
      continue;
    }
    hash.update(held);
    bytes += held.length;
    const checked = checkedHandShotBytes({ bytes: held, sha256 });
    if (checked.isOk()) {
      records.push(checked.value);
    }
  }
  return { records, state: "present", witness: { bytes, sha256: `sha256:${hash.digest("hex")}` } };
}

/**
 * One named picture's bytes from the old directory: `null` when it is missing, behind a symbolic link, not a regular
 * file or past the cap — none of which is a picture to import — or the refusal when it is there and will not read.
 *
 * @param home the state home the old pictures were kept under
 * @param sha256 the picture's name
 * @returns the bytes, `null`, or the refusal
 */
function readOneHomeShot({ home, sha256 }: { home: string; sha256: string }): Result<Buffer | null, HandStepError> {
  const path = handShotPath({ home, sha256 });
  if (firstLinkedEntry({ path, top: dirname(stateHomePaths({ home }).handSteps) }) !== undefined) {
    return ok(null);
  }
  try {
    const stat = statSync(path);
    if (!stat.isFile() || stat.size > HAND_SHOT_BYTES_CAP) {
      return ok(null);
    }
    return ok(readFileSync(path));
  } catch (cause: unknown) {
    if (isNotFoundError({ error: cause })) {
      return ok(null);
    }
    return err(HandStepErrors.storeUnreadable({ cause, path }));
  }
}

/**
 * The production read of the old pictures a register names.
 *
 * @param home the state home the old pictures were kept under
 * @param digests the pictures the register names
 * @returns the import source, or the refusal a picture that would not read makes
 */
export function readHomeHandShots({
  home,
  digests,
}: {
  home: string;
  digests: readonly string[];
}): Result<ImportSource<HandShotWrite>, HandStepError> {
  const found: FoundHandShot[] = [];
  for (const sha256 of digests) {
    const bytes = readOneHomeShot({ home, sha256 });
    if (bytes.isErr()) {
      return err(bytes.error);
    }
    found.push({ bytes: bytes.value, sha256 });
  }
  return ok(handShotImportSource({ found }));
}

/**
 * Import the old pictures once, over an open connection whose register is already imported. A standing marker
 * settles it without reading the register; with none, the register names what to read.
 *
 * @param home whose old pictures are the import source
 * @param rows the open connection
 * @param seams where the old pictures are read from
 * @param unavailable how the register names a store step that failed
 * @returns nothing once the pictures are the store's, or the refusal
 */
export async function ensureHandShotsImported({
  home,
  rows,
  seams,
  unavailable,
}: {
  home: string;
  rows: HandRegisterRows;
  seams: HandRegisterSeams;
  unavailable: (failure: StoreStepFailure) => HandStepError;
}): Promise<Result<undefined, HandStepError>> {
  const marked = await rows.shotImport.marker();
  if (marked.isErr()) {
    return err(unavailable(marked.error));
  }
  let source: Result<ImportSource<HandShotWrite>, HandStepError> = ok({ state: "absent" });
  if (marked.value === undefined) {
    const stored = await rows.readAll();
    if (stored.isErr()) {
      return err(unavailable(stored.error));
    }
    source = seams.readHomeShots({ digests: referencedHandShotDigests({ stored: stored.value }), home });
  }
  // The protocol judges the marker again, so a racing importer's win, or a marker over a table emptied out of band,
  // is decided there exactly as for every other register.
  return ensureImported({ readSource: () => source, rows: rows.shotImport, unavailable });
}
