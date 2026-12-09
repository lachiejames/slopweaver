/**
 * The old home files of the hand-step register — `hand-steps/steps.jsonl` and its `unreadable-retirements.jsonl`
 * sidecar — read for the ONE import into the store (`./registerPort.ts`), and again before every later operation to
 * check they still hold exactly the bytes that import took.
 *
 * Read whole as bytes, never decoded: a line that is not UTF-8 is imported as the bytes it is, so the store reports it
 * unreadable exactly as the file reader did, rather than holding a repaired line nobody wrote. Each file is opened
 * once, never through a link, and must be a regular file on that descriptor.
 *
 * ## One witness over both files
 *
 * The sidecar is part of the register's contract — a retirement is what lets a proven-closed gap stop being reported —
 * so the witness is one sha-256 over both files, each framed by its name and length (or its absence), and the size is
 * their combined length. A change to either after the import is the same refusal.
 */
import { createHash } from "node:crypto";
import { closeSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError, openFileNonBlocking } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../stateHome.js";
import type { ImportSource, ImportSourceWitness } from "../store/registerImport.js";

import { type HandStepError, HandStepErrors } from "./errors.js";
import { parseLineRetirement } from "./lineRetirement.js";
import { RETIREMENT_SIDECAR_FILE } from "./lineRetirementSidecar.js";

/** One record the import writes: a register line, or a retirement line. */
export type HandImportRecord =
  | { readonly kind: "line"; readonly lineNumber: number; readonly line: Buffer }
  | { readonly kind: "retirement"; readonly ordinal: number; readonly body: string };

/** What the old files hold: neither, or every record and the witness of the bytes they came from. */
export type HomeFileHandRegister =
  | { readonly state: "absent" }
  | {
      readonly state: "present";
      readonly records: readonly HandImportRecord[];
      readonly witness: ImportSourceWitness;
    };

/** The two old paths under one home. */
export interface HandHomeFilePaths {
  readonly register: string;
  readonly sidecar: string;
}

/**
 * The old register and sidecar paths under a home.
 *
 * @param home the Slopweaver home they lived under
 * @returns both paths
 */
export function handHomeFilePaths({ home }: { home: string }): HandHomeFilePaths {
  const register = stateHomePaths({ home }).handStepsJsonl;
  return { register, sidecar: join(dirname(register), RETIREMENT_SIDECAR_FILE) };
}

/**
 * One file's bytes, or null when nothing is there — opened once, never through a link.
 *
 * @param path the file
 * @returns its bytes, null when absent, or the refusal naming it
 */
function bytesIfPresent({ path }: { path: string }): Result<Buffer | null, HandStepError> {
  let fd: number;
  try {
    fd = openFileNonBlocking({ noFollow: true, path });
  } catch (cause) {
    if (isAbsentError({ error: cause, path })) {
      return ok(null);
    }
    return err(HandStepErrors.storeUnreadable({ cause: errorMessage({ error: cause }), path }));
  }
  try {
    return ok(readFileSync(fd));
  } catch (cause) {
    return err(HandStepErrors.storeUnreadable({ cause: errorMessage({ error: cause }), path }));
  } finally {
    closeSync(fd);
  }
}

/**
 * Split bytes into their lines, each without its newline, numbered from one; a cut-short last line is a line too, so
 * a torn tail is imported as the unreadable line it is rather than dropped.
 *
 * @param bytes a file's contents
 * @returns every line with its number, blank ones included
 */
export function splitLines({
  bytes,
}: {
  bytes: Buffer;
}): readonly { readonly number: number; readonly line: Buffer }[] {
  const lines: { number: number; line: Buffer }[] = [];
  let start = 0;
  let number = 1;
  for (let at = 0; at < bytes.length; at += 1) {
    if (bytes[at] === 0x0a) {
      lines.push({ line: bytes.subarray(start, at), number });
      start = at + 1;
      number += 1;
    }
  }
  if (start < bytes.length) {
    lines.push({ line: bytes.subarray(start), number });
  }
  return lines;
}

/**
 * A file's lines, or none when the file is absent.
 *
 * @param bytes the file's contents, or null when it is not there
 * @returns every line with its number, as {@link splitLines} numbers them
 */
