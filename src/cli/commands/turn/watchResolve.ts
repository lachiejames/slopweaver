/**
 * Everything `turn watch` resolves ONCE before its loop: the brief, the cadence, the card, the bot token, the visible
 * session, the dispatch record — and the card writer they come to. `./watch.ts` is the loop itself.
 */
import { unsetFieldAsNull } from "#lib/absent.js";
import { doorLedgerPort } from "../../../admit/doorLedgerPort.js";
import { slackBotToken } from "../../../config.js";
import { makeSlackWriteTransport } from "../../../corpus/slack/writeApi.js";
import { logger } from "../../../lib/logger.js";
import { askIdentityOf } from "../../../live/ask/identity.js";
import type { TurnRoutingBrief } from "../../../live/turn/brief.js";
import { readBrief } from "../../../live/turn/briefStore.js";
import type { FreshDispatchRecord } from "../../../live/turn/dispatch.js";
import { currentGenerationDispatchRecord } from "../../../live/turn/dispatchStore.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import { liveChecklistAdvancer } from "../../../live/turn/poster.js";
import {
  detectSupervisorSession,
  type SupervisorSession,
  supervisorSessionProblem,
} from "../../../supervisor/session.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_USAGE } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { chromeFromProfile, turnChromeFrom } from "../slack/wiring.js";
import { answerProvenanceLabel, str, TURN_WATCH_USAGE } from "./core.js";
import { watchCadence } from "./watchArgs.js";
import { turnWatchStaleAfterMs } from "./watchLock.js";

/** Everything one watch needs, resolved once: who to edit, how often, and for how long. */
export interface ResolvedWatch {
  readonly advancer: Pick<ReturnType<typeof liveChecklistAdvancer>, "advanceWorking">;
  readonly askIdentity: ReturnType<typeof askIdentityOf>;
  readonly deadlineMs: number;
  readonly home: string;
  readonly intervalMs: number;
  readonly question: string;
  readonly sessionId: string;
  /** How old a claim on this card may be before it is not a live ticker's (`turnWatchStaleAfterMs`). */
  readonly staleAfterMs: number;
  /** The turn stores, built once by the verb's composition root and read every tick. */
  readonly stores: TurnStores;
  readonly workerCwd: string;
  readonly workingTs: string;
}

/**
 * Where the watched worker runs: the directory its dispatch record says it booted in, or this process's own
 * when there is no current record, or one written before records carried a cwd.
 *
 * @param record the ask's current-generation dispatch record, `undefined` when there is none
 * @returns the worker's directory
 */
export function workerCwdOf({ record }: { record: FreshDispatchRecord | undefined }): string {
  const booted = unsetFieldAsNull({ key: "cwd", record: record?.session });
  if (booted === null) {
    return process.cwd();
  }
  return booted;
}

/**
 * The flags, file and credentials a watch cannot start without, each refused in the order `./status.ts`'s
 * `readyPush` uses — the brief, the cadence, the card, the bot token, the visible session.
 *
 * @param home the resolved state home the bot token is read under
 * @param values the parsed flag values
 * @returns the brief, its cadence, its card, the token and the session, or the code a refusal already printed
 */
function watchPrerequisites({ home, values }: { home: string; values: Readonly<Record<string, string | boolean>> }):
  | {
      readonly brief: TurnRoutingBrief;
      readonly cadence: Exclude<ReturnType<typeof watchCadence>, { readonly code: number }>;
      readonly session: SupervisorSession;
      readonly started: { readonly turnId: string; readonly workingTs: string };
      readonly token: string;
    }
  | { readonly code: number } {
  const briefPath = str({ key: "brief", values });
  if (briefPath === undefined) {
    logger.error({ msg: "--brief is required" });
    logger.error({ msg: TURN_WATCH_USAGE });
    return { code: EXIT_USAGE };
  }
  const brief = readBrief({ path: briefPath });
  if (brief.isErr()) {
    logger.error({ msg: brief.error.message });
    return { code: EXIT_ERROR };
  }
  const cadence = watchCadence({ values });
  if ("code" in cadence) {
    return cadence;
  }
  const started = brief.value.started;
  if (started === undefined) {
    logger.error({
      msg: "turn watch: this brief carries no capture-time checklist, so there is no card to keep current",
    });
    return { code: EXIT_EXPECTED_EMPTY };
  }
  const token = slackBotToken({ home });
  if (token === undefined) {
    logger.error({ msg: "no Slack bot token — run `slopweaver connect slack` first" });
    return { code: EXIT_ERROR };
  }
  const detected = detectSupervisorSession({ env: process.env });
  if (detected.kind !== "active") {
    logger.error({ msg: supervisorSessionProblem({ detection: detected }) });
    return { code: EXIT_USAGE };
  }
  return { brief: brief.value, cadence, session: detected.session, started, token };
}

