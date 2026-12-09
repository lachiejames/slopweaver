/**
 * The retired `live/slack/witness-state.json`, read for the `slack-witness-state` register's one-time import. The only
 * place the witnessed-thread snapshot touches its old path.
 */
import { readFileSync } from "node:fs";

import { isRecord } from "#lib/parsers.js";
import { err, ok, type Result } from "#lib/result.js";

import { stateHomePaths } from "../../stateHome.js";
import type { WitnessStateError } from "./witnessErrors.js";
import { WitnessStateErrors } from "./witnessErrors.js";
import type { WitnessState } from "./witnessState.js";
import { parseWitnessState } from "./witnessStateDecode.js";

/**
 * The retired snapshot: `undefined` when this home never witnessed a thread, or why the file cannot be trusted. An
 * unreadable or malformed file refuses the import rather than forgetting every witnessed thread.
 *
 * @param home the state home
 * @returns the snapshot, `undefined` when no file is there, or the refusal
 */
export function readRetiredWitnessState({
  home,
}: {
  home: string;
}): Result<WitnessState | undefined, WitnessStateError> {
  const path = stateHomePaths({ home }).live.slack.witnessStateJson;
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error) {
    if (isRecord(error) && error["code"] === "ENOENT") {
      return ok(undefined);
    }
    return err(WitnessStateErrors.unreadable({ cause: error, path }));
  }
  return parseWitnessState({ path, text });
}