function linesOfFile({
  bytes,
}: {
  bytes: Buffer | null;
}): readonly { readonly number: number; readonly line: Buffer }[] {
  if (bytes === null) {
    return [];
  }
  return splitLines({ bytes });
}

/**
 * Whether a line carries nothing but ASCII whitespace — the blank line every reader of the register skips.
 *
 * @param line the line's bytes
 * @returns true when it is blank
 */
function blank({ line }: { line: Buffer }): boolean {
  return line.every((byte) => byte === 0x20 || byte === 0x09 || byte === 0x0d || byte === 0x0b || byte === 0x0c);
}

/**
 * The witness of both files: one sha-256 over each framed by its name and its length or absence, and their combined
 * size. Pure.
 *
 * @param register the register's bytes, or null when absent
 * @param sidecar the sidecar's bytes, or null when absent
 * @returns the witness
 */
export function handHomeFileWitness({
  register,
  sidecar,
}: {
  register: Buffer | null;
  sidecar: Buffer | null;
}): ImportSourceWitness {
  const digest = createHash("sha256");
  digest.update("slopweaver hand-steps witness v1\n");
  for (const [name, bytes] of [
    ["steps.jsonl", register],
    [RETIREMENT_SIDECAR_FILE, sidecar],
  ] as const) {
    digest.update(`${name} ${bytes === null ? "absent" : String(bytes.length)}\n`);
    if (bytes !== null) {
      digest.update(bytes);
    }
  }
  return {
    bytes: (register === null ? 0 : register.length) + (sidecar === null ? 0 : sidecar.length),
    sha256: `sha256:${digest.digest("hex")}`,
  };
}

/**
 * What the old files hold, as import records: every nonblank register line with its number, and every nonblank
 * sidecar line with its position. Pure.
 *
 * @param register the register's bytes, or null when absent
 * @param sidecar the sidecar's bytes, or null when absent
 * @returns the old register, absent only when neither file is there
 */
export function homeFileHandRegisterOf({
  register,
  sidecar,
}: {
  register: Buffer | null;
  sidecar: Buffer | null;
}): HomeFileHandRegister {
  if (register === null && sidecar === null) {
    return { state: "absent" };
  }
  const records: HandImportRecord[] = [];
  for (const { number, line } of linesOfFile({ bytes: register })) {
    if (!blank({ line })) {
      records.push({ kind: "line", line: Buffer.from(line), lineNumber: number });
    }
  }
  for (const { number, line } of linesOfFile({ bytes: sidecar })) {
    // Only a well-formed retirement is imported: the file reader honoured nothing else, so the register reads the
    // same. That also keeps a stray byte the store's text column cannot hold, a NUL say, out of the import.
    const body = line.toString("utf8");
    if (!blank({ line }) && parseLineRetirement({ text: body }) !== undefined) {
      records.push({ body, kind: "retirement", ordinal: number });
    }
  }
  return { records, state: "present", witness: handHomeFileWitness({ register, sidecar }) };
}

/**
 * Read the old register and sidecar under a home.
 *
 * @param home the Slopweaver home they lived under
 * @returns what they hold, or the refusal naming the file that would not read
 */
export function readHomeFileHandRegister({ home }: { home: string }): Result<HomeFileHandRegister, HandStepError> {
  const paths = handHomeFilePaths({ home });
  const register = bytesIfPresent({ path: paths.register });
  if (register.isErr()) {
    return err(register.error);
  }
  const sidecar = bytesIfPresent({ path: paths.sidecar });
  if (sidecar.isErr()) {
    return err(sidecar.error);
  }
  return ok(homeFileHandRegisterOf({ register: register.value, sidecar: sidecar.value }));
}

/**
 * What the one-time import writes from one read of the old files. Pure.
 *
 * @param homeFiles the read
 * @returns the import source
 */
export function handImportSource({ homeFiles }: { homeFiles: HomeFileHandRegister }): ImportSource<HandImportRecord> {
  if (homeFiles.state === "absent") {
    return { state: "absent" };
  }
  return { records: homeFiles.records, state: "present", witness: homeFiles.witness };
}
