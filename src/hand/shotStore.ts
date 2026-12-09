/**
 * A hand step's picture as bytes: the PNG `hand post --shot` names, read and checked, and the checks every copy of
 * those bytes meets before the store records or imports it.
 *
 * The store is the picture's only home (`../store/schema/handSteps.ts`'s `hand_step_shot`): a posting and its
 * picture commit in one transaction (`./registerStore.ts`), so nothing here writes a file. The step row records
 * the hash, never a path (`./shot.ts`), so the card draws the bytes that were posted rather than whatever sits
 * anywhere on the day the owner reads it, and the console re-hashes a picture before serving it.
 *
 * `$SLOPWEAVER_HOME/hand-steps/shots/<sha[0:2]>/<sha256>` — `../corpus/contentStore.ts`'s naming and sharding — is
 * where a checkout before the store kept them. {@link handShotPath} names that place only for the one-time import
 * (`./shotHomeImport.ts`), which reads it and never writes it.
 */
import { readFileSync, statSync } from "node:fs";

import { err, ok, type Result } from "#lib/result.js";
import { contentDigest, contentPath } from "../corpus/contentStore.js";
import { stateHomePaths } from "../stateHome.js";

import type { HandStepError } from "./errors.js";
import type { HandShotWrite } from "./registerPort.js";
import { pngSize } from "./shot.js";
import { type HandShotError, HandShotErrors, type ShotBytesReason, type ShotBytesRefusedError } from "./shotErrors.js";

/** The largest picture a step carries — a full-page 2x capture is a few MiB; past this is not a screenshot. */
export const HAND_SHOT_BYTES_CAP = 16 * 1024 * 1024;

/** A lowercase-hex SHA-256, the only name a picture has. */
const SHA256_HEX = /^[0-9a-f]{64}$/u;

/** A picture read and checked, not yet recorded: its bytes, their name, and the size its PNG header declares. */
export interface ReadShot {
  readonly bytes: Buffer;
  readonly sha256: string;
  readonly width: number;
  readonly height: number;
}

/**
 * Whether a value is a picture's name: 64 lowercase hex characters.
 *
 * @param value what a register line or a request carried
 * @returns true for a well-formed digest
 */
export function isHandShotDigest(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX.test(value);
}

/**
 * Where a checkout before the store kept the picture with this hash — the import's source, never written.
 *
 * @param home the state home the old pictures were kept under
 * @param sha256 the lowercase-hex SHA-256 the step records
 * @returns the absolute blob path, sharded on the hash's first two characters
 */
export function handShotPath({ home, sha256 }: { home: string; sha256: string }): string {
  return contentPath({ digest: sha256, root: stateHomePaths({ home }).handShots });
}

/**
 * Bytes checked as the picture a digest names: within the size cap, a PNG, and hashing to exactly that digest.
 * Pure — the one check a posting, an import and a served picture all meet.
 *
 * @param sha256 the digest the bytes claim to be
 * @returns the picture to record, or why these bytes are not it
 */
export function checkedHandShotBytes({
  sha256,
  bytes,
}: {
  sha256: string;
  bytes: Buffer;
}): Result<HandShotWrite, ShotBytesRefusedError> {
  const refused = ({ reason }: { reason: ShotBytesReason }): Result<HandShotWrite, ShotBytesRefusedError> =>
    err(HandShotErrors.bytesRefused({ byteLength: bytes.length, cap: HAND_SHOT_BYTES_CAP, reason }));
  if (!isHandShotDigest(sha256)) {
    return refused({ reason: "not-a-digest" });
  }
  if (bytes.length === 0 || bytes.length > HAND_SHOT_BYTES_CAP) {
    return refused({ reason: "out-of-range" });
  }
  if (pngSize({ bytes }).isErr()) {
    return refused({ reason: "not-a-png" });
  }
  if (contentDigest({ bytes }) !== sha256) {
    return refused({ reason: "hash-mismatch" });
  }
  return ok({ body: bytes, sha256 });
}

/**
 * The picture a posting records, from the read that checked it.
 *
 * @param read the checked picture
 * @returns what the register's write inserts beside the posting
 */
export function handShotWriteOf({ read }: { read: ReadShot }): HandShotWrite {
  return { body: read.bytes, sha256: read.sha256 };
}

/**
 * Read the PNG `hand post --shot` names and check it is one, writing nothing — the step is judged before the
 * picture is recorded, and the picture is recorded only with the posting that names it.
 *
 * @param path the PNG as the poster named it
 * @returns the bytes, their hash and the picture's size, or why it is not a picture a step can carry
 */
export function readHandShot({ path }: { path: string }): Result<ReadShot, HandShotError | HandStepError> {
  let bytes: Buffer;
  try {
    // Sized before it is read, so a path naming something huge is refused without loading it.
    const { size } = statSync(path);
    if (size > HAND_SHOT_BYTES_CAP) {
      return err(
        HandShotErrors.shotStore({
          path,
          why: `is ${String(size)} bytes, past the ${String(HAND_SHOT_BYTES_CAP)} a screenshot needs`,
        }),
      );
    }
    bytes = readFileSync(path);
  } catch (cause: unknown) {
    return err(HandShotErrors.shotStore({ cause, path, why: "could not be read" }));
  }
  const size = pngSize({ bytes });
  if (size.isErr()) {
    return err(size.error);
  }
  return ok({ bytes, height: size.value.height, sha256: contentDigest({ bytes }), width: size.value.width });
}
