/**
 * What a ledger's one-time import reads from the JSONL files it used to be, and the one translation a byte-offset
 * cursor needs once those lines have their `seq` — shared by the production adapter (`./ledgerRegister.ts`) and its
 * in-memory fake, so both import exactly the same lines.
 *
 * ## Lines are copied, never decoded
 *
 * Every nonblank physical line is kept as its exact bytes, in file order, with its line number (blank lines counted,
 * as an editor counts them) and the byte offset just past its newline. Nothing is parsed: each ledger's reader stays as
 * tolerant or as strict as it was, over the same lines. That is why this does not use `readJsonlImportSource`, which
 * refuses a line that will not decode — a torn tail here imports as the one unreadable line it is.
 *
 * ## Bytes, streamed
 *
 * A file is read in fixed chunks and split on `\n` itself rather than through `readline`, which would decode the
 * bytes and replace a torn multibyte character with U+FFFD: a line that is not UTF-8 must survive as the bytes it
 * was, so it still reads as unreadable. No file is ever held as one string.
 */
import { closeSync, openSync, readSync } from "node:fs";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import type { ImportSource } from "./registerImport.js";

/** One legacy file of a ledger, and the stream its lines belong to. */
export interface LedgerImportFile {
  /** The file on disk. */
  readonly path: string;
  /** The same file relative to the home: the `import_source` every imported line carries. */
  readonly relativePath: string;
  /** The stream within the ledger; `''` for a single-stream ledger. */
  readonly stream: string;
  /** The file's modification time, when the domain keeps one: every line's `recorded_at`. */
  readonly recordedAt?: Date;
}

/** One nonblank physical line of a legacy file, ready to insert. */
export interface LedgerImportLine {
  readonly stream: string;
  readonly relativePath: string;
  /** The line's number in its file, counting from 1 and counting blank lines. */
  readonly lineNumber: number;
  /** The line's exact bytes, without its newline. */
  readonly line: Buffer;
  /** The byte offset just past the line's newline (its file's length, for a last line with none). */
  readonly endOffset: number;
  readonly recordedAt?: Date;
}

/** A legacy cursor that named a byte position in one of a ledger's files, to become a `seq` position. */
export interface LedgerOffsetCursor {
  /** Its key in the companion keyed register. */
  readonly key: string;
  /** The ledger file its offset counts bytes of. */
  readonly relativePath: string;
  /** The byte position: every line ending at or before it had been read. */
  readonly offset: number;
  /** The rest of the cursor's document, kept beside the `afterSeq` the import computes. */
  readonly document: Readonly<Record<string, unknown>>;
}

/** A legacy file that exists and would not read. */
export interface LedgerImportProblem {
  readonly relativePath: string;
  readonly reason: string;
}

/** Bytes read per `readSync`: enough to amortise the call, small enough that no file is held whole. */
const CHUNK_BYTES = 64 * 1024;

/**
 * Whether a line carries nothing but ASCII whitespace — the blank line no ledger reader ever read as a record.
 *
 * @param line the line's bytes
 * @returns true when it is blank
 */
function isBlank({ line }: { line: Buffer }): boolean {
  return line.every((byte) => byte === 0x20 || byte === 0x09 || byte === 0x0d || byte === 0x0b || byte === 0x0c);
}

/**
 * Every nonblank line of one open file, streamed in chunks and split on `\n` as bytes.
 *
 * @param fd the open file
 * @param file which file it is
 * @returns the lines, in file order
 */
