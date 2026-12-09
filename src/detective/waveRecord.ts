/**
 * Write a planned wave's own record — the `wave.json` beside its briefs, and, when the wave belongs to a bot turn
 * (`--ask`), the same document as that turn's `slack-detective-waves` store row, which is what `turn freeze` carries.
 *
 * The file is the running wave's working copy (detectives and the session read it beside the briefs); the row is the
 * record. Both verbs that plan a wave (`store detect`, `knowledge detect`) write through here, so neither can store one
 * half without the other.
 */
import { join } from "node:path";

import { err, ok, type Result } from "../lib/result.js";
import { safeJsonStringify } from "../lib/safeJson.js";
import { writeFileAtomic } from "../lib/writeAtomic.js";
import type { DetectiveWavePort } from "../live/turn/detectiveWaveStore.js";
import type { TurnRecordError } from "../live/turn/turnRecordErrors.js";
import { WAVE_RECORD_FILE, type WaveAsk } from "./waveHome.js";

/**
 * Write a wave's record: the working file, then — with a turn — its store row.
 *
 * @param out the wave's directory
 * @param ask the turn the wave joins, or `null` outside any turn
 * @param record the wave's record document
 * @param label what the record is, named if it would not serialise
 * @param home the state home whose store holds the row
 * @param waves the detective-wave port
 * @returns nothing, or the store's refusal
 */
export async function writeWaveRecord({
  out,
  ask,
  record,
  label,
  home,
  waves,
}: {
  out: string;
  ask: WaveAsk | null;
  record: Readonly<Record<string, unknown>>;
  label: string;
  home: string;
  waves: DetectiveWavePort;
}): Promise<Result<void, TurnRecordError>> {
  writeFileAtomic({
    contents: `${safeJsonStringify({ label, space: 2, value: record })}\n`,
    path: join(out, WAVE_RECORD_FILE),
  });
  if (ask === null) {
    return ok(undefined);
  }
  const stored = await waves.record({ home, identity: ask.identity, wave: record, waveName: ask.waveName });
  return stored.isErr() ? err(stored.error) : ok(undefined);
}
