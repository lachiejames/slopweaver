/**
 * `fleet-unhealthy`'s listener read (`./fleetHealthSource.ts`): whether no supervised listener ever armed on this home,
 * judged off the pass's ONE heartbeat read beside the arm record and the arm journal, so the pure verdict
 * (`./fleetHealth.ts` § listenerNeverArmed) never excuses a listener that armed and was cleared before its first beat.
 */
import { lstatSync } from "node:fs";

import { err, ok, type Result } from "#lib/result.js";

import type { ListenerStateError } from "../live/listen/supervise/errors.js";
import type { ListenerHeartbeat } from "../live/listen/supervise/heartbeat.js";
import type { ListenerArmPort } from "../live/listen/supervise/ports.js";
import { readListenerArm } from "../live/listen/supervise/store.js";
import { liveRuntimePaths } from "../stateRuntime.js";

import { listenerNeverArmed } from "./fleetHealth.js";

/**
 * Whether no supervised listener ever armed on this home, judged off the pass's ONE heartbeat read — never a second,
 * since a re-read could find absent what `bot-off-the-air` found unreadable — beside the arm record and the arm
 * journal, so a listener that armed and was cleared before its first beat is never excused as one that never armed.
 * The journal is the store's `listener-arms` ledger, read RAW (`readRaw`, one line is enough) rather than through
 * `readAll`, which skips a line that will not decode: a torn `armed` line, or anything else a writer left, is still a
 * listener that existed. Nothing past the heartbeat is read unless that heartbeat read absent, and the arm record is
 * never opened unless it is absent or a regular file, so a pass that reported a blind spot before this exception
 * existed still reaches it without a read that could block.
 *
 * @param arms the listener's arm journal
 * @param heartbeat the heartbeat read `bot-off-the-air` judged this pass
 * @param home the Slopweaver home
 * @returns the never-armed verdict
 */
export async function neverArmedOn({
  arms,
  heartbeat,
  home,
}: {
  arms: ListenerArmPort;
  heartbeat: Result<ListenerHeartbeat | undefined, ListenerStateError>;
  home: string;
}): Promise<boolean> {
  const runtime = liveRuntimePaths({ home });
  if (runtime.isErr()) {
    // No runtime directory means no arm record can be read either, so an arm cannot be ruled out.
    return false;
  }
  const { armJson } = runtime.value.listener;
  const candidate = heartbeat.isOk() && heartbeat.value === undefined;
  if (!candidate || !absentOrRegular({ path: armJson })) {
    return false;
  }
  // The REVERSE of the writer's order (arm, then journal, then the first beat — `listen/selfRecord.ts`), so a
  // registration racing this pass can never read as three absences: any write it lands first is read here last.
  const journal = await arms.readRaw({ home, limit: 1 });
  const journalLines: Result<number> = journal.isOk() ? ok(journal.value.length) : err([journal.error.message]);
  const arm = readListenerArm({ home });
  return listenerNeverArmed({ arm, heartbeat, journalLines });
}

/**
 * Whether a path is safe to read whole: absent, or a regular file. A FIFO, a socket or a directory there is not
 * a listener state file at all, and a blocking read of a writerless FIFO would hang the pass. `lstat`, never
 * `stat`: a symlink, dangling or not, is something that is there, and following one would read a dangling link as
 * an absence.
 *
 * @param path the listener state file about to be read
 * @returns false for anything that exists and is not a regular file, or that would not even stat
 */
function absentOrRegular({ path }: { path: string }): boolean {
  try {
    return lstatSync(path).isFile();
  } catch (error: unknown) {
    return error !== null && typeof error === "object" && "code" in error && error.code === "ENOENT";
  }
}
