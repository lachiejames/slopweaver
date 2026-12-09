/**
 * The Postgres half of the store-backed review-attempt register: open the store, and the four statements over
 * `codex_review_attempt`. `./reviewAttemptStorePort.ts` owns every decision; this module only speaks SQL.
 *
 * Every connection comes from `connectStore`, and every failure becomes `ATTEMPT_STORE_UNAVAILABLE`, never an empty
 * slot. The claim insert is `ON CONFLICT DO NOTHING ... RETURNING` on the full address, so a lost race answers
 * `false` and the loser reads as running.
 */
import { and, desc, eq, sql } from "drizzle-orm";

import { processIdentityOf } from "#lib/processIdentity.js";
import { err, ok, type Result } from "#lib/result.js";

import { connectStore, type StoreClient } from "../store/client.js";
import { codexReviewAttemptTable } from "../store/schema/codexReviewAttempt.js";
import {
  type ClaimAddress,
  currentProcessClaimant,
  type ReviewAttemptPort,
  type ReviewAttemptRows,
  type ReviewAttemptStoreSeams,
  type StoredClaimRow,
  storeReviewAttemptPort,
} from "./reviewAttemptStorePort.js";
import { type ReviewAttemptClaim, type ReviewAttemptError, ReviewAttemptErrors } from "./reviewAttempts.js";

/**
 * Run one statement, turning a throw into the typed store refusal.
 *
 * @param doing what the statement was for, finishing "the store could not …"
 * @param statement the statement to run
 * @returns what it answered, or the refusal
 */
async function attempt<T>({
  doing,
  statement,
}: {
  doing: string;
  statement: () => Promise<T>;
}): Promise<Result<T, ReviewAttemptError>> {
  try {
    return ok(await statement());
  } catch (cause) {
    const reason = cause instanceof Error ? cause.message : "unknown failure";
    return err(ReviewAttemptErrors.storeUnavailable({ doing, reason }));
  }
}

/**
 * The WHERE clause naming one claim exactly: its address, and the claim it still holds. A released generation is
 * reused by the next claimer, so the address alone would let a stale handle reach that claimer's row.
 */
function heldAt({ address, held }: { address: ClaimAddress; held: ReviewAttemptClaim }): ReturnType<typeof and> {
  return and(
    eq(codexReviewAttemptTable.diffSha256, address.key.diffSha256),
    eq(codexReviewAttemptTable.propertyId, address.key.propertyId),
    eq(codexReviewAttemptTable.slot, address.slot),
    eq(codexReviewAttemptTable.generation, address.generation),
    sql`${codexReviewAttemptTable.claim} = ${JSON.stringify({ ...held })}::jsonb`,
  );
}

/**
 * The row operations over one open client.
 *
 * @param client the open store connection
 * @returns the operations, and the close the caller owns
 */
export function reviewAttemptRowsOver({ client }: { client: StoreClient }): ReviewAttemptRows {
  return {
    close: () => client.close(),
    insert: (request) => insertClaim({ client, request }),
    readNewest: (request) => readNewestClaim({ client, request }),
    remove: (request) => removeClaim({ client, request }),
    settle: (request) => settleClaim({ client, request }),
  };
}

/** Insert one claim at its address; `false` when the address was already taken. */
async function insertClaim({
  client,
  request: { address, claim },
}: {
  client: StoreClient;
  request: Parameters<ReviewAttemptRows["insert"]>[0];
}): ReturnType<ReviewAttemptRows["insert"]> {
  return attempt({
    doing: "claim the review attempt",
    statement: async () => {
      const inserted = await client.db
        .insert(codexReviewAttemptTable)
        .values({
          claim: { ...claim },
          diffSha256: address.key.diffSha256,
          generation: address.generation,
          propertyId: address.key.propertyId,
          slot: address.slot,
        })
        .onConflictDoNothing()
        .returning({ generation: codexReviewAttemptTable.generation });
      return inserted.length > 0;
    },
  });
}

/** Read the newest generation of one slot's claim. */
async function readNewestClaim({
  client,
  request: { key, slot },
}: {
  client: StoreClient;
  request: Parameters<ReviewAttemptRows["readNewest"]>[0];
}): ReturnType<ReviewAttemptRows["readNewest"]> {
  return attempt({
    doing: "read the review attempts",
    statement: async (): Promise<StoredClaimRow | undefined> => {
      const rows = await client.db
        .select({ claim: codexReviewAttemptTable.claim, generation: codexReviewAttemptTable.generation })
        .from(codexReviewAttemptTable)
        .where(
          and(
            eq(codexReviewAttemptTable.diffSha256, key.diffSha256),
            eq(codexReviewAttemptTable.propertyId, key.propertyId),
            eq(codexReviewAttemptTable.slot, slot),
          ),
        )
        .orderBy(desc(codexReviewAttemptTable.generation))
        .limit(1);
      return rows[0];
    },
  });
}

/** Delete the held claim at one address; false when the address no longer holds it. */
async function removeClaim({
  client,
  request: { address, held },
}: {
  client: StoreClient;
  request: Parameters<ReviewAttemptRows["remove"]>[0];
}): ReturnType<ReviewAttemptRows["remove"]> {
  return attempt({
    doing: "release the review attempt",
    statement: async () => {
      const removed = await client.db
        .delete(codexReviewAttemptTable)
        .where(heldAt({ address, held }))
        .returning({ generation: codexReviewAttemptTable.generation });
      return removed.length > 0;
    },
  });
}

/** Overwrite the held claim at one address with its settled form; false when the address no longer holds it. */
async function settleClaim({
  client,
  request: { address, claim, held },
}: {
  client: StoreClient;
  request: Parameters<ReviewAttemptRows["settle"]>[0];
}): ReturnType<ReviewAttemptRows["settle"]> {
  return attempt({
    doing: "settle the review attempt",
    statement: async () => {
      const settled = await client.db
        .update(codexReviewAttemptTable)
        .set({ claim: { ...claim } })
        .where(heldAt({ address, held }))
        .returning({ generation: codexReviewAttemptTable.generation });
      return settled.length > 0;
    },
  });
}

/**
 * Open the store a home selects, as the review-attempt register's row operations.
 *
 * @param home the Slopweaver home whose store selection is read
 * @returns the row operations, or `ATTEMPT_STORE_UNAVAILABLE` carrying the store's own refusal
 */
async function connectReviewAttemptRows({
  home,
}: {
  home: string;
}): Promise<Result<ReviewAttemptRows, ReviewAttemptError>> {
  const client = await connectStore({ home });
  if (client.isErr()) {
    return err(ReviewAttemptErrors.storeUnavailable({ doing: "be opened", reason: client.error.message }));
  }
  return ok(reviewAttemptRowsOver({ client: client.value }));
}

/**
 * The production seams: the real store, the OS's process table, and this process as the claimant.
 *
 * @returns the seams `reviewAttemptPort()` runs over
 */
function productionReviewAttemptSeams(): ReviewAttemptStoreSeams {
  return {
    connect: connectReviewAttemptRows,
    identityOf: (pid) => processIdentityOf({ pid }),
    self: currentProcessClaimant,
  };
}

/**
 * The production review-attempt register: the store.
 *
 * @returns the port
 */
export function reviewAttemptPort(): ReviewAttemptPort {
  return storeReviewAttemptPort({ seams: productionReviewAttemptSeams() });
}
