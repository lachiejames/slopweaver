/**
 * Where a dispatched worker writes down WHICH visible session it actually is — the one fact the loop needs
 * to render that worker's card from a good source, and the one fact only the worker itself can know.
 *
 * ## The gap this closes
 *
 * `turn watch` renders the card's `now:` line from the worker's own Claude Code transcript
 * (`./workerLog.ts`'s `latestWorkerActivity`), which carries the TOOL and its TARGET. It can do that because
 * it runs INSIDE the worker, so `detectSupervisorSession({ env })` hands it the session id for free. The
 * loop's `turn dispatch --sweep` runs somewhere else entirely and has no such environment, so its own
 * courtesy card push falls back to scraping the worker's terminal SCREEN (`./liveStatus.ts`) — a heuristic
 * over free-form text with no grammar, and the source of the `─` details measured on ask
 * `C0SYN000009/1789344513.735589`.
 *
 * The dispatch record (`./dispatch.ts`'s `FreshDispatchRecord`) already names the worker's `cwd`, host and
 * cmux workspace, but not its HOST SESSION id — cmux's workspace ref and Claude Code's session id are two
 * different identifiers, and only the second one names a transcript. So the worker records it here, and the
 * sweep reads it.
 *
 * ## Why a sidecar rather than a field on the dispatch record
 *
 * Two reasons, and the first is mechanical. `dispatchStore.ts`'s own header exists because `turn dispatch`
 * writes that record and the worker's `turn resume` reads it back immediately; making the worker a second
 * WRITER of the same file is precisely the race that atomic rename was chosen to avoid. The second is the
 * rule that module states about itself: the dispatch record holds request and LOCATOR facts decided at
 * dispatch time, never something a later process learned.
 *
 * This is the same shape, and the same reasoning, as `./turnMarkerStore.ts` — a separate file, keyed
 * identically, written by the worker, and **generation-bound by `leaseExpiresAt`** so a record left over
 * from an earlier attempt at the same ask can never be read as this attempt's.
 *
 * ## What it does NOT change
 *
 * Reading the transcript is reading a local file the harness wrote, from a session the owner can see, and no
 * model runs on this path — doctrine rule 2 is about a headless MODEL and starts none here. Nothing about
 * this record reaches a provider: it is one hop in deciding what the card's own detail line says.
 */

import { err, ok, type Result } from "#lib/result.js";

import { isRecord } from "../../lib/parsers.js";
import { detectSupervisorSession } from "../../supervisor/session.js";
import type { AskIdentity } from "../ask/identity.js";
import { currentGenerationDispatchRecord, type DispatchStores } from "./dispatchStore.js";
import { askKeyOf, overwriteKeyed, type TurnKeyedOps } from "./turnRecordStore.js";
import type { TurnRecordError, TurnStoreError } from "./turnRecordErrors.js";

/**
 * The visible session a dispatched worker is running as, in its own words.
 *
 * `cwd` is recorded alongside the id because a transcript path is a function of BOTH
 * (`./workerLog.ts`'s `transcriptPath` slugs the working directory), and the worker's own `process.cwd()` is
 * the authority on which checkout it opened — the dispatch record's `session.cwd` is the plan's intent,
 * which a worker that moved would leave wrong.
 */
export interface WorkerSessionRecord {
  readonly host: "claude-code" | "codex";
  readonly sessionId: string;
  readonly cwd: string;
  readonly leaseExpiresAt: string;
  /** When the worker last announced itself — a record refreshed on every `turn status`, not only at pickup. */
  readonly recordedAtIso: string;
}

/** The worker-session records, one per ask, and the one indexed lookup the bot-turn hook asks by session id. */
export interface WorkerSessionPort {
  /** The ask's record, any generation; absent or one that will not decode is `undefined`. */
  readonly read: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
  }) => Promise<Result<WorkerSessionRecord | undefined, TurnRecordError>>;
  /** Record the ask's worker over whatever stands there. */
  readonly write: (request: {
    readonly home: string;
    readonly identity: AskIdentity;
    readonly record: WorkerSessionRecord;
  }) => Promise<Result<void, TurnRecordError>>;
  /**
   * Every ask whose stored record names this session id, current generation or not — the indexed lookup that replaced
   * listing the whole directory. `record` is `undefined` for a row that names the id but will not decode.
   */
  readonly findBySessionId: (request: {
    readonly home: string;
    readonly sessionId: string;
  }) => Promise<
    Result<readonly { readonly askKey: string; readonly record: WorkerSessionRecord | undefined }[], TurnRecordError>
  >;
}

/** Whether a value carries every field a {@link WorkerSessionRecord} declares. */
function isWorkerSessionRecord(value: unknown): value is WorkerSessionRecord {
  return (
    isRecord(value) &&
    (value["host"] === "claude-code" || value["host"] === "codex") &&
    typeof value["sessionId"] === "string" &&
    value["sessionId"].length > 0 &&
    typeof value["cwd"] === "string" &&
    value["cwd"].length > 0 &&
    typeof value["leaseExpiresAt"] === "string" &&
    typeof value["recordedAtIso"] === "string"
  );
}

/**
 * The worker-session port over one per-key register.
 *
 * @param register the `slack-worker-sessions` register's operations
 * @returns the port
 */
