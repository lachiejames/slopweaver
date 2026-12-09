/**
 * One fresh-visible-session dispatch's live truth — the durable marker `turn resume` writes on completion,
 * checked FIRST (no cmux needed, so it sidesteps whatever TUI quirk might hide a screen-scraped marker),
 * falling back to a live screen read only when no current-generation marker exists.
 *
 * ## The third question, added after the screen answered the wrong one
 *
 * A marker says the turn FINISHED and a screen says what it last PRINTED. Neither says a session still
 * exists, and `freshScreenTruth`'s default arm is `working` — so a dispatch whose workspace had been closed
 * read as healthy progress forever. Once the marker and the screen have both declined to report a finish,
 * this module asks the one remaining question of the harness the dispatch record NAMES
 * (`../../../live/turn/sessionTruth.ts`): does that session still hold a running host? A `phantom` answer replaces
 * `working`/`unreachable`; `alive` and `unknown` leave the screen's own verdict exactly as it was, because a broken
 * oracle must never manufacture a phantom.
 *
 * Only a cmux worker has a screen to scrape. An app worker is judged by its marker and its lifecycle alone, so one
 * with no marker reads `working` until the app says its session failed or is gone.
 *
 * ## A ready from before the first answer is not a ready
 *
 * A dispatch whose worker posted a first answer with follow-through owed keeps its lease token, so the plan's
 * own ready marker stays generation-bound. Given `notBeforeIso` — that first answer's instant — a durable ready
 * recorded earlier (or with no time at all) is skipped, and a screen-scraped ready is read as `working`, so
 * the liveness question is asked and a builder that vanished after its plan reads `phantom`.
 * `../../../live/turn/turnMarkerStore.ts`'s `markerOutlivesFirstAnswer` carries the measurement.
 */
import { err, ok, type Result } from "#lib/result.js";

import type { AskIdentity } from "../../../live/ask/identity.js";
import { type FreshScreenTruth, freshScreenTruth } from "../../../live/turn/dispatch.js";
import type { TurnStores } from "../../../live/turn/ports.js";
import type { VisibleSessionTruthCheck } from "../../../live/turn/sessionTruth.js";
import type { FreshVisibleSessionRef } from "../../../live/turn/tier.js";
import {
  markerOutlivesFirstAnswer,
  readCurrentGenerationTurnMarker,
  turnMarkerTruth,
} from "../../../live/turn/turnMarkerStore.js";
import type { TurnStoreError } from "../../../live/turn/turnRecordErrors.js";
import { withCmuxSessionHost } from "../../../sessionHarness/cmuxHost.js";
import { realVisibleSessionTruthCheck } from "./turnSessionHost.js";

/** A fresh workspace's live screen, read once: the raw text AND its classified truth, together. */
export interface LiveScreenRead {
  readonly screen: string;
  readonly truth: FreshScreenTruth;
}

/**
 * Reading one surface's text — injected so the marker-first-then-screen DECISION is testable without a
 * running cmux, which is the only part of this module that has any logic in it at all.
 */
export type SurfaceReader = (options: {
  workspaceId: string;
  surfaceId: string;
}) => Promise<{ readonly screen: string } | { readonly unreachable: string }>;

/**
 * The production surface reader: one connection, opened and closed around a single read. A screen read is
 * cmux-only, named on the host surface as what stage 2 replaces with the session's own events.
 *
 * @returns the reader
 */
function realSurfaceReader(): SurfaceReader {
  return ({ workspaceId, surfaceId }) =>
    withCmuxSessionHost({
      body: async ({ host }) => {
        const read = await host.readScreen({ target: { surfaceId, workspaceId } });
        return read.isOk() ? { screen: read.value } : { unreachable: read.error.message };
      },
    });
}

/**
 * Whether a screen-derived truth is one the liveness check may override — the two arms that say nothing
 * about existence. A `ready` or `failed` marker is a report from the session itself and outranks any later
 * liveness verdict: a session that finished and then exited is DONE, not a phantom. Pure.
 *
 * @param truth the screen's own verdict
 * @returns whether liveness should be consulted at all
 */
function needsLivenessCheck({ truth }: { truth: FreshScreenTruth }): boolean {
  return truth.kind === "working" || truth.kind === "unreachable";
}

/**
 * One surface read, classified — with a scraped `ready` read as `working` once a first answer stands, because
 * the screen cannot say WHEN its marker was printed and the plan's own may still be on it. Pure.
 *
 * @param read what the surface reader returned
 * @param notBeforeIso the first answer's instant, or `undefined` when none stands
 * @returns the screen's truth
 */