function linesOfOpenFile({ fd, file }: { fd: number; file: LedgerImportFile }): LedgerImportLine[] {
  const lines: LedgerImportLine[] = [];
  const chunk = Buffer.alloc(CHUNK_BYTES);
  let pending: Buffer[] = [];
  let consumed = 0;
  let lineNumber = 0;
  const emit = ({ pieces, endOffset }: { pieces: readonly Buffer[]; endOffset: number }): void => {
    lineNumber += 1;
    const line = Buffer.concat(pieces);
    if (line.length > 0 && !isBlank({ line })) {
      lines.push({
        endOffset,
        line,
        lineNumber,
        relativePath: file.relativePath,
        stream: file.stream,
        ...dated({ file }),
      });
    }
  };
  for (
    let read = readSync(fd, chunk, 0, CHUNK_BYTES, null);
    read > 0;
    read = readSync(fd, chunk, 0, CHUNK_BYTES, null)
  ) {
    let start = 0;
    for (let at = chunk.indexOf(0x0a, start); at !== -1 && at < read; at = chunk.indexOf(0x0a, start)) {
      emit({ endOffset: consumed + at + 1, pieces: [...pending, chunk.subarray(start, at)] });
      pending = [];
      start = at + 1;
    }
    if (start < read) {
      // A copy: the chunk is overwritten by the next read.
      pending.push(Buffer.from(chunk.subarray(start, read)));
    }
    consumed += read;
  }
  if (pending.length > 0) {
    emit({ endOffset: consumed, pieces: pending });
  }
  return lines;
}

/**
 * The `recordedAt` a file's lines carry, as a spread: present only when the domain gave one.
 *
 * @param file the legacy file
 * @returns `{ recordedAt }`, or nothing
 */
function dated({ file }: { file: LedgerImportFile }): { readonly recordedAt?: Date } {
  return file.recordedAt === undefined ? {} : { recordedAt: file.recordedAt };
}

/**
 * Read every legacy file of a ledger, in `relativePath` byte order, as the lines its import inserts.
 *
 * @param files the files the domain listed; one that no longer exists is skipped
 * @returns `absent` when none exists, every nonblank line otherwise, or the file that would not read
 */
export function readLedgerImportLines({
  files,
}: {
  files: readonly LedgerImportFile[];
}): Result<ImportSource<LedgerImportLine>, LedgerImportProblem> {
  const ordered = files.toSorted((a, b) => Buffer.compare(Buffer.from(a.relativePath), Buffer.from(b.relativePath)));
  const records: LedgerImportLine[] = [];
  let anyFile = false;
  for (const file of ordered) {
    let fd: number;
    try {
      fd = openSync(file.path, "r");
    } catch (cause) {
      if (isAbsentError({ error: cause, path: file.path })) {
        continue;
      }
      return err({ reason: errorMessage({ error: cause }), relativePath: file.relativePath });
    }
    anyFile = true;
    try {
      records.push(...linesOfOpenFile({ fd, file }));
    } catch (cause) {
      return err({ reason: errorMessage({ error: cause }), relativePath: file.relativePath });
    } finally {
      closeSync(fd);
    }
  }
  return ok(anyFile ? { records, state: "present" } : { state: "absent" });
}

/**
 * Each legacy byte-offset cursor as a `seq` position: the seq of the LAST imported line of its file that ended at or
 * before its offset — every line it had read — or 0 when it had read none. Pure.
 *
 * @param lines the imported lines, with their end offsets
 * @param seqs the seq each imported line was given, by file and line number
 * @param cursors the legacy cursors
 * @returns each cursor's key and document, the document carrying `afterSeq`
 */
export function offsetCursorRows({
  lines,
  seqs,
  cursors,
}: {
  lines: readonly Pick<LedgerImportLine, "endOffset" | "lineNumber" | "relativePath">[];
  seqs: readonly { readonly relativePath: string; readonly lineNumber: number; readonly seq: number }[];
  cursors: readonly LedgerOffsetCursor[];
}): readonly { readonly key: string; readonly document: Readonly<Record<string, unknown>> }[] {
  const seqOf = new Map(seqs.map((entry) => [`${String(entry.lineNumber)}:${entry.relativePath}`, entry.seq]));
  return cursors.map((cursor) => {
    let afterSeq = 0;
    for (const line of lines) {
      const seq = seqOf.get(`${String(line.lineNumber)}:${line.relativePath}`);
      if (line.relativePath === cursor.relativePath && line.endOffset <= cursor.offset && seq !== undefined) {
        afterSeq = Math.max(afterSeq, seq);
      }
    }
    return { document: { ...cursor.document, afterSeq }, key: cursor.key };
  });
}
