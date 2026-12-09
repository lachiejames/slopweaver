/**
 * The reads `session attribute` makes on this machine: the transcript corpus, the session ledger, the Codex pass
 * ledger, the plan register through its READ-ONLY port, each Codex store's rollout file names, and the
 * description-review snapshots and receipts that name who prepared each review. None writes.
 */
import { existsSync } from "node:fs";
import { join } from "node:path";

import { logger } from "#lib/logger.js";
import { err, ok } from "#lib/result.js";

import { codexPassPort } from "../../../codex/passPort.js";
import { scanThreadPlans } from "../../../codex/threadPlanLookup.js";
import { readEveryReceipt } from "../../../outbound/github/descriptionReviewReceiptListing.js";
import { preparationsDirectory, readPreparationRecord } from "../../../outbound/github/descriptionReviewStore.js";
import { readOnlyPlanRegisterPort } from "../../../plans/port.js";
import type { SnapshotPreparer } from "../../../sessions/attributionPlace.js";
import { readSessionLogTextChecked } from "../../../sessions/sessionStore.js";
import { scanSpend } from "../../../sessions/spendStore.js";
import type { SupervisorSession } from "../../../supervisor/session.js";
import type { SessionAttributeDeps } from "./attributeReads.js";

/** Who prepared a description-review snapshot, as attribution can join it, or why it cannot. */
function preparerOf({ preparedBy }: { preparedBy: SupervisorSession | null }): SnapshotPreparer {
  if (preparedBy === null) {
    return { unplaced: "its review snapshot names no session that prepared it" };
  }
  if (preparedBy.host !== "claude-code") {
    return { unplaced: "its review snapshot was prepared by a session that is not Claude Code" };
  }
  return { session: preparedBy.id };
}

/**
 * The reads `session attribute` performs on this machine.
 *
 * @returns the production dependencies
 */
export function productionSessionAttributeDeps(): SessionAttributeDeps {
  return {
    log: logger,
    lookupThreads: scanThreadPlans,
    nowIso: () => new Date().toISOString(),
    readLedger: ({ home }) => readSessionLogTextChecked({ home }),
    readPasses: ({ home }) => codexPassPort().scan({ home }),
    readPlans: async ({ home }) => {
      const read = await readOnlyPlanRegisterPort().read({ home });
      return read.map((snapshot) => snapshot.plans);
    },
    readPreparer: ({ home, preparationId }) => {
      // A reaped snapshot is expected state, not a failed read: its record is simply gone.
      if (!existsSync(join(preparationsDirectory({ home }), preparationId))) {
        return ok(undefined);
      }
      const read = readPreparationRecord({ home, preparationId });
      if (read.isErr()) {
        return err([read.error.message]);
      }
      if (read.value === undefined) {
        return ok({ unplaced: "its review snapshot names no session that prepared it" });
      }
      return ok(preparerOf({ preparedBy: read.value.preparedBy }));
    },
    readReceiptPreparers: ({ home }) => {
      const listed = readEveryReceipt({ home });
      if (listed.isErr()) {
        return err([listed.error.message]);
      }
      return ok(
        new Map(
          listed.value.receipts.map((receipt) => [
            receipt.preparationId,
            preparerOf({ preparedBy: receipt.preparedBy }),
          ]),
        ),
      );
    },
    readTranscripts: ({ projectsDir, sinceMs }) => {
      const scanned = scanSpend({ botHandles: [], projectsDir, sinceMs });
      if (scanned.isErr()) {
        return err([scanned.error.message]);
      }
      return ok(scanned.value);
    },
  };
}
