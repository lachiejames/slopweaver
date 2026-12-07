/**
 * Seat recovery — pure: which live workspace is a seat standing behind a WALL it cannot answer through
 * (`./seatWall.ts` reads the screen), and what re-seats it. The verb (`../cli/commands/session/reSeat.ts`) owns the
 * socket, the capacity read, the close and the boot; `session watch` reads the same detector to report the seat
 * before anyone runs the verb.
 *
 * ## Why the answer is a respawn, never a `/login`
 *
 * A hand `/login` writes the account into the shared keychain, which is the mutation the whole seat design
 * exists to prevent. The credential path is `cmux spawn` itself, and an open run's pickup from it is already
 * `handover resume` (`../cmux/pickupCommand.ts`), so re-seating is: close the walled workspace — its old
 * `claude` process with it, so the successor's resume does not find a live writer on the journal — and spawn
 * the row's slug again on the model its ledger row recorded.
 *
 * ## Which rows it can re-seat, and which it never reads
 *
 * Only an OPEN, slug-backed ledger row pinned to a model. The pairing is `./closeDone.ts`'s
 * `pairRowsToWorkspaces` — ref and worktree, then worktree alone — because cmux renumbers every
 * `workspace:N` on restart. A walled workspace no slug-backed row claims (a bot-turn child, a hand-opened
 * tab) is REPORTED and left alone: there is no doc to spawn, and closing it would be deciding for its owner.
 * A row whose boot model was inherited or never recorded is reported too, because `cmux spawn` refuses a boot
 * with no `--model` and guessing a tier is the exact drift that refusal exists for. A PINNED workspace is
 * never read at all: the supervisor chair hands itself off on its own cadence, and recovering it here would
 * race that.
 */
import type { CmuxWorkspaceSummary } from "../cmux/client.js";
import { namedTiers } from "../cmux/modelPin.js";
import { CODEX_MODEL } from "../codex/profiles.js";
import { pairRowsToWorkspaces } from "./closeDone.js";
import type { SeatWall } from "./seatWall.js";
import type { SessionItem } from "./session.js";

/**
 * The live workspaces whose screens are worth reading: every one but a pinned one, the recorded chair and the
 * caller's own. The recorded pin is a second witness beside cmux's `pinned` flag, because an inventory row that
 * omits the flag parses as unpinned and the chair is the one seat this must never close.
 * Deliberately blind to hook state — a limit-walled seat reads `working` for as long as it retries.
 *
 * @param workspaces the live cmux inventory
 * @param ownWorkspaceId the caller's own workspace id, or `undefined` outside cmux
 * @param chairWorkspaceId the workspace `cmux pin` recorded as the supervisor's, or `undefined` when none is
 * @returns the workspaces to read, in inventory order
 */
export function seatRecoveryScreenTargets({
  workspaces,
  ownWorkspaceId,
  chairWorkspaceId,
}: {
  workspaces: readonly CmuxWorkspaceSummary[];
  ownWorkspaceId: string | undefined;
  chairWorkspaceId: string | undefined;
}): readonly CmuxWorkspaceSummary[] {
  return workspaces.filter(
    (workspace) =>
      !workspace.pinned && workspace.workspaceId !== ownWorkspaceId && workspace.workspaceId !== chairWorkspaceId,
  );
}

/** Why a walled workspace is reported rather than re-seated. */
type NotRespawnableReason =
  /** No open, slug-backed ledger row claims this workspace — there is no doc to spawn. */
  | "no-slug-row"
  /** The row's boot model was inherited or never recorded, and `cmux spawn` refuses a boot with no `--model`. */
  | "no-pinned-model"
  /**
   * The row's pinned model names no Claude tier — a Codex seat records the repository's Codex pin
   * (`../sessionHarness/spawnedEvent.ts`'s `bootModelForLaunch`) — and this verb re-boots only onto Claude, where
   * `--model gpt-…` would boot nothing.
   */
  | "not-a-claude-model";

/** One walled workspace, placed. */
export type SeatRecoveryItem =
  /** Close it, then `cmux spawn <slug> --model <model>`. */
  | {
      readonly kind: "respawn";
      readonly wall: SeatWall;
      readonly workspace: CmuxWorkspaceSummary;
      readonly row: SessionItem;
      readonly slug: string;
      readonly model: string;
    }
  /** Walled, and left alone — the reason says why. */
  | {
      readonly kind: "not-respawnable";
      readonly wall: SeatWall;
      readonly workspace: CmuxWorkspaceSummary;
      readonly row: SessionItem | undefined;
      readonly reason: NotRespawnableReason;
    };

/** A walled seat the verb closes and boots again. */
export type RespawnableSeat = Extract<SeatRecoveryItem, { readonly kind: "respawn" }>;

/** A walled seat the verb reports and leaves standing. */
export type NonRespawnableSeat = Extract<SeatRecoveryItem, { readonly kind: "not-respawnable" }>;

