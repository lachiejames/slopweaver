/**
 * The retired listener files the one-time import reads: the arm journal (`live/listener/arms.jsonl`), the captured
 * tags (`live/listener/queue.jsonl`) and the last connection reading (`live/listener/connections.json`).
 *
 * This is the ONLY module that names those paths. Each is consulted once, by the store adapter, when its register has
 * no import marker, and is read by nothing afterwards: a line an older build appends later is lost, the documented
 * upgrade boundary.
 */
import { readFileSync } from "node:fs";
import { relative } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { isAbsentError } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";
import { safeJsonParse } from "#lib/safeJson.js";

import { stateHomePaths } from "../../../stateHome.js";
import type { LedgerImportFile } from "../../../store/ledgerRegister.js";
import { type ListenerStateError, ListenerStateErrors } from "./errors.js";
import { parseSocketConnectionObservation, type SocketConnectionObservation } from "./socketBudget.js";

/**
 * The single legacy JSONL file of one single-stream ledger, as the import lists it.
 *
 * @param home the Slopweaver home
 * @param path the retired file, a leaf of `stateHomePaths({ home }).live.listener`
 * @returns the one file; the import skips it when it is not there
 */
function singleFile({ home, path }: { home: string; path: string }): readonly LedgerImportFile[] {
  return [{ path, relativePath: relative(home, path), stream: "" }];
}

/**
 * The arm journal's retired file, for the `listener-arms` ledger's import.
 *
 * @param home the Slopweaver home
 * @returns the file to import
 */
export function listenerArmsImportFiles({ home }: { home: string }): Result<readonly LedgerImportFile[], never> {
  return ok(singleFile({ home, path: stateHomePaths({ home }).live.listener.armsJsonl }));
}

/**
 * The captured-tag queue's retired file, for the `listener-captures` ledger's import.
 *
 * @param home the Slopweaver home
 * @returns the file to import
 */
export function listenerCapturesImportFiles({ home }: { home: string }): Result<readonly LedgerImportFile[], never> {
  return ok(singleFile({ home, path: stateHomePaths({ home }).live.listener.queueJsonl }));
}

/**
 * The retired connection reading, for the `listener-connections` register's import.
 *
 * @param home the Slopweaver home
 * @returns the reading, `undefined` when the file is not there, or why it would not read
 */
export function readRetiredConnectionObservation({
  home,
}: {
  home: string;
}): Result<SocketConnectionObservation | undefined, ListenerStateError> {
  const path = stateHomePaths({ home }).live.listener.connectionsJson;
  const source = relative(home, path);
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch (error: unknown) {
    if (isAbsentError({ error, path })) {
      return ok(undefined);
    }
    return err(ListenerStateErrors.importUnreadable({ detail: errorMessage({ error }), source }));
  }
  let raw: unknown;
  try {
    raw = safeJsonParse({ label: "retired listener connection reading", text });
  } catch (error: unknown) {
    return err(ListenerStateErrors.importUnreadable({ detail: errorMessage({ error }), source }));
  }
  return parseSocketConnectionObservation({ raw });
}