export function workerSessionPortOver({ register }: { register: TurnKeyedOps }): WorkerSessionPort {
  return {
    findBySessionId: async ({ home, sessionId }) => {
      const found = await register.findByDocumentField({ field: "sessionId", home, value: sessionId });
      if (found.isErr()) {
        return err(found.error);
      }
      return ok(
        found.value.map((row) => ({
          askKey: row.key,
          record: isWorkerSessionRecord(row.document) ? row.document : undefined,
        })),
      );
    },
    read: async ({ home, identity }) => {
      const stored = await register.get({ home, key: askKeyOf({ identity }) });
      if (stored.isErr()) {
        return err(stored.error);
      }
      const document = stored.value?.document;
      return ok(isWorkerSessionRecord(document) ? document : undefined);
    },
    write: async ({ home, identity, record }) => {
      const written = await overwriteKeyed({ document: record, home, key: askKeyOf({ identity }), register });
      return written.isErr() ? err(written.error) : ok(undefined);
    },
  };
}

/** The stores a worker announcement reads and writes. */
export type WorkerSessionStores = DispatchStores & {
  readonly turnRecords: { readonly workerSessions: WorkerSessionPort };
};

/**
 * Announce, from inside the worker, which visible session it is — the one call `turn resume` and `turn status` both
 * make, so the loop's sweep has a transcript to read from the worker's first command onward and keeps having one if
 * the session is ever re-seated mid-turn.
 *
 * Three things make this a no-op rather than a failure, and each is deliberate: an ask with no CURRENT dispatch record
 * is not a dispatched turn at all (an inline turn calls `turn status` too); a session whose host is `explicit` carries
 * a session URL a caller typed, which names no transcript; and a store that refused costs the card its better detail
 * source and nothing else. None of the three is worth failing a worker's turn over.
 *
 * @param askIdentity the exact ask this worker was dispatched for
 * @param cwd the worker's own working directory — half of the transcript path
 * @param home the resolved state home
 * @param nowIso the instant to record the announcement at
 * @param session the visible session this process detected itself to be
 * @param stores the turn records and the ask ledgers
 * @returns whether a record was written
 */
export async function announceWorkerSession({
  askIdentity,
  cwd,
  home,
  nowIso,
  session,
  stores,
}: {
  askIdentity: AskIdentity;
  cwd: string;
  home: string;
  nowIso: string;
  session: { readonly host: string; readonly id: string };
  stores: WorkerSessionStores;
}): Promise<boolean> {
  if (session.host !== "claude-code" && session.host !== "codex") {
    return false;
  }
  const record = await currentGenerationDispatchRecord({ askIdentity, home, stores });
  if (record.isErr() || record.value === undefined) {
    return false;
  }
  const written = await stores.turnRecords.workerSessions.write({
    home,
    identity: askIdentity,
    record: {
      cwd,
      host: session.host,
      leaseExpiresAt: record.value.leaseExpiresAt,
      recordedAtIso: nowIso,
      sessionId: session.id,
    },
  });
  return written.isOk();
}

/**
 * {@link announceWorkerSession} for THIS process, resolving its own session, directory and clock — the one-line call
 * `turn resume` and `turn status` actually make.
 *
 * The wrapper exists because the three things it resolves are the same three every time: a caller that had to pass
 * them could pass a DIFFERENT session than the one whose transcript it is about, which is the only way this record can
 * lie.
 *
 * @param askIdentity the exact ask this worker was dispatched for
 * @param home the resolved state home
 * @param stores the turn records and the ask ledgers
 * @returns whether a record was written
 */
export async function announceThisSession({
  askIdentity,
  home,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  stores: WorkerSessionStores;
}): Promise<boolean> {
  const detected = detectSupervisorSession({ env: process.env });
  if (detected.kind !== "active") {
    return false;
  }
  return announceWorkerSession({
    askIdentity,
    cwd: process.cwd(),
    home,
    nowIso: new Date().toISOString(),
    session: detected.session,
    stores,
  });
}

/**
 * Read one ask's worker-session record back, but ONLY when it belongs to the ask's CURRENT dispatch generation.
 * Absent, a record that will not decode, or one whose `leaseExpiresAt` no longer matches the current generation all
 * read as `undefined` — exactly as `./turnMarkerStore.ts`'s reader does — and a store that cannot be reached refuses.
 *
 * @param askIdentity the exact ask to read the worker session for
 * @param home the resolved state home
 * @param stores the turn records and the ask ledgers
 * @returns the current generation's worker session, `undefined`, or the outage
 */
export async function currentGenerationWorkerSession({
  askIdentity,
  home,
  stores,
}: {
  askIdentity: AskIdentity;
  home: string;
  stores: WorkerSessionStores;
}): Promise<Result<WorkerSessionRecord | undefined, TurnStoreError>> {
  const worker = await stores.turnRecords.workerSessions.read({ home, identity: askIdentity });
  if (worker.isErr()) {
    return err(worker.error);
  }
  if (worker.value === undefined) {
    return ok(undefined);
  }
  const record = await currentGenerationDispatchRecord({ askIdentity, home, stores });
  if (record.isErr()) {
    return err(record.error);
  }
  return ok(record.value?.leaseExpiresAt === worker.value.leaseExpiresAt ? worker.value : undefined);
}
