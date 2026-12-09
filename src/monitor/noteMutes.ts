/**
 * "NEVER FOR THIS KIND", REMEMBERED — one entry per monitor kind whose NOTE the owner muted, from the note's More… page
 * or `slopweaver hand mute add <kind>`, kept in the `hand-note-mutes` register (`./kindAnswerStore.ts`).
 *
 * A mute silences that kind's floating note and nothing else. The card is still posted, still on the Queue, still in
 * `hand list` and the push banner; only the automatic raises (`./kindAnswerGate.ts`) keep it down. An explicit
 * `hand show` still draws it, because the owner asked. `hand mute remove <kind>` reverses it, and a notice kind is never
 * muted: its note is its only delivery (`./noteAnswers.ts`).
 *
 * Fail closed: an entry that stands is a mute, whether or not it reads, so a torn record never brings back a note the
 * owner asked never to see again. `hand mute list` names it as unreadable so the owner can remove it.
 *
 * This module owns the record's shape and the read of the retired `hand-steps/mutes/` directory, which the register's
 * one-time import is the only caller of.
 */
import { isRecord } from "../lib/parsers.js";
import { err, ok, type Result } from "../lib/result.js";
import { stateHomePaths } from "../stateHome.js";

import { type KindAnswerFileError, MonitorErrors } from "./errors.js";
import { type KindAnswerRead, readRetiredKindAnswers } from "./kindAnswerFiles.js";
import { isMonitorId } from "./registry.js";
import type { MonitorId } from "./types.js";

/** Where a mute came from: the owner's press on one step's note, or the `hand mute add` verb. */
type MuteOrigin = { readonly kind: "note"; readonly stepId: string } | { readonly kind: "command" };

/** One mute, as the store keeps it. */
export interface NoteMute {
  readonly monitorId: MonitorId;
  /** When the owner gave the answer, ISO 8601. */
  readonly mutedIso: string;
  readonly from: MuteOrigin;
}

/**
 * Every mute the retired `hand-steps/mutes/` directory holds, and every file there that would not read — the
 * `hand-note-mutes` register's one-time import source, and nothing else's.
 *
 * @param home the state home
 * @returns the mutes, sorted by kind
 */
export function readNoteMutes({ home }: { home: string }): KindAnswerRead<NoteMute> {
  return readRetiredKindAnswers({
    dir: stateHomePaths({ home }).handNoteMutesDir,
    label: "monitor note mute",
    parse: parseNoteMute,
  });
}

/**
 * Check one mute record — a retired file's, or an entry of the `hand-note-mutes` store row (`./kindAnswerStore.ts`).
 * A record naming a kind other than its key is refused, never applied to either.
 *
 * @param object what the record held
 * @param key the kind its file name or entry key says
 * @param path where the record sits, named in a refusal
 * @returns the mute, or why it would not read
 */
export function parseNoteMute({
  object,
  key,
  path,
}: {
  object: Record<string, unknown>;
  key: string;
  path: string;
}): Result<NoteMute, KindAnswerFileError> {
  const { monitorId, mutedIso, from } = object;
  if (typeof monitorId !== "string" || !isMonitorId(monitorId)) {
    return err(MonitorErrors.kindAnswerStore({ cause: `"${String(monitorId)}" is not a declared monitor`, path }));
  }
  if (monitorId !== key) {
    return err(MonitorErrors.kindAnswerStore({ cause: `the record names ${monitorId}, not its file's ${key}`, path }));
  }
  if (typeof mutedIso !== "string" || Number.isNaN(Date.parse(mutedIso))) {
    return err(MonitorErrors.kindAnswerStore({ cause: "the record's mute instant is not a date", path }));
  }
  const origin = muteOriginOf({ from });
  if (origin === undefined) {
    return err(MonitorErrors.kindAnswerStore({ cause: "the record says nowhere it came from", path }));
  }
  return ok({ from: origin, monitorId, mutedIso });
}

/**
 * A stored origin, checked.
 *
 * @param from the record's `from` field as parsed
 * @returns the origin, or undefined when it is neither shape
 */
function muteOriginOf({ from }: { from: unknown }): MuteOrigin | undefined {
  if (!isRecord(from)) {
    return undefined;
  }
  const { kind, stepId } = from;
  if (kind === "command") {
    return { kind: "command" };
  }
  if (kind === "note" && typeof stepId === "string" && stepId.length > 0) {
    return { kind: "note", stepId };
  }
  return undefined;
}
