/**
 * In-memory Codex pass and review-attempt registers for unit tests: the REAL store-backed ports
 * (`src/codex/passStorePort.ts`, `src/codex/reviewAttemptStorePort.ts`) over a `Map` standing in for the
 * `codex_pass` and `codex_review_attempt` rows, with the insert-if-absent semantics the Postgres statements have.
 * A seam, not a mock (`.claude/rules/testing.md`): nothing is stubbed out of a module, and a plain object of
 * functions is passed where the production one would be.
 */

import { isDeepStrictEqual } from "node:util";

import type { CodexPassPort } from "../codex/passPort.js";
import { CodexPassStoreErrors } from "../codex/passStoreErrors.js";
import { type StoredPassRow, storeCodexPassPort } from "../codex/passStorePort.js";
import {
  type ClaimAddress,
  type ReviewAttemptPort,
  type ReviewAttemptRows,
  storeReviewAttemptPort,
} from "../codex/reviewAttemptStorePort.js";
import { ReviewAttemptErrors } from "../codex/reviewAttempts.js";
import type { CodexArtifactRecord } from "../codex/types.js";
import { unsetFieldAsNull } from "../lib/absent.js";
import type { IdentityOf } from "../lib/processIdentity.js";
import { err, ok, unwrap } from "../lib/result.js";
import { UNPROJECTABLE_PASS_OUTCOME } from "../store/fleet/codexPassSentinel.js";

/** The in-memory pass register: one row per artifact id, and a count of the connections opened. */
export interface MemoryCodexPassStore {
  readonly rows: Map<string, StoredPassRow>;
  opened: number;
}

/**
 * A fresh, empty in-memory pass register.
 *
 * @returns the store, holding no pass
 */
export function memoryCodexPassStore(): MemoryCodexPassStore {
  return { opened: 0, rows: new Map() };
}

/**
 * The store-backed pass port over an in-memory store — the drop-in for `codexPassPort()` in a unit test.
 *
 * @param store the in-memory store to use, when a test wants to inspect or seed it; a fresh one otherwise
 * @returns the port
 */
export function memoryCodexPassPort({
  store = memoryCodexPassStore(),
}: { store?: MemoryCodexPassStore } = {}): CodexPassPort {
  return storeCodexPassPort({
    seams: {
      connect: () => {
        store.opened += 1;
        return Promise.resolve(
          ok({
            close: () => Promise.resolve(),
            insert: ({ row }) => {
              if (store.rows.has(row.id)) {
                return Promise.resolve(ok(false));
              }
              store.rows.set(row.id, {
                artifactBytes: unsetFieldAsNull({ key: "artifactBytes", record: row }),
                id: row.id,
                recordBytes: unsetFieldAsNull({ key: "recordBytes", record: row }),
                unprojectable: row.outcome === UNPROJECTABLE_PASS_OUTCOME,
              });
              return Promise.resolve(ok(true));
            },
            readAll: () =>
              Promise.resolve(
                ok(
                  [...store.rows.values()]
                    .filter((row) => row.artifactBytes !== null || row.recordBytes === null)
                    .toSorted((a, b) => a.id.localeCompare(b.id))
                    .map((row) => ({ ...row, artifactBytes: null })),
                ),
              ),
            readOne: ({ artifactId }) => Promise.resolve(ok(store.rows.get(artifactId))),
          }),
        );
      },
    },
  });
}

/** The outage every operation of {@link unavailableCodexPassPort} refuses with. */
export const CODEX_PASS_FIXTURE_OUTAGE = CodexPassStoreErrors.storeUnavailable({
  doing: "be opened",
  reason: "connect ECONNREFUSED 127.0.0.1:54322 (a fixture outage)",
});

/**
 * A pass port whose store cannot be reached — every read and write refuses, exactly as an outage does.
 *
 * @returns the port
 */
export function unavailableCodexPassPort(): CodexPassPort {
  return storeCodexPassPort({ seams: { connect: () => Promise.resolve(err(CODEX_PASS_FIXTURE_OUTAGE)) } });
}

/**
 * Publish each record through a port exactly as a finished pass does. Throws on a refusal: a fixture that could not
 * seed its world is a broken test.
 *
 * @param port the port to publish through
 * @param home the home the port is asked about
 * @param records the records to store, in order
 */