/**
 * Place every walled workspace: re-seat it, or report why not.
 *
 * @param rows the folded session ledger, most recently opened first; only OPEN rows are paired
 * @param workspaces the live cmux inventory
 * @param wallsByWorkspaceId the wall each walled workspace's screen showed, keyed by workspace id
 * @returns one item per walled workspace, in inventory order
 */
export function planSeatRecovery({
  rows,
  workspaces,
  wallsByWorkspaceId,
}: {
  rows: readonly SessionItem[];
  workspaces: readonly CmuxWorkspaceSummary[];
  wallsByWorkspaceId: ReadonlyMap<string, SeatWall>;
}): readonly SeatRecoveryItem[] {
  const paired = pairRowsToWorkspaces({ rows: rows.filter((row) => row.status === "open"), workspaces });
  const rowByWorkspace = new Map<string, SessionItem>();
  for (const [row, workspace] of paired) {
    rowByWorkspace.set(workspace.workspaceId, row);
  }
  const items: SeatRecoveryItem[] = [];
  for (const workspace of workspaces) {
    const wall = wallsByWorkspaceId.get(workspace.workspaceId);
    if (wall === undefined) {
      continue;
    }
    const row = rowByWorkspace.get(workspace.workspaceId);
    if (row?.slug === undefined) {
      items.push({ kind: "not-respawnable", reason: "no-slug-row", row, wall, workspace });
      continue;
    }
    if (row.bootModel?.kind !== "pinned") {
      items.push({ kind: "not-respawnable", reason: "no-pinned-model", row, wall, workspace });
      continue;
    }
    if (namedTiers({ text: row.bootModel.model }).length === 0) {
      items.push({ kind: "not-respawnable", reason: "not-a-claude-model", row, wall, workspace });
      continue;
    }
    items.push({ kind: "respawn", model: row.bootModel.model, row, slug: row.slug, wall, workspace });
  }
  return items;
}

/** How one placed item ended. */
export type SeatRecoveryOutcome =
  /** Closed and re-spawned; the spawn's own line names the new workspace. */
  | {
      readonly kind: "respawned";
      readonly item: RespawnableSeat;
      /** Why the old row's ledger close did not record, when it did not — the boot ran regardless. */
      readonly ledgerProblem?: string;
    }
  /** Would have been re-seated — a dry run. */
  | { readonly kind: "would-respawn"; readonly item: RespawnableSeat }
  /** The capacity HOLD outlasted its wait; nothing was closed, and every later seat was left as it stood. */
  | { readonly kind: "held"; readonly item: RespawnableSeat }
  /** Refused before the close (the model pin), so the seat stands as it was. */
  | { readonly kind: "refused"; readonly item: RespawnableSeat; readonly reason: string }
  /** The close failed and a fresh inventory still lists the workspace; nothing was spawned. */
  | { readonly kind: "close-failed"; readonly item: RespawnableSeat; readonly reason: string }
  /** The close answered an error and the inventory could not be re-read: it may have happened, so nothing was spawned. */
  | { readonly kind: "close-unknown"; readonly item: RespawnableSeat; readonly reason: string }
  /** Closed, but `cmux spawn` exited non-zero — its own lines say why. */
  | {
      readonly kind: "spawn-failed";
      readonly item: RespawnableSeat;
      readonly exitCode: number;
      /** What `cmux spawn` threw, when it threw rather than exiting. */
      readonly thrown?: string;
      /** Why the old row's ledger close did not record, when it did not. */
      readonly ledgerProblem?: string;
    }
  /** Reported and left alone. */
  | { readonly kind: "reported"; readonly item: NonRespawnableSeat };

/** The two columns naming a seat: its ref, with its title when cmux has one, then the wall it stands behind. */
function seatColumns({ item }: { item: SeatRecoveryItem }): string {
  const { workspace } = item;
  if (workspace.title === undefined) {
    return `${workspace.workspaceRef}\t${item.wall.kind}`;
  }
  return `${workspace.workspaceRef} (${workspace.title})\t${item.wall.kind}`;
}

/** The line for a walled workspace the verb leaves alone, naming the one hand step that re-seats it. */
function renderReported({ item, name }: { item: NonRespawnableSeat; name: string }): string {
  const close = `slopweaver cmux close ${item.workspace.workspaceRef}`;
  const slug = item.row?.slug;
  if (item.reason === "no-slug-row" || slug === undefined) {
    return `reported\t${name}\tno open doc row claims it, so there is nothing to spawn — ${close} if it is done`;
  }
  if (item.reason === "not-a-claude-model") {
    return `reported\t${name}\t${slug} booted on a model that is no Claude tier (a Codex seat), and this verb re-boots only Claude — re-seat by hand: ${close}, then slopweaver cmux spawn ${slug} --driver codex --model ${CODEX_MODEL}`;
  }
  return `reported\t${name}\t${slug} recorded no pinned model — re-seat by hand: ${close}, then slopweaver cmux spawn ${slug} --model <opus|sonnet>`;
}

