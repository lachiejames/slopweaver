/**
 * The replay lane's store: one freshly migrated proof database per case, selected by the materialised fixture home
 * itself, so the shipped verb a case spawns AND the in-process reads it asserts with both reach the same rows.
 *
 * ## Why a real database, and why selected through the home
 *
 * The per-ask turn records, the ask ledgers and every other `live/` record are store rows now, and a replay spawns the
 * real `bin/slopweaver` — a separate process no in-memory fake can be injected into. So each case copies a migrated
 * template (`./subprocess/proofDatabase.ts`) and writes its URL to `<home>/secrets/store-url`, the selection
 * `store/config.ts` reads once `SLOPWEAVER_STORE_URL` is unset — which `setup-ambient-home.ts` guarantees in the test
 * process and which a replay's minimal child environment never carries. The fixture keeps the retired `live/slack/`
 * layout, so the verb's first store operation IMPORTS it through the same one-time import production uses: no fixture is
 * re-frozen, and none is hand-edited.
 *
 * ## Required everywhere, never skipped
 *
 * Without a store the verb a case spawns cannot read its own records, so a run without the admin connection FAILS in
 * the lane's `beforeAll`, naming it, rather than switching the file off — the subprocess job and `github lap` both
 * provide `STORE_PROOF_ADMIN_URL`, and `proofAdminUrl` throws in CI without it. Locally:
 *
 *   STORE_PROOF_ADMIN_URL=postgresql://postgres:postgres@127.0.0.1:55322/postgres \
 *     yarn vitest run --config config/vitest/subprocess.ts src/__tests__/subprocess/replay/<file>
 */
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterAll, afterEach, beforeAll } from "vitest";

import { unwrap } from "../lib/result.js";
import type { AskIdentity } from "../live/ask/identity.js";
import { type TurnStores, turnStores } from "../live/turn/ports.js";
import { turnMarkersImport } from "../live/turn/turnRecordHomeImport.js";
import { askKeyOf, productionTurnKeyed } from "../live/turn/turnRecordStore.js";
import { stateHomePaths } from "../stateHome.js";
import { STORE_URL_SECRET } from "../store/config.js";
import {
  openProofTemplate,
  type ProofDatabase,
  type ProofTemplate,
  proofAdminUrl,
} from "./subprocess/proofDatabase.js";

/**
 * The production turn stores, for a case's in-process reads: they resolve the database through the home's own
 * selection, so they read exactly the rows the spawned verb wrote.
 *
 * @returns the stores
 */
export function replayStores(): TurnStores {
  return turnStores();
}

/**
 * The ask lifecycle as the store holds it for one home — what a case used to read off `live/slack/asks.jsonl`.
 *
 * @param home the materialised fixture home, already selected
 * @returns the log's text, one event per line
 */
export async function replayAskLogText({ home }: { home: string }): Promise<string> {
  return unwrap(await replayStores().askLedgers.asks.readAll({ home }));
}

/**
 * Remove one ask's durable turn marker from the store — what a case used to do with `rmSync` on the marker file, to
 * put the world back to "no marker" after a verb wrote one. Absent already is a no-op; a refusal throws, because a
 * case that thinks it cleared the marker and did not would assert the wrong branch.
 *
 * @param home the materialised fixture home, already selected
 * @param identity the ask
 */
export async function replayRemoveTurnMarker({
  home,
  identity,
}: {
  home: string;
  identity: Pick<AskIdentity, "channel" | "messageTs">;
}): Promise<void> {
  const markers = productionTurnKeyed({ readImport: turnMarkersImport, register: "slack-turn-markers" });
  const key = askKeyOf({ identity });
  const stored = unwrap(await markers.get({ home, key }));
  if (stored !== undefined) {
    unwrap(await markers.compareAndDelete({ expectedRevision: stored.revision, home, key }));
  }
}

/** One replay file's store: how a case selects a fresh database for its home. */
export interface ReplayStoreLane {
  /** Copy a fresh migrated database and select it for `home` (dropped after the case). */
  readonly select: (request: { readonly home: string }) => Promise<void>;
}

/**
 * Register one replay file's store hooks and hand back how its cases select a database. Called inside the file's
 * `describe` (or at its top level), so the hooks are that block's. With no admin connection the `beforeAll` throws,
 * which fails every case in the block rather than skipping it.
 *
 * @param prefix the databases' name prefix, a lower-case identifier naming the file
 * @returns the lane
 */
export function replayStoreLane({ prefix }: { prefix: string }): ReplayStoreLane {
  let template: ProofTemplate | undefined;
  const open: ProofDatabase[] = [];
  beforeAll(async () => {
    const adminUrl = proofAdminUrl();
    if (adminUrl === undefined) {
      throw new Error(
        "STORE_PROOF_ADMIN_URL is unset: every live/ record a replayed verb reads is a store row, so this file needs a throwaway store to run against",
      );
    }
    template = await openProofTemplate({ adminUrl, prefix });
  }, 120_000);
  afterEach(async () => {
    for (const database of open.splice(0)) {
      await database.drop();
    }
  });
  afterAll(async () => {
    // Absent only when `beforeAll` refused for want of a store, which has already failed the file.
    if (template !== undefined) {
      await template.drop();
    }
  });
  return {
    select: async ({ home }) => {
      if (template === undefined) {
        throw new Error(
          "replayStoreLane.select ran with no proof template — the lane's beforeAll refused or never ran",
        );
      }
      const database = await template.open();
      open.push(database);
      const { secrets } = stateHomePaths({ home });
      mkdirSync(secrets, { mode: 0o700, recursive: true });
      const path = join(secrets, STORE_URL_SECRET);
      writeFileSync(path, database.storeUrl, { mode: 0o600 });
      chmodSync(path, 0o600);
    },
  };
}
