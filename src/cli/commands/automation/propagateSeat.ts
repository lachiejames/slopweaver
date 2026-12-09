/**
 * Opening the ONE visible judgement pass a corpus sync's propagation joins: resolve the checkout, register the
 * dispatch row, then `cmux spawn` — `automation seat`'s own order, and rule 2's allowed shape. Shared by the resync's
 * propagation (`propagateRun.ts`) and `automation propagate --seat`. The spawn names its harness, a cmux workspace
 * or a desktop app card, and the batch's seat records it, so the liveness check asks the harness the pass is on.
 * One attempt is `./propagateSeatOpen.ts`; this file decides whether one is needed and saves what it stamped.
 *
 * A seated pass is replaced only when its harness says its session is gone with syncs pending; `unknown` never
 * reseats, because a second visible session over the same batch is the failure this module exists to prevent.
 */
import { existsSync } from "node:fs";
import { basename, join } from "node:path";

import { realWorkspaceLivenessCheck, type WorkspaceLiveness } from "../../../cmux/liveness.js";
import type { Result } from "../../../lib/result.js";
import { checkoutForRunningRepo } from "../../../live/checkout/checkoutForRepo.js";
import {
  type PassSession,
  type PropagationBatch,
  pendingSyncs,
  reseatBatch,
  seatNeed,
} from "../../../live/resync/propagationBatch.js";
import type { PropagationPort } from "../../../live/resync/propagationStore.js";
import { listLiveCmuxWorkspaces } from "../../../sessionHarness/cmuxHost.js";
import { type HarnessName, withNamedSessionHarness } from "../../../sessionHarness/harnessChoice.js";
import { DEFAULT_HARNESS } from "../../../sessionHarness/harnessName.js";
import { stateHomePaths } from "../../../stateHome.js";
import { runCmuxSpawn } from "../cmux/run.js";
import { runHandoverRegister } from "../handover/askRowRun.js";
import { openPass, SPAWN_DEFERRED_PROBLEM } from "./propagateSeatOpen.js";

/** The three edges opening a pass needs, shared with `automation propagate --seat`. */
export interface PassSeatEdges {
  /** The declared main checkout the pass's worktree is cut from. */
  readonly checkoutFor: (args: { readonly home: string }) => Result<string>;
  /** Whether the board already holds a row at this slug — a crash between register and record. */
  readonly rowExists: (args: { readonly home: string; readonly slug: string }) => boolean;
  readonly register: (args: { readonly argv: readonly string[] }) => Promise<number>;
  readonly openSession: (args: { readonly argv: readonly string[] }) => Promise<number>;
  /**
   * Whether a session for this slug is still open on the harness it was seated on — asked only of a pass that reached
   * a spawn.
   */
  readonly passSession: (args: { readonly slug: string; readonly harness: HarnessName }) => Promise<PassSession>;
}

/**
 * The production seat edges.
 *
 * @returns the checkout resolver, board probe, register and spawn
 * @internal
 */
export function productionPassSeatEdges(): PassSeatEdges {
  return {
    checkoutFor: ({ home }) => checkoutForRunningRepo({ home, verb: "automation propagate" }),
    openSession: ({ argv }) => runCmuxSpawn(["node", "slopweaver", "cmux", "spawn", ...argv]),
    passSession: async ({ slug, harness }) => {
      if (harness === "app") {
        return appPassSession({ slug });
      }
      const listed = await listLiveCmuxWorkspaces();
      if (listed.isErr()) {
        return "unknown";
      }
      // `cmux spawn` cuts the pass's worktree under its slug, so a workspace standing in it is the pass's.
      const standing = listed.value.filter((workspace) => basename(workspace.currentDirectory) === slug);
      const check = realWorkspaceLivenessCheck();
      const verdicts = await Promise.all(standing.map((workspace) => check({ workspaceId: workspace.workspaceId })));
      return passSessionFrom({ verdicts });
    },
    register: ({ argv }) => runHandoverRegister(["node", "slopweaver", "handover", "register", ...argv]),
    rowExists: ({ home, slug }) => existsSync(join(stateHomePaths({ home }).handovers, `${slug}.md`)),
  };
}

