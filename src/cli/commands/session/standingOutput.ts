/**
 * What `session standing` does with a snapshot once it is built: the lines a human reads, and the freshness
 * transitions it publishes onto the supervisor stream. The snapshot itself is `./standing.ts`'s.
 */
import { publishSupervisorEvent, readSupervisorEventsTail, type SupervisorEventPort } from "../../../events/store.js";
import { logger } from "../../../lib/logger.js";
import { standingSessionLines } from "../../../live/standing/freshness.js";
import { newestStandingKind, standingStreamEvent } from "../../../live/standing/streamEvents.js";
import type { SessionStandingSnapshot } from "./standing.js";
import { standingChairLines } from "./standingChair.js";
import { mainCheckoutWords } from "./standingFreshness.js";

/**
 * Publish each session's freshness onto the supervisor stream, but only where the answer has CHANGED.
 *
 * Best-effort by the stream's own contract (`events/store.ts`): a failure to publish is narrated and never
 * sinks the reading the caller actually asked for. A stream that will not READ publishes nothing: without the
 * previous answer every session would read as changed, and an empty tail standing in for it would publish a
 * transition that never happened.
 *
 * @param events the supervisor stream read for the previous answer and published to
 * @param home the resolved state home
 * @param nowMs the current instant, epoch milliseconds
 * @param snapshot the freshly-built snapshot
 */
export async function publishTransitions({
  events,
  home,
  nowMs,
  snapshot,
}: {
  readonly events: SupervisorEventPort;
  readonly home: string;
  readonly nowMs: number;
  readonly snapshot: SessionStandingSnapshot;
}): Promise<void> {
  const tail = await readSupervisorEventsTail({ events, home });
  if (tail.isErr()) {
    logger.error({ msg: `session standing: published nothing — ${tail.error.message}` });
    return;
  }
  for (const freshness of [snapshot.loop.freshness, snapshot.keepAlive.freshness, snapshot.supervisor.freshness]) {
    if (freshness === undefined) {
      continue;
    }
    const event = standingStreamEvent({
      atIso: new Date(nowMs).toISOString(),
      freshness,
      previousKind: newestStandingKind({ events: tail.value, session: freshness.session }),
    });
    if (event === undefined) {
      continue;
    }
    const failure = await publishSupervisorEvent({ event, events, home });
    logger.error({
      msg:
        failure === undefined
          ? `session standing: published ${event.kind} — ${event.why}`
          : `session standing: ${failure}`,
    });
  }
}

/** Render the snapshot as the lines a human reads — liveness first, then each session's trees. */
export function renderSnapshot({ snapshot }: { readonly snapshot: SessionStandingSnapshot }): void {
  const { keepAlive, loop, supervisor } = snapshot;
  logger.out({
    line:
      `loop: ${loop.live ? "live" : "NOT live"}` +
      `${loop.armId === undefined ? " (unarmed)" : ` (arm ${loop.armId})`}` +
      `${loop.sessionKey === undefined ? "" : ` ${loop.sessionKey}`}`,
  });
  logger.out({ line: keepAlive.why });
  logger.out({
    line:
      `supervisor: main checkout ${mainCheckoutWords({ supervisor })}` +
      `${supervisor.workspaceCwd === undefined ? " — no supervisor chat open, so its plugin-dir is not measured" : ` (chat in ${supervisor.workspaceCwd})`}`,
  });
  standingChairLines({ chair: supervisor.chair, requirement: supervisor.chairRequirement }).forEach((line) => {
    logger.out({ line });
  });
  for (const freshness of [loop.freshness, keepAlive.freshness, supervisor.freshness]) {
    if (freshness !== undefined) {
      standingSessionLines({ freshness }).forEach((line) => {
        logger.out({ line });
      });
    }
  }
}
