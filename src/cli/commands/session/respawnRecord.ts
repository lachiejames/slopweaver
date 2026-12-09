/**
 * Phase one of the loop's respawn, once every gate passed: boot the successor and REPLACE the pending record with
 * this boot's. Split out of `./respawn.ts` along the seam its header draws — that file measures the gates and takes
 * the verdict, this one acts on an approved one — and it publishes nothing, because `respawned` is phase two's
 * (`./respawnConfirm.ts`).
 */
import { randomUUID } from "node:crypto";

import { logger } from "../../../lib/logger.js";
import { clearPendingLoopRespawn, writePendingLoopRespawn } from "../../../live/standing/respawnStore.js";
import { parseSessionLog } from "../../../sessions/session.js";
import { readSessionLogText } from "../../../sessions/sessionStore.js";
import { EXIT_ERROR, EXIT_OK } from "../../exitCodes.js";
import { spawnExitWhy } from "../cmux/run.js";
import { respawnLoop } from "./respawnBoot.js";
import { predecessorArmWords, spawnedSuccessorTree } from "./respawnWords.js";

/**
 * Remove whatever record an earlier boot left, so it can never answer `--confirm` for this one.
 *
 * @param home the resolved state home
 * @param consequence what failing to remove it means at this call site, printed after the reason
 * @returns `true` once no earlier record stands, `false` (having printed why) when one may still
 */
function clearedEarlierRecord({ home, consequence }: { readonly home: string; readonly consequence: string }): boolean {
  const cleared = clearPendingLoopRespawn({ home });
  if (cleared.isErr()) {
    logger.error({
      msg: `session respawn: ${cleared.error.join("; ")} — an EARLIER respawn's record may still stand, ${consequence}`,
    });
  }
  return cleared.isOk();
}

/**
 * Carry out an approved respawn and record it.
 *
 * @param predecessorArmId the loop's live arm when the gates were measured — what `--confirm` must see replaced
 * @param home the resolved state home
 * @param namedHome the `--home` this verb was given, which the boot is handed too
 * @param nowMs the current instant, epoch milliseconds
 * @param successor the successor doc slug
 * @returns the exit code
 */
export async function bootAndRecordLoopRespawn({
  predecessorArmId,
  home,
  namedHome,
  nowMs,
  successor,
}: {
  readonly predecessorArmId: string | undefined;
  readonly home: string;
  readonly namedHome: string | undefined;
  readonly nowMs: number;
  readonly successor: string | undefined;
}): Promise<number> {
  // Cleared BEFORE the boot: a boot that fails or throws after launching a session must not leave an
  // earlier boot's record answering `--confirm` for it.
  if (!clearedEarlierRecord({ consequence: "so nothing was booted", home })) {
    return EXIT_ERROR;
  }
  // Reachable only once `runSessionRespawn` has refused a missing `--successor`, so this is a fact the type
  // system cannot see rather than a value to invent a default for.
  const booted = await respawnLoop({ namedHome, successor: successor! });
  if (booted !== EXIT_OK) {
    logger.error({ msg: `session respawn: ${spawnExitWhy({ exitCode: booted })}` });
    return booted;
  }
  const successorTree = spawnedSuccessorTree({
    events: parseSessionLog({ text: readSessionLogText({ home }) }).events,
    sinceMs: nowMs,
    successor: successor!,
  });
  return recordLoopBoot({ home, nowMs, predecessorArmId, successor: successor!, successorTree });
}

/**
 * Phase one's ending for the loop: REPLACE the pending record with this boot's, and say, in one line, that
 * NOTHING has been confirmed yet and who confirms it.
 *
 * No `respawned` event here, deliberately — see `./respawn.ts`'s header. The successor's tree is the one the boot's
 * own `spawned` row names (`respawnWords.ts`'s `spawnedSuccessorTree`), so the record names the directory the boot
 * actually landed in. The earlier record is removed FIRST, whatever happens next: otherwise
 * a boot that could not resolve its tree would leave the previous successor's CONFIRMED record standing, and
 * `--confirm` exiting 0 on it. With it gone, a boot that records nothing leaves `--confirm` nothing to confirm,
 * which is what this function then says.
 *
 * @param home the resolved state home
 * @param nowMs the current instant, epoch milliseconds
 * @param predecessorArmId the arm that was live when the gates were measured, or `undefined` when none was
 * @param successor the successor doc's slug
 * @param successorTree the tree this boot's `spawned` row names, or `undefined` when it recorded none
 * @returns the exit code
 */
export function recordLoopBoot({
  home,
  nowMs,
  predecessorArmId,
  successor,
  successorTree,
}: {
  readonly home: string;
  readonly nowMs: number;
  readonly predecessorArmId: string | undefined;
  readonly successor: string;
  readonly successorTree: string | undefined;
}): number {
  if (!clearedEarlierRecord({ consequence: "so `--confirm` cannot be trusted for this boot", home })) {
    return EXIT_ERROR;
  }
  if (successorTree === undefined) {
    logger.error({
      msg:
        `session respawn: the successor booted but this boot recorded no \`spawned\` row for ${successor}, so ` +
        "there is no tree to confirm its arm against — the earlier record was removed, nothing new was " +
        "recorded, and `--confirm` will refuse with nothing pending",
    });
    return EXIT_ERROR;
  }
  const written = writePendingLoopRespawn({
    home,
    pending: {
      bootedAtIso: new Date(nowMs).toISOString(),
      bootId: randomUUID(),
      ...(predecessorArmId === undefined ? {} : { predecessorArmId }),
      successor,
      successorTree,
    },
  });
  if (written.isErr()) {
    logger.error({ msg: `session respawn: ${written.error.join("; ")}` });
    return EXIT_ERROR;
  }
  logger.out({
    line:
      "session respawn: the successor is booting — NOT YET RESPAWNED. NOW run `slopweaver listen disarm`, stop " +
      "your own listener child, and end this session — this verb never stops a process it does not own. " +
      `The successor arms itself and then runs \`slopweaver session respawn loop --confirm\`, which publishes ` +
      `\`respawned\` only once an arm that is not ${predecessorArmWords({ predecessorArmId })} is live from ` +
      `${successorTree}. Until then nothing reads as respawned, by design.`,
  });
  return EXIT_OK;
}