/**
 * Ask the desktop app whether the pass's session is open: the app lists only sessions it still holds, so one
 * standing in the pass's worktree is the pass, and an app that does not answer is `unknown`, never `gone`.
 *
 * @param slug the pass's slug, which names its worktree
 * @returns what the app says of the pass
 */
async function appPassSession({ slug }: { readonly slug: string }): Promise<PassSession> {
  const listed = await withNamedSessionHarness({ body: async ({ harness }) => harness.list(), name: "app" });
  if (listed.isErr()) {
    return "unknown";
  }
  return appPassSessionFrom({ directories: listed.value.map((session) => session.directory), slug });
}

/**
 * What the desktop app's session list says of a pass.
 *
 * @param directories the working directory of every session the app holds
 * @param slug the pass's slug, which names its worktree
 * @returns `open` when one stands in the pass's worktree, else `gone`
 * @internal
 */
export function appPassSessionFrom({
  directories,
  slug,
}: {
  readonly directories: readonly string[];
  readonly slug: string;
}): PassSession {
  if (directories.some((directory) => basename(directory) === slug)) {
    return "open";
  }
  return "gone";
}

/**
 * The harness a seat attempt opens on: the one the caller named, else the one the pass was last seated on — a lapsed
 * pass reseats where it was — else the default every seat verb shares (`DEFAULT_HARNESS`). A batch seated before the
 * harness was recorded decodes as cmux (`../../../live/resync/propagationBatch.ts`), so no record is never a seat.
 *
 * @param batch the open batch, read BEFORE a lapse resets its seat
 * @param named the harness the caller named, `undefined` for none
 * @returns the harness
 */
export function passHarnessOf({
  batch,
  named,
}: {
  readonly batch: PropagationBatch;
  readonly named: HarnessName | undefined;
}): HarnessName {
  if (named !== undefined) {
    return named;
  }
  if (batch.seat.harness !== null) {
    return batch.seat.harness;
  }
  return DEFAULT_HARNESS;
}

/**
 * What cmux's liveness verdicts on every workspace standing in a pass's worktree say of the pass.
 *
 * Listed is not running. MEASURED on the proof run: `cmux spawn` reported "no workspace was
 * opened" when `workspace.create` did not answer inside 15s, yet cmux had made one — `workspace:428`, titled
 * `Terminal`, whose process tree (`slopweaver cmux processes --workspace workspace:428 --json`) was `[]`. An
 * inventory match adopted that empty terminal as the pass. So a workspace counts only when something beyond an
 * idle shell runs in it (`../../../cmux/liveness.ts`).
 *
 * @param verdicts one liveness verdict per workspace standing in the pass's worktree
 * @returns `open` when any runs a session, `unknown` when any could not be read, else `gone`
 * @internal
 */
export function passSessionFrom({ verdicts }: { readonly verdicts: readonly WorkspaceLiveness[] }): PassSession {
  if (verdicts.some((verdict) => verdict.kind === "alive")) {
    return "open";
  }
  if (verdicts.some((verdict) => verdict.kind === "unknown")) {
    return "unknown";
  }
  return "gone";
}

/**
 * Ask cmux about the seated pass only when the answer could matter: a seated batch with syncs pending.
 *
 * @param batch the open batch
 * @param edges the seat edges, whose probe is asked
 * @returns what cmux says, or `open` when there is nothing to ask about
 */
export async function passSessionOf({
  batch,
  edges,
}: {
  readonly batch: PropagationBatch;
  readonly edges: PassSeatEdges;
}): Promise<PassSession> {
  if (batch.seat.seatedAtIso === null || pendingSyncs({ batch }).length === 0) {
    return "open";
  }
  // A seated batch names its harness — a spawn stamps both, and a pre-harness batch reads as cmux — so this is an
  // invariant broken by a hand edit; `unknown` reseats nothing, the safe answer.
  if (batch.seat.harness === null) {
    return "unknown";
  }
  return edges.passSession({ harness: batch.seat.harness, slug: batch.seat.slug });
}

