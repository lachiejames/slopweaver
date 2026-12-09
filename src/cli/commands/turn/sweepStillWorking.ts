/**
 * What the sweep says about an ask a live worker is still holding.
 *
 * Split out of `./dispatchSweep.ts`, which decides WHICH finding an ask earned; this is the reporting that
 * follows a still-working one — the worker line, the stale-card line, the budget warn and the live checklist
 * push. It takes the two effects it uses structurally rather than the sweep's whole deps type, so it never
 * imports back up into the module that calls it.
 */
import { err, ok, type Result } from "#lib/result.js";

import { logger } from "../../../lib/logger.js";
import type { AskLifecycle } from "../../../live/ask/lifecycle.js";
import type { ProcessSnapshot } from "../../../live/standing/inspect.js";
import type { FreshDispatchRecord } from "../../../live/turn/dispatch.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import { readReviewRecord, readVerdictFile } from "../../../live/turn/reviewStore.js";
import type { FreshVisibleSessionRef } from "../../../live/turn/tier.js";
import type { TurnStoreError } from "../../../live/turn/turnRecordErrors.js";
import { sweepBudgetLines } from "./dispatchBudget.js";
import type { LiveScreenRead } from "./liveScreenRead.js";
import { pushLiveChecklistDetail } from "./sweepCard.js";
import { staleCardLine } from "./sweepCardStale.js";
import { workingSweepLine } from "./sweepLines.js";

/**
 * {@link workingSweepLine} for one ask, reading its review record and verdict from the store to fill both arms.
 *
 * @param entry the ask being swept
 * @param home the resolved state home
 * @param stores the turn stores
 * @param worker the worker's recorded session
 * @returns the line, or the store's refusal
 */
async function stillWorkingLine({
  entry,
  home,
  stores,
  worker,
}: {
  entry: AskLifecycle;
  home: string;
  stores: TurnStores;
  worker: FreshVisibleSessionRef;
}): Promise<Result<string, TurnStoreError>> {
  const review = await readReviewRecord({ askIdentity: entry, home, turnRecords: stores.turnRecords });
  if (review.isErr()) {
    return err(review.error);
  }
  const record = review.value;
  const reviewerDone =
    record !== undefined &&
    (await readVerdictFile({ home, record, turnRecords: stores.turnRecords })).kind === "present";
  return ok(workingSweepLine({ entry, reviewer: record?.reviewer, reviewerDone, worker }));
}

/**
 * Everything the sweep says and does about an ask a live worker is still holding: name both its sessions,
 * say so if its card has stopped moving, and push the card whatever its workspace's own screen currently
 * shows. The DECISION has ended by here and the reporting begins.
 *
 * @param deps the effects to write the sweep's lines and read the process table through
 * @param entry the ask being swept
 * @param home the resolved state home
 * @param nowIso the current instant
 * @param onChecklistUpdateFailed counts a courtesy card update Slack (or the store) declined
 * @param read this generation's live screen read
 * @param stores the turn stores
 * @returns nothing, or the store's refusal of a record the report needed
 */
export async function reportStillWorking({
  deps,
  entry,
  home,
  nowIso,
  onChecklistUpdateFailed,
  read,
  stores,
}: {
  deps: {
    readonly processSnapshot: () => ProcessSnapshot;
    readonly writeLine: (input: { line: string }) => void;
  };
  entry: AskLifecycle;
  home: string;
  nowIso: string;
  onChecklistUpdateFailed: () => void;
  read: LiveScreenRead & { readonly record: FreshDispatchRecord };
  stores: TurnStores;
}): Promise<Result<void, TurnStoreError>> {
  const working = await stillWorkingLine({ entry, home, stores, worker: read.record.session });
  if (working.isErr()) {
    return err(working.error);
  }
  deps.writeLine({ line: working.value });
  const stale = await staleCardLine({
    briefPath: read.record.briefPath,
    entry,
    home,
    nowIso,
    snapshot: deps.processSnapshot(),
    stores,
  });
  if (stale.isErr()) {
    return err(stale.error);
  }
  if (stale.value !== undefined) {
    deps.writeLine({ line: stale.value });
  }
  // The budget warn rides the pass the loop already runs — see `./dispatchBudget.ts`.
  for (const line of await sweepBudgetLines({ askIdentity: entry, home, nowIso, stores })) {
    deps.writeLine({ line });
  }
  const outcome = await pushLiveChecklistDetail({ entry, home, nowIso, read, stores });
  if (outcome?.kind === "failed") {
    logger.error({
      msg: `turn dispatch --sweep: could not push a live checklist update for ${entry.channel}/${entry.messageTs} — ${outcome.reason}`,
    });
    onChecklistUpdateFailed();
  }
  return ok(undefined);
}
