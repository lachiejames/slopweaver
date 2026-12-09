/**
 * The retired `live/slack/recovery-sweep.json`, read for the `slack-recovery-sweep` register's one-time import. The only
 * place the cadence state touches its old path.
 */
import { readFileSync } from "node:fs";

import { isRecord } from "../../lib/parsers.js";
import { err, ok, type Result } from "../../lib/result.js";
import { stateHomePaths } from "../../stateHome.js";
import { parseRecoverySweepState, type RecoverySweepState } from "./recoverSchedule.js";
import { type RecoverySweepStateError, RecoverySweepStateErrors } from "./recoveryErrors.js";

/**
 * The retired file's cadence state: `undefined` when this home never swept, or why the file cannot be trusted. A
 * corrupt file refuses the import rather than re-bootstrapping a full re-scan.
 *
 * @param home the state home
 * @returns the state, `undefined` when no file is there, or the refusal
 */
export function readRetiredRecoverySweep({
  home,
}: {
  home: string;
}): Result<RecoverySweepState | undefined, RecoverySweepStateError> {
  const path = stateHomePaths({ home }).live.slack.recoverySweepJson;
  let raw: string;
  try {
    raw = readFileSync(path, "utf8");
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      return ok(undefined);
    }
    return err(RecoverySweepStateErrors.unreadable({ cause: error, path }));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return err(RecoverySweepStateErrors.malformedJson({ path }));
  }
  return parseRecoverySweepState({ raw: parsed });
}
