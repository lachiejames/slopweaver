/**
 * What `turn block` SHOWS once the block is recorded: the hourglass on the ask's card, and the in-thread tag to the
 * owner. Both are reported, never thrown — `./block.ts`'s header says why the durable event comes first and these
 * two are courtesies on top of it.
 */
import { doorLedgerPort } from "../../../admit/doorLedgerPort.js";
import { makeSlackWriteTransport } from "../../../corpus/slack/writeApi.js";
import { logger } from "../../../lib/logger.js";
import type { AskIdentity } from "../../../live/ask/identity.js";
import type { BlockedNeed } from "../../../live/ask/lifecycle.js";
import { askerDisplayNames } from "../../../live/turn/askerNames.js";
import { turnBlockedForm } from "../../../live/turn/blockedForm.js";
import { blockedCardDetail } from "../../../live/turn/blockedOnHuman.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import { liveChecklistAdvancer, liveNoticePoster, ownerTag } from "../../../live/turn/poster.js";
import { progressChecklistSteps } from "../../../live/turn/progressCard.js";
import {
  appendProgressLogEvent,
  type ProgressStageEvent,
  type ProgressTimelineEvent,
} from "../../../live/turn/progressLog.js";
import { slackUserIdsIn } from "../../../live/turn/quotedQuestion.js";
import { turnTaskLabel } from "../../../live/turn/taskLabel.js";
import { type IdentityRosterPort, identityRosterPort } from "../../../silver/identityRoster.js";
import type { SupervisorSession } from "../../../supervisor/session.js";
import { chromeFromProfile, turnChromeFrom } from "../slack/wiring.js";
import type { BlockInputs } from "./blockInputs.js";
import { recordCardWrite } from "./cardGates.js";
import { attemptChecklistAdvance, type LiveChecklistUpdatePlan } from "./sweepCard.js";

/**
 * The exact checklist frame a block writes: the whole trail, with the last step wearing the hourglass. Pure.
 *
 * @param askIdentity the exact ask whose checklist this advances
 * @param need which of the two shapes this block is
 * @param question the ask's own question, from its brief
 * @param started the capture-time checklist's own `turnId`/`workingTs`
 * @param timeline every stage, plan and review round so far, INCLUDING the blocked stage this call just appended
 * @returns the exact `advanceWorking` call to make
 */
export function turnBlockPlan({
  askIdentity,
  need,
  question,
  started,
  timeline,
}: {
  askIdentity: { readonly channel: string };
  need: BlockedNeed;
  question: string;
  started: { readonly workingTs: string };
  timeline: readonly ProgressTimelineEvent[];
}): LiveChecklistUpdatePlan {
  return {
    posted: { channel: askIdentity.channel, ts: started.workingTs },
    steps: progressChecklistSteps({
      blocked: { detail: blockedCardDetail({ need }) },
      finished: false,
      nowDetail: undefined,
      question,
      timeline,
    }),
    task: turnTaskLabel({ question }),
  };
}

/** Everything one block needs once every gate has passed. */
export interface ReadyBlock {
  readonly askIdentity: AskIdentity;
  readonly home: string;
  readonly inputs: BlockInputs;
  readonly modelId: string;
  readonly plan: LiveChecklistUpdatePlan;
  readonly question: string;
  readonly stage: ProgressStageEvent;
  /** How many stages stand behind the card this block writes, the blocked one included. */
  readonly stageCount: number;
  readonly supervisor: SupervisorSession;
  readonly started: { readonly turnId: string; readonly workingTs: string };
  /** The turn records and the ask ledgers every write of this block goes through. */
  readonly stores: TurnStores;
  /** The bot token, when one is configured. Absent means the two Slack halves are reported, never attempted. */
  readonly token: string | undefined;
}

/**
 * Put the hourglass on the card, and record the stage only once the edit has actually landed.
 *
 * A stage written ahead of a failed `chat.update` would put a line on the trail the reader never saw — the
 * same ordering `./status.ts` keeps, and for the same reason.
 *
 * @param ready everything the gates resolved
 * @returns whether the card now shows the block
 */