/**
 * Resolve every flag, file and credential this watch needs — or the exact exit code a refusal already
 * reported. Split from the loop so the loop is only the loop: the gate order here is the same one
 * `./status.ts`'s `readyPush` uses, and one function doing both was over this repo's own line cap.
 *
 * @param stores the turn stores, built once by the verb's composition root
 * @param values the parsed flag values
 * @returns the resolved watch, or the code a refusal already printed
 */
export async function resolveWatch({
  stores,
  values,
}: {
  stores: TurnStores;
  values: Readonly<Record<string, string | boolean>>;
}): Promise<ResolvedWatch | { readonly code: number }> {
  const home = resolveHome({ named: str({ key: "home", values }) });
  const prerequisites = watchPrerequisites({ home, values });
  if ("code" in prerequisites) {
    return prerequisites;
  }
  const { brief, cadence, session, started, token } = prerequisites;
  const askIdentity = askIdentityOf({ source: brief });
  const current = await currentGenerationDispatchRecord({ askIdentity, home, stores });
  if (current.isErr()) {
    logger.error({ msg: `turn watch: ${current.error.message}` });
    return { code: EXIT_ERROR };
  }
  const record = current.value;
  return {
    advancer: watchAdvancer({ askIdentity, home, record, session, stores, token, turnId: started.turnId }),
    askIdentity,
    deadlineMs: Date.now() + cadence.boundSeconds * 1000,
    home,
    intervalMs: cadence.intervalSeconds * 1000,
    question: brief.question,
    sessionId: session.id,
    staleAfterMs: turnWatchStaleAfterMs({ intervalSeconds: cadence.intervalSeconds }),
    stores,
    workerCwd: workerCwdOf({ record }),
    workingTs: started.workingTs,
  };
}

/**
 * The card writer this watch edits through, provenance and all.
 *
 * The label comes from `answerProvenanceLabel` with the dispatch record's own worker, so the card names the
 * session that is DOING the work rather than whichever host variable happens to be set in this process — the
 * mislabel the owner read off a live card.
 *
 * @param askIdentity the ask whose card this edits
 * @param home the resolved state home
 * @param record this generation's dispatch record, when the ask has one
 * @param session the visible session this process is running under
 * @param stores the turn stores the advancer's lifecycle reads go through
 * @param token the Slack bot token
 * @param turnId the id correlating every edit with this turn
 * @returns the advancer
 */
function watchAdvancer({
  askIdentity,
  home,
  record,
  session,
  stores,
  token,
  turnId,
}: {
  askIdentity: ReturnType<typeof askIdentityOf>;
  home: string;
  record: FreshDispatchRecord | undefined;
  session: SupervisorSession;
  stores: TurnStores;
  token: string;
  turnId: string;
}): Pick<ReturnType<typeof liveChecklistAdvancer>, "advanceWorking"> {
  return liveChecklistAdvancer({
    askIdentity,
    asks: stores.askLedgers.asks,
    doorLedger: doorLedgerPort(),
    home,
    provenance: {
      modelId: answerProvenanceLabel({
        modelOverride: undefined,
        supervisor: session,
        worker: record === undefined ? undefined : { host: record.session.host, session: record.session },
      }),
      supervisor: session,
    },
    transport: makeSlackWriteTransport({ home, token }),
    turnChrome: turnChromeFrom({ chrome: chromeFromProfile({ home }) }),
    turnId,
  });
}
