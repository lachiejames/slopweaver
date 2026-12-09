/**
 * `listen recover`'s scan BREADTH: which conversations a manual pass reads, and how a failed
 * `--discover-channels` walk is reported — the half of the verb decided before any message is read.
 */
import type { SlackApi } from "../../../corpus/slack/fetch.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { discoverRecoveryChannels } from "../../../live/listen/recoverDiscovery.js";
import type { RecoveryScanTarget } from "../../../live/listen/recoverScan.js";
import { discoveryFailureOutput, manualRecoverExitCode, renderCoverage } from "./manualRecoverReport.js";
import type { RecoverOptions } from "./recover.js";

/**
 * The conversations this pass will READ — the typed `--channels` ids, WIDENED by the bot's own membership
 * when `--discover-channels` was given.
 *
 * **Widened, never replaced**, and the difference is a coverage lie rather than a preference. Slack filters
 * `conversations.list` by the token's own scopes, so a token holding `channels:read` but not `groups:read`
 * discovers every public channel and no private one — and a discovery that REPLACED the typed list would
 * then drop a private channel the operator had explicitly named, read the rest, and report
 * `completeness: "complete"` over a conversation nobody opened. Carrying both means an explicitly requested
 * channel is always attempted: it is read, or it lands in `excludedChannels` and the pass goes partial.
 * The union only restores an id somebody TYPED, so it is half the answer: a private channel nobody typed
 * would still be missing, and `discoverRecoveryChannels`' scope preflight is what refuses that walk
 * outright rather than letting it certify a breadth it could not see.
 * A conversation on both lists is scanned once, as the DISCOVERED target, whose Slack metadata resolves its
 * surface properly where a bare id can only be assumed to be a channel (`recoverScan.ts#distinctTargets`
 * keeps the first of a repeated id, which is why discovery is ordered first here).
 *
 * @param api the Slack read seam, holding the BOT token
 * @param options the resolved verb options
 * @returns the scan targets, or the discovery walk's own failure message
 */
export async function scanTargets({
  api,
  options,
}: {
  api: Pick<SlackApi, "grantedScopes" | "listChannels">;
  options: RecoverOptions;
}): Promise<Result<readonly RecoveryScanTarget[], string>> {
  const explicit = options.channels.map((id): RecoveryScanTarget => ({ id, kind: "explicit" }));
  if (!options.discoverChannels) {
    return ok(explicit);
  }
  const discovered = await discoverRecoveryChannels({ api });
  if (discovered.isErr()) {
    return err(discovered.error.message);
  }
  const widened = discovered.value.map((channel): RecoveryScanTarget => ({ channel, kind: "discovered" }));
  return ok([...widened, ...explicit]);
}

/**
 * Print a failed `--discover-channels` walk as the partial pass it is, and refuse.
 *
 * It goes through the SAME renderers a partial scan does rather than a bespoke error line, because the
 * operator's question is identical either way — how much of the workspace did this pass actually read —
 * and a discovery failure read nothing at all.
 *
 * @param json whether the caller asked for the machine-readable document
 * @param reason the walk failure's own message
 * @returns the process exit code
 */
export function reportDiscoveryFailure({ json, reason }: { json: boolean; reason: string }): number {
  const output = discoveryFailureOutput({ reason });
  logger.error({ msg: `could not discover the bot's own channel membership: ${reason}` });
  if (json) {
    logger.out({ line: JSON.stringify(output, null, 2) });
  } else {
    for (const line of renderCoverage({ output })) {
      logger.out({ line });
    }
  }
  return manualRecoverExitCode({ output });
}
