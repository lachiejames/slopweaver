/**
 * One review's DROP (`./turnDrop.ts`): the per-ask directory a reviewer is told to read its packet from and write
 * its verdict to, and the claim-then-store step that turns a verdict file waiting there into the store row
 * `./reviewStore.ts` judges. The reviewer writes with its own Write tool, so no port can capture the write — see
 * that module's header for why the verdict still starts as a file.
 */
import { randomUUID } from "node:crypto";
import { linkSync, renameSync, unlinkSync } from "node:fs";
import { join } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { nonBlockingFileBytes } from "#lib/presentFile.js";
import { err, ok, type Result } from "#lib/result.js";

import type { AskIdentity } from "../ask/identity.js";
import { CURRENT_VERDICT_FILE } from "./checkpoint.js";
import type { ReviewStores } from "./reviewStore.js";
import { turnDropDir } from "./turnDrop.js";
import { type TurnRecordError, TurnRecordErrors } from "./turnRecordErrors.js";
import { askKeyOf } from "./turnRecordStore.js";

/** The two working files one review's drop holds, and the directory they sit in. */
export interface ReviewPaths {
  readonly dir: string;
  readonly packet: string;
  readonly verdict: string;
}

/** The packet's basename in the drop. */
export const PACKET_FILE = "packet.md";

/**
 * The drop paths one ask's review uses — what a reviewer is told to read and write.
 *
 * @param askIdentity the exact ask
 * @param home the resolved state home
 * @returns every path, absolute, or why the runtime directory is unavailable
 */
export function reviewPaths({
  askIdentity,
  home,
}: {
  askIdentity: AskIdentity;
  home: string;
}): Result<ReviewPaths, TurnRecordError> {
  return turnDropDir({ home, identity: askIdentity }).map((dir) => ({
    dir,
    packet: join(dir, PACKET_FILE),
    verdict: join(dir, CURRENT_VERDICT_FILE),
  }));
}

/** The `code` a Node filesystem error carries, or `undefined` when the throw was not one. */
function errnoOf({ cause }: { cause: unknown }): string | undefined {
  if (cause instanceof Error && "code" in cause && typeof cause.code === "string") {
    return cause.code;
  }
  return undefined;
}

/**
 * Take the file at the drop's verdict path OFF that path in one atomic rename, so what is ingested is exactly the file
 * that was moved. A rename moves a NAME, so a writer still holding the file open writes into the claimed inode; the
 * claim is read after the rename, and a write that lands later still reaches the drop path for the next ingest.
 *
 * @param paths the drop's directory and verdict path
 * @returns the claim path now holding the file, or `undefined` when nothing was waiting
 */
export function claimVerdictFile({ paths }: { paths: Pick<ReviewPaths, "dir" | "verdict"> }): string | undefined {
  const claimed = join(paths.dir, `verdict-claim-${String(process.pid)}-${randomUUID()}.json`);
  try {
    renameSync(paths.verdict, claimed);
  } catch (cause) {
    if (errnoOf({ cause }) === "ENOENT") {
      return undefined;
    }
    throw cause;
  }
  return claimed;
}

/**
 * Put a claimed file back at the drop's verdict path — never over a file that landed there since the claim.
 *
 * @param claimed the claim path {@link claimVerdictFile} returned
 * @param paths the drop's verdict path
 * @returns `restored`, or `path-taken` when another file holds the path (both are then left where they are)
 */
export function restoreClaimedVerdict({
  claimed,
  paths,
}: {
  claimed: string;
  paths: Pick<ReviewPaths, "verdict">;
}): "restored" | "path-taken" {
  try {
    linkSync(claimed, paths.verdict);
  } catch (cause) {
    if (errnoOf({ cause }) === "EEXIST") {
      return "path-taken";
    }
    throw cause;
  }
  unlinkSync(claimed);
  return "restored";
}

/**
 * Ingest whatever verdict a reviewer left in the ask's drop: claim it, store its bytes as the `verdict.json` row, then
 * remove the claim. A store that refuses puts the claim back for the next reader.
 *
 * @param home the state home
 * @param turnRecords the review port
 * @returns whether a verdict was ingested, or the refusal
 */
export async function ingestWaitingVerdict({
  askIdentity,
  home,
  turnRecords,
}: {
  askIdentity: AskIdentity;
  home: string;
  turnRecords: ReviewStores;
}): Promise<Result<boolean, TurnRecordError>> {
  const paths = reviewPaths({ askIdentity, home });
  if (paths.isErr()) {
    return err(paths.error);
  }
  let claimed: string | undefined;
  let text: string;
  try {
    claimed = claimVerdictFile({ paths: paths.value });
    if (claimed === undefined) {
      return ok(false);
    }
    text = nonBlockingFileBytes({ path: claimed }).toString("utf8");
  } catch (error) {
    return err(
      TurnRecordErrors.dropUnavailable({ reason: `the waiting verdict would not read: ${errorMessage({ error })}` }),
    );
  }
  const stored = await turnRecords.reviews.putVerdict({
    askKey: askKeyOf({ identity: askIdentity }),
    fileName: CURRENT_VERDICT_FILE,
    home,
    text,
  });
  if (stored.isErr()) {
    const moved =
      stored.error.code === "TURN_RECORD_REVISION_CONFLICT" || stored.error.code === "TURN_RECORD_ALREADY_EXISTS";
    if (moved) {
      // Another writer stored the row after this claim, so a drop claimed later than this one landed first: putting
      // this one back would have the next reader re-issue it OVER that newer verdict. Never retried; its bytes stay.
      return err({
        ...stored.error,
        message: `${stored.error.message} — a verdict was stored after this one was claimed, so it is not put back; its bytes stay at ${claimed}`,
      });
    }
    restoreClaimedVerdict({ claimed, paths: paths.value });
    return err(stored.error);
  }
  try {
    unlinkSync(claimed);
  } catch {
    // The bytes are stored; a claim name that would not go is clutter no reader opens (only `verdict.json` is ingested).
  }
  return ok(true);
}
