/**
 * The detective waves a bot turn planned with `--ask`, as `slack-detective-waves` store rows keyed
 * `<channel>-<messageTs>/<wave>` — the `wave.json` record `turn freeze` carries.
 *
 * Only the record is durable. The briefs a wave hands its detectives and the reports they write back are working
 * files for a RUNNING wave, under the home's runtime directory (`src/detective/waveHome.ts`): detective sessions write
 * them with their own Write tool, nothing durable reads them, and the record names them.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskIdentity } from "../ask/identity.js";
import type { TurnRecordError } from "./turnRecordErrors.js";
import { askKeyOf, keyedRowsWithPrefix, type TurnKeyedOps, unparseableImportReason } from "./turnRecordStore.js";

/** One stored wave: its directory name, its record and when the record was written. */
interface StoredDetectiveWave {
  readonly waveName: string;
  readonly wave: unknown;
  readonly updatedAt: Date;
}

/** The detective waves, one row per wave of an ask. */
export interface DetectiveWavePort {
  /** Record one wave; a wave name is minted per planning instant, so a second record of it is `TURN_RECORD_ALREADY_EXISTS`. */
  readonly record: (request: {
    readonly home: string;
    readonly identity: Pick<AskIdentity, "channel" | "messageTs">;
    readonly waveName: string;
    readonly wave: unknown;
  }) => Promise<Result<void, TurnRecordError>>;
  /** Every wave of one ask, in name order; a record the import could not parse is skipped. */
  readonly listForAsk: (request: {
    readonly home: string;
    readonly identity: Pick<AskIdentity, "channel" | "messageTs">;
  }) => Promise<Result<readonly StoredDetectiveWave[], TurnRecordError>>;
}

/**
 * The detective-wave port over one per-key register.
 *
 * @param register the `slack-detective-waves` register's operations
 * @returns the port
 */
export function detectiveWavePortOver({ register }: { register: TurnKeyedOps }): DetectiveWavePort {
  return {
    listForAsk: async ({ home, identity }) => {
      const askKey = askKeyOf({ identity });
      const rows = await keyedRowsWithPrefix({ home, keyPrefix: `${askKey}/`, register });
      return rows.map((stored) =>
        stored
          .filter((row) => unparseableImportReason({ value: row.document }) === undefined)
          .map((row) => ({ updatedAt: row.updatedAt, wave: row.document, waveName: row.key.slice(askKey.length + 1) })),
      );
    },
    record: async ({ home, identity, waveName, wave }) => {
      const written = await register.insertIfAbsent({
        document: wave,
        home,
        key: `${askKeyOf({ identity })}/${waveName}`,
      });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
  };
}