export async function putPasses({
  home,
  port,
  records,
}: {
  home: string;
  port: CodexPassPort;
  records: readonly CodexArtifactRecord[];
}): Promise<void> {
  for (const record of records) {
    unwrap(await port.publish({ home, record }));
  }
}

/** The in-memory attempt register: claim documents by their address. */
export interface MemoryReviewAttemptStore {
  readonly claims: Map<string, unknown>;
}

/**
 * A fresh, empty in-memory attempt register.
 *
 * @returns the store, holding no claim
 */
export function memoryReviewAttemptStore(): MemoryReviewAttemptStore {
  return { claims: new Map() };
}

/** One address as a map key. */
function addressKey({ address }: { address: ClaimAddress }): string {
  return `${address.key.diffSha256}\u0000${address.key.propertyId}\u0000${address.slot}\u0000${String(address.generation)}`;
}

/** Whether an address still holds exactly `held`, compared as JSON documents the way the store's `jsonb` compares. */
function holds({
  address,
  held,
  store,
}: {
  address: ClaimAddress;
  held: unknown;
  store: MemoryReviewAttemptStore;
}): boolean {
  return isDeepStrictEqual(store.claims.get(addressKey({ address })), JSON.parse(JSON.stringify(held)));
}

/**
 * The row operations over the in-memory attempt store, with the claim insert doing nothing on a taken address.
 *
 * @param store the in-memory store the rows address
 * @returns the rows
 */
export function memoryReviewAttemptRows({ store }: { store: MemoryReviewAttemptStore }): ReviewAttemptRows {
  return {
    close: () => Promise.resolve(),
    insert: ({ address, claim }) => {
      const key = addressKey({ address });
      if (store.claims.has(key)) {
        return Promise.resolve(ok(false));
      }
      store.claims.set(key, JSON.parse(JSON.stringify(claim)));
      return Promise.resolve(ok(true));
    },
    readNewest: ({ key, slot }) => {
      let newest: { generation: number; claim: unknown } | undefined;
      for (let generation = 0; ; generation += 1) {
        const claim = store.claims.get(addressKey({ address: { generation, key, slot } }));
        if (claim === undefined) {
          break;
        }
        newest = { claim, generation };
      }
      return Promise.resolve(ok(newest));
    },
    remove: ({ address, held }) => {
      if (!holds({ address, held, store })) {
        return Promise.resolve(ok(false));
      }
      store.claims.delete(addressKey({ address }));
      return Promise.resolve(ok(true));
    },
    settle: ({ address, claim, held }) => {
      if (!holds({ address, held, store })) {
        return Promise.resolve(ok(false));
      }
      store.claims.set(addressKey({ address }), JSON.parse(JSON.stringify(claim)));
      return Promise.resolve(ok(true));
    },
  };
}

/**
 * The store-backed attempt port over an in-memory store — the drop-in for `reviewAttemptPort()` in a unit test.
 *
 * @param store the in-memory store to use; a fresh one otherwise
 * @param identityOf how a claimant's pid is judged; every pid reads as this process by default
 * @param self the claimant a Codex claim records
 * @returns the port
 */
export function memoryReviewAttemptPort({
  identityOf = () => ({ running: true, start: "fixture-start", zombie: false }),
  self = () => ({ pid: 4242, start: "fixture-start" }),
  store = memoryReviewAttemptStore(),
}: {
  identityOf?: IdentityOf;
  self?: () => { readonly pid: number; readonly start: string | undefined };
  store?: MemoryReviewAttemptStore;
} = {}): ReviewAttemptPort {
  return storeReviewAttemptPort({
    seams: { connect: () => Promise.resolve(ok(memoryReviewAttemptRows({ store }))), identityOf, self },
  });
}

/**
 * An attempt port whose store cannot be reached.
 *
 * @returns the port
 */
export function unavailableReviewAttemptPort(): ReviewAttemptPort {
  const outage = ReviewAttemptErrors.storeUnavailable({ doing: "be opened", reason: "a fixture outage" });
  return storeReviewAttemptPort({
    seams: {
      connect: () => Promise.resolve(err(outage)),
      identityOf: () => ({ running: false, start: undefined, zombie: false }),
      self: () => ({ pid: 1, start: undefined }),
    },
  });
}