function screenTruthOf({
  dispatchId,
  notBeforeIso,
  read,
}: {
  dispatchId: string;
  notBeforeIso: string | undefined;
  read: { readonly screen: string } | { readonly unreachable: string };
}): FreshScreenTruth {
  if (!("screen" in read)) {
    return { kind: "unreachable", reason: read.unreachable };
  }
  const truth = freshScreenTruth({ dispatchId, screen: read.screen });
  return truth.kind === "ready" && notBeforeIso !== undefined ? { kind: "working" } : truth;
}

/**
 * The session's screen, where its harness has one to read: a cmux worker's surface, through the cmux-only reader.
 * The app exposes no screen, so an app worker with no durable marker reads as still `working`, and only the
 * liveness question that follows can say otherwise.
 *
 * @param session the recorded locator
 * @param readSurface the cmux surface reader
 * @returns the read, or `undefined` on a harness with no screen
 */
async function harnessScreen({
  session,
  readSurface,
}: {
  session: FreshVisibleSessionRef;
  readSurface: SurfaceReader;
}): Promise<{ readonly screen: string } | { readonly unreachable: string } | undefined> {
  if (session.harness !== "cmux") {
    return undefined;
  }
  // The cmux adapter: the recorded session is the workspace, its endpoint the surface.
  return readSurface({ surfaceId: session.endpointId, workspaceId: session.sessionId });
}

/**
 * Read one dispatch's current truth.
 *
 * @param askIdentity the ask this dispatch is for — keys the durable marker row
 * @param dispatchId the dispatch being polled — a marker naming a different id is ignored, not accepted
 * @param home the resolved state home
 * @param session the recorded locator: its harness decides whether a screen is read, its id what liveness asks about
 * @param readSurface the cmux surface reader, defaulting to a real cmux client
 * @param checkTruth the session truth check, defaulting to the real one on the session's own harness
 * @param notBeforeIso when this dispatch's first answer was posted — a ready from before it is the plan's,
 *   not the build's; `undefined` when no first answer stands
 * @param stores the turn stores the durable marker (and the dispatch it is bound to) are read from
 * @returns the live truth, and the raw screen text when a read was actually needed (empty otherwise), or the
 *   store's refusal — a marker the store could not answer for is never read as "no marker"
 */
export async function liveScreenRead({
  askIdentity,
  dispatchId,
  home,
  session,
  readSurface = realSurfaceReader(),
  checkTruth = realVisibleSessionTruthCheck(),
  notBeforeIso,
  stores,
}: {
  askIdentity: AskIdentity;
  dispatchId: string;
  home: string;
  session: FreshVisibleSessionRef;
  readSurface?: SurfaceReader;
  checkTruth?: VisibleSessionTruthCheck;
  notBeforeIso?: string | undefined;
  stores: TurnStores;
}): Promise<Result<LiveScreenRead, TurnStoreError>> {
  const read = await readCurrentGenerationTurnMarker({ askIdentity, home, stores });
  if (read.isErr()) {
    return err(read.error);
  }
  const marker = read.value;
  if (marker?.dispatchId === dispatchId && markerOutlivesFirstAnswer({ marker, notBeforeIso })) {
    return ok({ screen: "", truth: turnMarkerTruth({ dispatchId, marker }) });
  }
  return ok(await screenThenLiveness({ checkTruth, dispatchId, notBeforeIso, readSurface, session }));
}

/**
 * The screen read, then — when the screen declined to report a finish — the liveness question.
 *
 * @param checkTruth the session truth check
 * @param dispatchId the dispatch being polled
 * @param notBeforeIso when this dispatch's first answer was posted, or `undefined`
 * @param readSurface the cmux surface reader
 * @param session the recorded locator
 * @returns the live truth and the raw screen text
 */
async function screenThenLiveness({
  checkTruth,
  dispatchId,
  notBeforeIso,
  readSurface,
  session,
}: {
  checkTruth: VisibleSessionTruthCheck;
  dispatchId: string;
  notBeforeIso: string | undefined;
  readSurface: SurfaceReader;
  session: FreshVisibleSessionRef;
}): Promise<LiveScreenRead> {
  const read = await harnessScreen({ readSurface, session });
  const screen = read !== undefined && "screen" in read ? read.screen : "";
  let truth: FreshScreenTruth = { kind: "working" };
  if (read !== undefined) {
    truth = screenTruthOf({ dispatchId, notBeforeIso, read });
  }
  if (!needsLivenessCheck({ truth })) {
    return { screen, truth };
  }
  const verdict = await checkTruth({ session });
  return verdict.kind === "phantom"
    ? { screen, truth: { kind: "phantom", reason: verdict.reason, sessionId: session.sessionId } }
    : { screen, truth };
}
