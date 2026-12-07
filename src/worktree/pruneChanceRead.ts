/**
 * The effectful half of `./pruneChance.ts`: the TAIL of the prune log, read synchronously and bounded, with its
 * rotated predecessor in front of it when the live file is short.
 *
 * Bounded at {@link PRUNE_CHANCE_TAIL_BYTES} because a capacity read runs on every tick and every spawn, and the
 * log rotates at 8 MiB (`./pruneTriggerDetach.ts`), so the whole pair is up to 16 MiB. The witness needs three
 * events from the newest stretch. MEASURED: one five-hour episode of thirteen threshold launches and eleven
 * passes, under the 100 GB floor, was 306,843 bytes of log — `tail -n +<line of its first launch>
 * "$SLOPWEAVER_HOME/worktree-bundles/auto-prune.log" | wc -c` — so 1 MiB holds about seventeen hours of a busy
 * episode, many times the witness's need.
 *
 * Absent files read as empty, so a home that never launched a prune is `not-witnessed`, never an error. Any other
 * failure to read is `unreadable`, carried into the report rather than read as clear.
 */
import { closeSync, fstatSync, openSync, readSync } from "node:fs";

import { stateHomePaths } from "../stateHome.js";
import { type PruneChanceReading, pruneChanceFromLines } from "./pruneChance.js";

/** How many trailing bytes of the log pair are read. See this module's header for the measurement. */
export const PRUNE_CHANCE_TAIL_BYTES = 1024 * 1024;

/** One file's last `bytes` bytes, whether it was cut short, or `undefined` when the file does not exist. */
function tailOf({
  path,
  bytes,
}: {
  path: string;
  bytes: number;
}): { text: string; cut: boolean; size: number } | undefined {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
  try {
    const size = fstatSync(fd).size;
    const length = Math.min(size, bytes);
    const buffer = Buffer.alloc(length);
    let read = 0;
    while (read < length) {
      const got = readSync(fd, buffer, read, length - read, size - length + read);
      if (got === 0) {
        break;
      }
      read += got;
    }
    return { cut: length < size, size, text: buffer.subarray(0, read).toString("utf8") };
  } finally {
    closeSync(fd);
  }
}

/**
 * Join the rotated log's tail and the live log's into whole lines, oldest first, dropping a first line the cut
 * began inside.
 *
 * @param older the rotated file's tail, or `undefined` when it was not read
 * @param newer the live file's tail, or `undefined` when it does not exist
 * @returns the lines in order
 */
export function tailLines({
  older,
  newer,
}: {
  older: { text: string; cut: boolean } | undefined;
  newer: { text: string; cut: boolean } | undefined;
}): readonly string[] {
  const parts = [older, newer].filter((part): part is { text: string; cut: boolean } => part !== undefined);
  const first = parts[0];
  if (first === undefined) {
    return [];
  }
  // A file that does not end in a newline still ends its last line; the next file starts a new one.
  const text = parts
    .map((part) => (part.text.endsWith("\n") || part.text === "" ? part.text : `${part.text}\n`))
    .join("");
  const lines = text.split("\n");
  if (lines.at(-1) === "") {
    lines.pop();
  }
  if (first.cut) {
    lines.shift();
  }
  return lines;
}

/**
 * Whether the prune has had its chance, off the tail of the log under `home`.
 *
 * @param home the state home whose `worktree-bundles/auto-prune.log` is read
 * @returns the reading; a failure to read is `unreadable`, never a throw
 */
export function readPruneChance({ home }: { home: string }): PruneChanceReading {
  const log = stateHomePaths({ home }).worktreePruneTriggerLog;
  try {
    const newer = tailOf({ bytes: PRUNE_CHANCE_TAIL_BYTES, path: log });
    const remaining = PRUNE_CHANCE_TAIL_BYTES - (newer === undefined ? 0 : newer.size);
    let older: { text: string; cut: boolean } | undefined;
    if (newer === undefined || !newer.cut) {
      older = remaining > 0 ? tailOf({ bytes: remaining, path: `${log}.1` }) : undefined;
    }
    return pruneChanceFromLines({ lines: tailLines({ newer, older }) });
  } catch (error) {
    const why = error instanceof Error ? error.message : "an unknown read failure";
    return { kind: "unreadable", message: `the prune log could not be read: ${why}` };
  }
}
