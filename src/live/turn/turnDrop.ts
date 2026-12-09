/**
 * The per-ask DROP — the one place under the home's runtime directory where a turn's working files sit while a model
 * session needs to open or write them as files: the review packet a reviewer reads, the verdict it writes back, the
 * draft and verdicts a resumed worker is told to start from.
 *
 * Nothing here is a record. Every file in a drop is either materialised FROM a store row (and rebuildable from it) or
 * waiting to be ingested INTO one (a reviewer's `verdict.json`), so a drop the machine's reboot cleared loses nothing
 * a store row does not hold — the exception, a verdict written and never polled before the reboot, is the residue the
 * runtime directory carries by construction.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";

import { writeFileAtomic } from "../../lib/writeAtomic.js";
import { liveRuntimePaths } from "../../stateRuntime.js";
import type { AskIdentity } from "../ask/identity.js";
import { type TurnRecordError, TurnRecordErrors } from "./turnRecordErrors.js";
import { askKeyOf } from "./turnRecordStore.js";

/**
 * One ask's drop directory, created owner-only when absent.
 *
 * @param home the state home whose runtime directory holds it
 * @param identity the ask
 * @returns `<runtime>/turn-drops/<channel>-<messageTs>`, or why the runtime directory is unavailable
 */
export function turnDropDir({
  home,
  identity,
}: {
  home: string;
  identity: AskIdentity;
}): Result<string, TurnRecordError> {
  const paths = liveRuntimePaths({ home });
  if (paths.isErr()) {
    return err(TurnRecordErrors.dropUnavailable({ reason: paths.error.message }));
  }
  const dir = join(paths.value.turnDropsDir, askKeyOf({ identity }));
  try {
    mkdirSync(dir, { mode: 0o700, recursive: true });
  } catch (error) {
    return err(TurnRecordErrors.dropUnavailable({ reason: errorMessage({ error }) }));
  }
  return ok(dir);
}

/**
 * Write one working file into an ask's drop, atomically.
 *
 * @param home the state home
 * @param identity the ask
 * @param name the file's basename
 * @param text its contents
 * @returns the absolute path written, or why it could not be
 */
export function materialiseInDrop({
  home,
  identity,
  name,
  text,
}: {
  home: string;
  identity: AskIdentity;
  name: string;
  text: string;
}): Result<string, TurnRecordError> {
  const dir = turnDropDir({ home, identity });
  if (dir.isErr()) {
    return err(dir.error);
  }
  const path = join(dir.value, name);
  try {
    writeFileAtomic({ contents: text, path });
  } catch (error) {
    return err(TurnRecordErrors.dropUnavailable({ reason: errorMessage({ error }) }));
  }
  return ok(path);
}