export async function showBlockedCard({ ready }: { ready: ReadyBlock }): Promise<boolean> {
  const token = ready.token;
  if (token === undefined) {
    logger.error({ msg: "turn block: the card was not advanced — no Slack bot token is configured" });
    return false;
  }
  const advancer = liveChecklistAdvancer({
    askIdentity: ready.askIdentity,
    asks: ready.stores.askLedgers.asks,
    doorLedger: doorLedgerPort(),
    home: ready.home,
    provenance: { modelId: ready.modelId, supervisor: ready.supervisor },
    transport: makeSlackWriteTransport({ home: ready.home, token }),
    turnChrome: turnChromeFrom({ chrome: chromeFromProfile({ home: ready.home }) }),
    turnId: ready.started.turnId,
  });
  const outcome = await attemptChecklistAdvance({
    advanceWorking: (plan) => advancer.advanceWorking(plan),
    plan: ready.plan,
  });
  if (outcome.kind === "failed") {
    logger.error({ msg: `turn block: the card could not be advanced — ${outcome.reason}` });
    return false;
  }
  const staged = await appendProgressLogEvent({
    askIdentity: ready.askIdentity,
    event: ready.stage,
    home: ready.home,
    turnRecords: ready.stores.turnRecords,
  });
  const written = staged.isErr()
    ? staged
    : await recordCardWrite({
        askIdentity: ready.askIdentity,
        detail: blockedCardDetail({ need: ready.inputs.need }),
        home: ready.home,
        stageCount: ready.stageCount,
        stores: ready.stores,
      });
  if (written.isErr()) {
    // The card shows the block; only the trail behind it is short. Said, never thrown.
    logger.error({
      msg: `turn block: the card shows the block, but its progress row was not recorded — ${written.error.message}`,
    });
  }
  return true;
}

/**
 * The names the blocked card's quoted question reads its asker ids as, over one read of the store's roster.
 *
 * A store that cannot be read is REPORTED and the card names nobody, so each id renders as itself — the
 * honest answer `questionForPlainField` already gives an id the door cannot place. That is this path's
 * standing contract rather than a fallback: the tag is the courtesy on top of a block that still stands.
 *
 * @param identityRoster the door the store's roster is read through, built by {@link tagOwner} beside its other ports
 * @param ready everything the gates resolved; its question carries the ids
 * @returns the display name per id that resolved
 */
async function blockedCardNames({
  identityRoster,
  ready,
}: {
  identityRoster: IdentityRosterPort;
  ready: ReadyBlock;
}): Promise<Readonly<Record<string, string>>> {
  const slackIds = slackUserIdsIn({ question: ready.question });
  if (slackIds.length === 0) {
    return {};
  }
  const roster = await identityRoster.read({ home: ready.home });
  if (roster.isErr()) {
    logger.error({ msg: `turn block: the card names no asker — ${roster.error.message}` });
    return {};
  }
  return askerDisplayNames({
    askedAtIso: new Date().toISOString(),
    home: ready.home,
    identityRoster: roster.value,
    slackIds,
  });
}

/**
 * Post the in-thread tag, and never throw over it.
 *
 * A failed tag is REPORTED and the block still stands, because the durable event and the card are the two
 * things the ask's honesty depends on and the tag is the courtesy on top. The inverse — abandoning a
 * recorded block because Slack refused one message — would leave the turn recorded as waiting with nothing
 * on the surface saying so, which is the silent stall rule 6 names as the most expensive failure here.
 *
 * @param ready everything the gates resolved
 * @returns the tag message's own `ts`, or `undefined` when nothing was posted
 */
export async function tagOwner({ ready }: { ready: ReadyBlock }): Promise<string | undefined> {
  const token = ready.token;
  if (token === undefined) {
    logger.error({ msg: "turn block: the in-thread tag was not posted — no Slack bot token is configured" });
    return undefined;
  }
  const { key, mentions } = ownerTag({ home: ready.home });
  const poster = liveNoticePoster({
    askIdentity: ready.askIdentity,
    chrome: chromeFromProfile({ home: ready.home }),
    doorLedger: doorLedgerPort(),
    home: ready.home,
    mentions,
    transport: makeSlackWriteTransport({ home: ready.home, token }),
    turnId: ready.started.turnId,
  });
  const card = turnBlockedForm({
    modelId: ready.modelId,
    // Straight to the door rather than through a poster seam: this verb already holds the state home, and
    // the card's `tldr` quotes the question, which the gate refuses raw — `live/turn/quotedQuestion.ts`.
    names: await blockedCardNames({ identityRoster: identityRosterPort(), ready }),
    need: ready.inputs.need,
    question: ready.question,
    what: ready.inputs.what,
    ...(key === undefined ? {} : { ownerMention: key }),
  });
  try {
    const posted = await poster.postNotice({ card });
    return posted.ts;
  } catch (error) {
    logger.error({
      msg: `turn block: the in-thread tag was not posted — ${error instanceof Error ? error.message : String(error)}`,
    });
    return undefined;
  }
}
