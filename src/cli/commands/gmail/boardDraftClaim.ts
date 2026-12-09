/**
 * The claim one `gmail draft --board` press holds on a `(slug, digest)` while it talks to Gmail.
 *
 * The rows and why a receipt alone is not enough are in `./boardDraftStore.ts`; this file is the press's side of it:
 * take the claim, check the receipt once it is held, and release it by the id only this press wrote.
 *
 * ## A claim whose holder died is REFUSED, never taken over
 *
 * A press that crashed mid-call leaves its claim behind, and it may or may not have created the draft first — nothing
 * here can tell. So a claim naming a pid no longer in the process table is refused as ABANDONED, saying to look in
 * Gmail's drafts and then clear it with `--clear-abandoned-claim`. A claim whose holder is alive is refused as in flight.
 */
import { randomUUID } from "node:crypto";

import { err, ok, type Result } from "#lib/result.js";

import { type GmailBoardDraftError, GmailBoardDraftErrors } from "./boardDraft.js";
import type { BoardDraftClaimRecord, BoardDraftPort } from "./boardDraftStore.js";

/** The claim one press holds: which mail it is on, and the id only this press wrote into it. */
export interface BoardDraftClaim {
  readonly home: string;
  readonly slug: string;
  readonly digest: string;
  readonly claimId: string;
}

/**
 * Why a claim that is held did not make this press the holder: a live press has it, or a dead one left it.
 *
 * @param alive whether a pid is still in the process table
 * @param holder the claim as stored
 * @param slug the board row
 * @param digest the mail's digest
 * @returns the refusal naming which of the two it is
 */
function heldFailure({
  alive,
  holder,
  slug,
  digest,
}: {
  alive: (args: { pid: number }) => boolean;
  holder: BoardDraftClaimRecord;
  slug: string;
  digest: string;
}): GmailBoardDraftError {
  if (holder.pid === null || !alive({ pid: holder.pid })) {
    return GmailBoardDraftErrors.claimAbandoned({ digest, pid: holder.pid, slug });
  }
  return GmailBoardDraftErrors.inFlight({ digest, pid: holder.pid, slug });
}

/**
 * Claim one row's mail for this press, or say who already holds it.
 *
 * @param boardDrafts the store's board-draft receipts and claims
 * @param home the Slopweaver home
 * @param slug the board row
 * @param digest the mail's digest
 * @param pid this press's process id, written into the claim
 * @param alive whether a pid is still in the process table; injected so a test can name a dead holder
 * @returns the handle a release names once this press holds the claim, or why it does not
 */
export async function claimBoardDraft({
  boardDrafts,
  home,
  slug,
  digest,
  pid,
  alive,
}: {
  boardDrafts: BoardDraftPort;
  home: string;
  slug: string;
  digest: string;
  pid: number;
  alive: (args: { pid: number }) => boolean;
}): Promise<Result<BoardDraftClaim, GmailBoardDraftError>> {
  const claim: BoardDraftClaim = { claimId: randomUUID(), digest, home, slug };
  const taken = await boardDrafts.claim({ claimId: claim.claimId, digest, home, pid, slug });
  if (taken.isErr()) {
    return err(taken.error);
  }
  if (taken.value.kind === "held") {
    return err(heldFailure({ alive, digest, holder: taken.value.holder, slug }));
  }
  const earlier = await boardDrafts.receipt({ digest, home, slug });
  if (earlier.isErr()) {
    await releaseBoardDraft({ boardDrafts, claim });
    return err(earlier.error);
  }
  if (earlier.value !== undefined) {
    await releaseBoardDraft({ boardDrafts, claim });
    return err(GmailBoardDraftErrors.alreadyDrafted({ digest, draftId: earlier.value.draftId, slug }));
  }
  return ok(claim);
}

/**
 * Release a claim this press holds, and only that one. A claim already gone, or one another press now holds, is left
 * as it is: releasing is idempotent and never removes a claim this press did not write.
 *
 * @param boardDrafts the store's board-draft receipts and claims
 * @param claim the handle {@link claimBoardDraft} returned
 * @returns nothing, or why the store would not release it
 */
export async function releaseBoardDraft({
  boardDrafts,
  claim,
}: {
  boardDrafts: BoardDraftPort;
  claim: BoardDraftClaim;
}): Promise<Result<void, GmailBoardDraftError>> {
  return boardDrafts.release(claim);
}
