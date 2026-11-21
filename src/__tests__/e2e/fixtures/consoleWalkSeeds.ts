/**
 * What a registered walk lays into its worker's home before it opens its page, so the page draws its cards in every
 * state rather than the designed empty one a fresh seed leaves (`./consoleSeed.ts` seeds only the Queue's landing
 * reading and the viewer's page). The Pull requests walk's seed is `./consoleWalkLandingSeed.ts`.
 *
 * Every row is written by the REAL verbs a running installation uses — never a hand-written state file — so a picture
 * shows what those verbs record, and a verb whose record drifts changes the picture rather than a stale copy. Each
 * seed then reads the state back through the verb the page itself reads and refuses unless every state it set out to
 * draw is there: an exit code says nothing here, because two of the states (a run that failed, a row the scheduler
 * holds on it) are reached through a verb exiting 1 by design.
 *
 * Only the capture walks call these, and the capture config runs one walk per process, so a seed never reaches a
 * spec that counts the Queue's rows.
 */
import { spawnSync } from "node:child_process";
import { join } from "node:path";

import { z } from "zod";

import { safeJsonParse } from "../../../lib/safeJson.js";
import { REPOSITORY_ROOT } from "./consoleSeed.js";

/** How long one seeding verb may take before the seed refuses. */
const SEED_VERB_TIMEOUT_MS = 60_000;

/** Where a seed writes: the worker's home and the run's store, which every verb it runs is pointed at. */
export interface WalkSeedTarget {
  readonly home: string;
  readonly storeUrl: string;
}

/** What one verb printed and how it exited. */
interface VerbRun {
  readonly status: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

/**
 * Run the checkout's own CLI against the target's home and store, returning how it ended rather than refusing on it.
 *
 * @param args the arguments after `slopweaver`, `--home` appended here
 * @param target the worker's home and the run's store
 * @returns its exit status and output
 */
export function runVerb({ args, target }: { args: readonly string[]; target: WalkSeedTarget }): VerbRun {
  const run = spawnSync(join(REPOSITORY_ROOT, "bin", "slopweaver"), [...args, "--home", target.home], {
    encoding: "utf8",
    env: { ...process.env, SLOPWEAVER_HOME: target.home, SLOPWEAVER_STORE_URL: target.storeUrl },
    timeout: SEED_VERB_TIMEOUT_MS,
  });
  return { status: run.status, stderr: run.stderr, stdout: run.stdout };
}

/**
 * Take the claim on one due automation, refusing with what the verb printed when no claim id came back.
 *
 * @param recipeId the row to claim
 * @param target the worker's home and the run's store
 * @returns the claim id `--release --exit-code` needs
 */
function claimRow({ recipeId, target }: { recipeId: string; target: WalkSeedTarget }): string {
  const claimed = runVerb({ args: ["automation", "claim", recipeId, "--by", "console-walk-seed"], target });
  const id = /claim-id (\S+)/.exec(claimed.stdout)?.[1];
  if (id === undefined) {
    throw new Error(`automation claim ${recipeId} printed no claim id:\n${claimed.stdout}\n${claimed.stderr}`);
  }
  return id;
}

/** The part of `automation status --json` the seed reads back: each card's row and health. */
const AutomationStatusHealths = z.object({
  cards: z.array(z.looseObject({ health: z.string(), recipeId: z.string() })),
});

/** The rows the Automations seed drives, and the health `automation status` must then report for each. */
const AUTOMATION_SEED_HEALTHS: Readonly<Record<string, string>> = {
  // `alignment-briefing-weekday` stands for every row left due and never fired.
  "alignment-briefing-weekday": "not-measured",
  "meeting-prep-hourly": "running",
  "publication-audit-daily": "off",
  "sweep-board-daily": "failed",
  "worktree-prune": "healthy",
};

/**
 * Seed the Automations page: every standing row an install declares, then one run finished ok, one finished failed
 * (which the scheduler holds on a fix row the verb registers), and one claimed and still running. The standing set
 * already carries a row that is off.
 *
 * @param target the worker's home and the run's store
 */
export function seedAutomationsWalk({ target }: { target: WalkSeedTarget }): void {
  // Exits 1 on a home that declares no main checkout (its own repository's two rows are not declared); every other
  // row is written, and the read-back below is what decides.
  runVerb({ args: ["automation", "register-standing"], target });
  const ok = claimRow({ recipeId: "worktree-prune", target });
  runVerb({
    args: ["automation", "claim", "worktree-prune", "--release", "--exit-code", "0", "--claim-id", ok],
    target,
  });
  const failed = claimRow({ recipeId: "sweep-board-daily", target });
  runVerb({
    args: ["automation", "claim", "sweep-board-daily", "--release", "--exit-code", "1", "--claim-id", failed],
    target,
  });
  claimRow({ recipeId: "meeting-prep-hourly", target });
  const status = runVerb({ args: ["automation", "status", "--json"], target });
  const read = AutomationStatusHealths.parse(safeJsonParse({ label: "automation status --json", text: status.stdout }));
  const wanted = Object.entries(AUTOMATION_SEED_HEALTHS)
    .map(([recipeId, health]) => `${recipeId}=${health}`)
    .toSorted();
  const reported = read.cards
    .filter((card) => Object.hasOwn(AUTOMATION_SEED_HEALTHS, card.recipeId))
    .map((card) => `${card.recipeId}=${card.health}`)
    .toSorted();
  if (reported.join(",") !== wanted.join(",")) {
    throw new Error(
      `the Automations seed set out to draw ${wanted.join(", ")} and automation status reports ${reported.join(", ")}`,
    );
  }
}

/**
 * Seed the Automations context click-through: every standing row an install declares, which states its context, and
 * one run finished ok so a card reads healthy. No run fails here: a failed run's fix row prints a repair command naming
 * the walk's throwaway home, a machine path no capture may carry, and a context switch needs no broken card to show.
 *
 * @param target the worker's home and the run's store
 */
export function seedAutomationsContextWalk({ target }: { target: WalkSeedTarget }): void {
  // Exits 1 on a home that declares no main checkout, exactly as above; the read-back decides.
  runVerb({ args: ["automation", "register-standing"], target });
  const ok = claimRow({ recipeId: "worktree-prune", target });
  runVerb({
    args: ["automation", "claim", "worktree-prune", "--release", "--exit-code", "0", "--claim-id", ok],
    target,
  });
  const status = runVerb({ args: ["automation", "status", "--json"], target });
  const read = AutomationStatusHealths.parse(safeJsonParse({ label: "automation status --json", text: status.stdout }));
  const prune = read.cards.find((card) => card.recipeId === "worktree-prune");
  if (prune?.health !== "healthy") {
    throw new Error(
      `the Automations context seed set out to draw worktree-prune=healthy and read ${String(prune?.health)}`,
    );
  }
}
