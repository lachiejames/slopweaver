/**
 * The picture half of `slopweaver hand post`: `--shot` and its `--box` flags read into the draft's `shot`, and the
 * picture handed to the register's write with the row that names it.
 *
 * The picture is read and checked before the step is built, so a refusal decided before the append writes nothing,
 * and it is recorded in the store in the SAME transaction as the posting (`../../../hand/registerStore.ts`), so a
 * row never names a picture that is not there and a refused append records neither.
 */
import type { HandStepError } from "../../../hand/errors.js";
import { appendHandPost, type HandPostReceipt } from "../../../hand/multiAppend.js";
import { type HandShot, parseBoxFlag, type ShotBox } from "../../../hand/shot.js";
import type { HandShotError } from "../../../hand/shotErrors.js";
import { handShotWriteOf, type ReadShot, readHandShot } from "../../../hand/shotStore.js";
import type { HandStep } from "../../../hand/step.js";
import type { RowAdmission } from "../../../hand/store.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { repeatedFlagValues } from "../../parseFlags.js";

import { flag, type HandDeps } from "./deps.js";
import { type HandPostArgsError, HandPostArgsErrors } from "./postArgsErrors.js";

/** The paired flags as typed: the PNG's path and each `--box` value. */
export interface ShotFlags {
  readonly path: string;
  readonly boxes: readonly string[];
}

/**
 * `--shot` and its `--box` flags, paired: both or neither, never one without the other.
 *
 * @param values every parsed flag
 * @param rest the argv tail, which holds every `--box` (the parser keeps only the last)
 * @returns the picture's path and the boxes as typed, `undefined` when neither was passed, or the refusal
 */
export function shotFlagsOf({
  values,
  rest,
}: {
  values: Readonly<Record<string, unknown>>;
  rest: readonly string[];
}): Result<ShotFlags | undefined, HandPostArgsError> {
  const path = flag({ name: "shot", values });
  const boxes = repeatedFlagValues({ name: "box", rest });
  if (path === undefined && boxes.length === 0) {
    return ok(undefined);
  }
  if (path === undefined || boxes.length === 0) {
    return err(HandPostArgsErrors.shotUnpaired({ hasShot: path !== undefined }));
  }
  return ok({ boxes, path });
}

/**
 * The picture `--shot` names, read and checked, with its boxes parsed — the draft's `shot`, which `buildHandStep`
 * then judges against the picture's own size. Nothing is stored here: a refused posting leaves no blob.
 *
 * @param shot the paired flags, or `undefined` for a step without a picture
 * @returns the read picture and the draft field, `undefined` without one, or the first refusal
 */
export function shotDraftOf({
  shot,
}: {
  shot: ShotFlags | undefined;
}): Result<{ read: ReadShot; draft: HandShot } | undefined, HandShotError | HandStepError> {
  if (shot === undefined) {
    return ok(undefined);
  }
  const read = readHandShot({ path: shot.path });
  if (read.isErr()) {
    return err(read.error);
  }
  const boxes: ShotBox[] = [];
  for (const value of shot.boxes) {
    const box = parseBoxFlag({ value });
    if (box.isErr()) {
      return err(box.error);
    }
    boxes.push(box.value);
  }
  const { height, sha256, width } = read.value;
  return ok({ draft: { boxes, height, sha256, width }, read: read.value });
}

/**
 * Append the row with the picture it names, in ONE transaction: the register records the picture only beside a
 * posting it newly appends, so a row never names a picture that is not there and a refused post leaves nothing
 * behind — no blob to take back out.
 *
 * @param deps the diagnostic channel every refusal is written to, and the register's door
 * @param home the state home the register's store is selected from
 * @param nowIso the instant the append is stamped with
 * @param read the checked picture, or `undefined` for a step without one
 * @param step the admitted step
 * @param supersedes the id the step re-cuts, when it re-cuts one
 * @param admitRow the register's check on the board row the step names, run inside the append's lock
 * @returns the append's receipt, or `undefined` once the refusal has been written
 */
export async function appendWithPicture({
  deps,
  home,
  nowIso,
  read,
  step,
  supersedes,
  admitRow,
}: {
  deps: HandDeps;
  home: string;
  nowIso: string;
  read: ReadShot | undefined;
  step: HandStep;
  supersedes: string | undefined;
  admitRow: RowAdmission;
}): Promise<HandPostReceipt | undefined> {
  const shot = read === undefined ? undefined : handShotWriteOf({ read });
  const written = await appendHandPost({ admitRow, home, nowIso, register: deps.register, shot, step, supersedes });
  if (written.isOk()) {
    return written.value;
  }
  deps.writeDiagnostic(`hand post: ${written.error.message}`);
  return undefined;
}