/** How a failed spawn ended: the exit code it returned, or what it threw. */
function spawnFailure({ outcome }: { outcome: { readonly exitCode: number; readonly thrown?: string } }): string {
  if (outcome.thrown === undefined) {
    return `exited ${String(outcome.exitCode)}`;
  }
  return `threw (${outcome.thrown})`;
}

/** The tail a line carries when the old row's ledger close failed to record: the row still reads open. */
function ledgerNote({ outcome }: { outcome: { readonly ledgerProblem?: string } }): string {
  if (outcome.ledgerProblem === undefined) {
    return "";
  }
  return ` — the old ledger row is still open (its close did not record: ${outcome.ledgerProblem})`;
}

/**
 * One outcome as the line the verb prints: what happened, the workspace, the wall it stood behind, and why.
 *
 * @param outcome what happened to one walled workspace
 * @returns the line
 */
export function renderSeatRecoveryOutcome({ outcome }: { outcome: SeatRecoveryOutcome }): string {
  const name = seatColumns({ item: outcome.item });
  switch (outcome.kind) {
    case "respawned":
      return `respawned\t${name}\t${outcome.item.slug} re-seated on --model ${outcome.item.model}${ledgerNote({ outcome })}`;
    case "would-respawn":
      return `would respawn\t${name}\tclose, then cmux spawn ${outcome.item.slug} --model ${outcome.item.model}`;
    case "held":
      return `held\t${name}\tmachine capacity HOLD outlasted the wait — nothing closed, the seat is still walled; re-run once it clears`;
    case "refused":
      return `refused\t${name}\t${outcome.reason}`;
    case "close-failed":
      return `close failed\t${name}\t${outcome.reason} — nothing spawned`;
    case "close-unknown":
      return `close unknown\t${name}\t${outcome.reason}, and cmux could not be re-listed, so the close may have happened — nothing spawned; if ${outcome.item.workspace.workspaceRef} is gone, re-seat: slopweaver cmux spawn ${outcome.item.slug} --model ${outcome.item.model}`;
    case "spawn-failed":
      return `spawn failed\t${name}\tclosed, but cmux spawn ${outcome.item.slug} ${spawnFailure({ outcome })}; re-run: slopweaver cmux spawn ${outcome.item.slug} --model ${outcome.item.model}${ledgerNote({ outcome })}`;
    case "reported":
      return renderReported({ item: outcome.item, name });
    default: {
      const exhaustive: never = outcome;
      return exhaustive;
    }
  }
}

/** The clause naming screens the pass could not read, or nothing when it read them all. */
function unreadClause({ unreadScreens }: { unreadScreens: number }): string {
  if (unreadScreens === 0) {
    return "";
  }
  return `; ${String(unreadScreens)} screen(s) could not be read, so a wall there is unknown`;
}

/**
 * The closing summary line.
 *
 * @param outcomes every placed item's outcome
 * @param dryRun whether nothing was acted on
 * @param unreadScreens how many target screens could not be read at all
 * @returns the summary
 */
export function renderSeatRecoverySummary({
  outcomes,
  dryRun,
  unreadScreens,
}: {
  outcomes: readonly SeatRecoveryOutcome[];
  dryRun: boolean;
  unreadScreens: number;
}): string {
  const unread = unreadClause({ unreadScreens });
  if (outcomes.length === 0) {
    return `session re-seat: no read seat is logged out, limit-retrying or subscription-refused${unread}`;
  }
  const count = ({ kind }: { kind: SeatRecoveryOutcome["kind"] }): number =>
    outcomes.filter((outcome) => outcome.kind === kind).length;
  const walls = ({ kind }: { kind: SeatWall["kind"] }): string =>
    `${String(outcomes.filter((outcome) => outcome.item.wall.kind === kind).length)} ${kind}`;
  const acted = dryRun
    ? `${String(count({ kind: "would-respawn" }))} would respawn`
    : `${String(count({ kind: "respawned" }))} respawned`;
  const failed =
    count({ kind: "close-failed" }) +
    count({ kind: "close-unknown" }) +
    count({ kind: "spawn-failed" }) +
    count({ kind: "refused" });
  const unrecorded = outcomes.filter((outcome) => "ledgerProblem" in outcome).length;
  const ledger = unrecorded === 0 ? "" : `, ${String(unrecorded)} ledger close(s) not recorded`;
  return (
    `session re-seat: ${String(outcomes.length)} walled seat(s) — ${walls({ kind: "logged-out" })}, ` +
    `${walls({ kind: "limit-retrying" })}, ${walls({ kind: "subscription-refused" })} — ${acted}, ` +
    `${String(count({ kind: "held" }))} held on capacity, ` +
    `${String(failed)} failed, ${String(count({ kind: "reported" }))} reported${ledger}${unread}`
  );
}
