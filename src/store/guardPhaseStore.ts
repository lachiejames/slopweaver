/**
 * The effectful half of the guard-phase check (`./guardPhase.ts`): read a store's receipt and triggers, and read the
 * fingerprint that has landed on `origin/main`. The receipt is written by `./migrate.ts`, inside the apply's lock.
 *
 * The landed read is local git only. It resolves the ref this checkout already holds and never fetches, so the door
 * that calls it on every verb touches no network; a ref that is missing or unreadable is reported as such, and the
 * caller treats it as "not landed".
 */
import { execFileSync } from "node:child_process";

import type postgres from "postgres";

import { err, ok, type Result } from "#lib/result.js";

import { type StoreError, StoreErrors } from "./errors.js";
import type { LandedFingerprintRead } from "./guardCatchUpCore.js";
import { type LiveGuardPhase, parseLandedGuardFingerprint } from "./guardPhase.js";
import { GIT_READ_TIMEOUT_MS, landedGitEnv, landedUnreadable } from "./landedRead.js";
import { firstLineOf } from "./migrate.js";
import { GUARD_PHASE_RECEIPT_ID } from "./schema/guardPhase.js";

/** Where the fingerprint literal lives, relative to a checkout's root. */
export const GUARD_PHASE_FINGERPRINT_PATH = "src/store/guardPhaseFingerprint.ts";

/**
 * Read the guard phase's receipt and every trigger on a `public` table.
 *
 * The receipt table is looked up first, in its own statement, because Postgres resolves a relation when it plans a
 * statement: a store whose migrations predate the table reads as having no receipt rather than failing.
 *
 * @param sql an open connection
 * @returns what the store holds, or the read failure
 */
export async function readGuardPhase({ sql }: { sql: postgres.Sql }): Promise<Result<LiveGuardPhase, StoreError>> {
  try {
    const present = await sql<{ present: boolean }[]>`
      select to_regclass('public.store_guard_phase') is not null as present`;
    let fingerprint: string | undefined;
    if (present[0]?.present === true) {
      const rows = await sql<{ fingerprint: string }[]>`
        select fingerprint from public.store_guard_phase where phase = ${GUARD_PHASE_RECEIPT_ID}`;
      fingerprint = rows[0]?.fingerprint;
    }
    const triggers = await sql<{ table: string; name: string; enabled: string }[]>`
      select c.relname as "table", t.tgname as name, t.tgenabled::text as enabled
      from pg_trigger t join pg_class c on c.oid = t.tgrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'public' and not t.tgisinternal
      order by c.relname, t.tgname`;
    return ok({
      fingerprint,
      triggers: triggers.map((row) => ({ enabled: row.enabled, name: row.name, table: row.table })),
    });
  } catch (error: unknown) {
    return err(StoreErrors.lifecycleReadFailed({ detail: firstLineOf({ error }), subject: "guard-phase" }));
  }
}

/**
 * The guard-phase fingerprint the landed ref declares, read from this checkout's own refs with no fetch.
 *
 * The ref is resolved to one commit and the file read from that commit under `./landedRead.ts` `landedGitEnv` —
 * `refs/replace/` ignored and no lazy fetch, so a partial clone missing the blob reads unreadable rather than
 * asking its remote — the same discipline as `./lifecycle.ts` `readLandedMigrations`.
 *
 * @param cwd the checkout whose refs are read
 * @param baseRef the ref a guard phase must have landed on
 * @returns the fingerprint, or why it could not be read
 */
export function readLandedGuardFingerprint({ cwd, baseRef }: { cwd: string; baseRef: string }): LandedFingerprintRead {
  const options = {
    encoding: "utf8",
    env: landedGitEnv(),
    killSignal: "SIGKILL",
    maxBuffer: 1024 * 1024,
    stdio: "pipe",
    timeout: GIT_READ_TIMEOUT_MS,
  } as const;
  let text: string;
  try {
    const commit = execFileSync("git", ["-C", cwd, "rev-parse", "--verify", `${baseRef}^{commit}`], options).trim();
    text = execFileSync("git", ["-C", cwd, "show", `${commit}:${GUARD_PHASE_FINGERPRINT_PATH}`], options);
  } catch (error: unknown) {
    return { baseRef, unreadable: landedUnreadable({ baseRef, error }) };
  }
  const fingerprint = parseLandedGuardFingerprint({ text });
  if (fingerprint === undefined) {
    return { baseRef, unreadable: `${baseRef}'s ${GUARD_PHASE_FINGERPRINT_PATH} declares no single fingerprint` };
  }
  return { baseRef, fingerprint };
}