/**
 * A batch writer whose every save is one compare-and-set pinned to the revision the previous save left, starting
 * from the caller's read. Never retried: a conflict under the batch lock means another vintage wrote.
 *
 * @param propagation the propagation registers
 * @param home the state home
 * @param revision the revision the caller read the batch at
 * @returns a writer answering `undefined` once saved, or the refusal's message
 */
function revisionPinnedBatchWriter({
  propagation,
  home,
  revision,
}: {
  readonly propagation: PropagationPort;
  readonly home: string;
  readonly revision: number;
}): (request: { readonly batch: PropagationBatch }) => Promise<string | undefined> {
  let at = revision;
  return async ({ batch }) => {
    const saved = await propagation.writeActiveBatch({ batch, expectedRevision: at, home });
    if (saved.isErr()) {
      return saved.error.message;
    }
    at = saved.value;
    return undefined;
  };
}

/**
 * Open the batch's session if it has none, or a fresh one if its seat's workspace is gone. Call holding the batch lock.
 *
 * Every save is one compare-and-set pinned to the revision the previous save (or the caller's read) left, never
 * retried: a conflict under the batch lock means another vintage wrote, and the attempt stops on it.
 *
 * @param batch the open batch, as last written
 * @param revision the revision that write left the batch at
 * @param propagation the propagation registers
 * @param harness where a seat this call opens is opened — {@link passHarnessOf} over the batch as read
 * @param home the state home
 * @param nowIso the instant of the check
 * @param deps the edges, and the id minter for a lapsed seat's fresh slug
 * @returns the lines reporting the seat, and whether the spawn backoff deferred it
 */
export async function seatIfNeeded({
  batch,
  revision,
  propagation,
  harness,
  home,
  nowIso,
  deps,
}: {
  readonly batch: PropagationBatch;
  readonly revision: number;
  readonly propagation: PropagationPort;
  readonly harness: HarnessName;
  readonly home: string;
  readonly nowIso: string;
  readonly deps: { readonly mintId: () => string; readonly seatEdges: PassSeatEdges };
}): Promise<SeatReport> {
  const writeActiveBatch = revisionPinnedBatchWriter({ home, propagation, revision });
  const session = await passSessionOf({ batch, edges: deps.seatEdges });
  const need = seatNeed({ batch, batchId: deps.mintId(), nowIso, session });
  if (need.kind === "seated") {
    return {
      deferred: false,
      lines: [`pass ${batch.seat.slug} · already seated at ${String(batch.seat.seatedAtIso)}`],
    };
  }
  let current = batch;
  const lines: string[] = [];
  if (need.kind === "lapsed") {
    lines.push(`pass ${batch.seat.slug} · its workspace is gone with syncs pending, seating ${need.slug} in its place`);
    current = reseatBatch({ batch, slug: need.slug });
    // The fresh slug is written BEFORE its spawn: a spawn that succeeds and a save that then fails would otherwise
    // leave the batch naming the old slug, and a retry would mint a third while the second stands.
    // Written first, a retry finds the fresh slug's registered row, asks cmux about it, and adopts what is open.
    const reserved = await writeActiveBatch({ batch: current });
    if (reserved !== undefined) {
      return { deferred: false, lines: [...lines, reserved] };
    }
  }
  const opened = await openPass({
    batch: current,
    edges: deps.seatEdges,
    harness,
    home,
    nowIso,
    persist: writeActiveBatch,
  });
  // Read off the attempt itself, never the batch as re-read: a deferral whose save then fails is still NOT YET,
  // and the unchanged batch leaves the pass unseated for the next attempt either way.
  const deferred = opened.batch.seat.lastProblem === SPAWN_DEFERRED_PROBLEM;
  const saved = await writeActiveBatch({ batch: opened.batch });
  if (saved !== undefined) {
    return { deferred, lines: [...lines, ...opened.lines, saved] };
  }
  return { deferred, lines: [...lines, ...opened.lines] };
}

/** What one seat check printed, and whether the spawn backoff deferred its `cmux spawn`. */
export interface SeatReport {
  readonly lines: readonly string[];
  readonly deferred: boolean;
}
