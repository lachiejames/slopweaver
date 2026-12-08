/**
 * The private-terms lock is mutually exclusive across real processes whose holders die holding it, proved rather than
 * described.
 *
 * Thirty-two `tsx` contenders spin on one lock seeded by a dead pid. Each takes it once, holds it, and exits without
 * releasing, so the lock it leaves names a pid that has just died and every handoff is a stale-lock clear raced by
 * every contender still spinning. That is the schedule the previous clear lost: a slow judge renamed the next holder's
 * LIVE lock aside to compare it, a third contender's create landed in the empty path before the link back, the link
 * failed, and the live lock was deleted while its holder ran, so two contenders held the lock at once. The unit lane
 * cannot see this, because one process cannot race itself.
 *
 * The property is disjoint hold intervals and every contender getting in. Timing is a witness, not a schedule: a
 * green run says these handoffs met no overlap, never that every interleaving was tried. What makes the assertion
 * known to fire is the negative control. MEASURED on the owner's Mac against the rename-aside clear (the version of
 * `src/hygiene/privateTermsLock.ts` whose header names a "link back" residue): eight contenders passed 10 runs of 10,
 * its window being microseconds wide, while thirty-two failed 5 runs of 5 with three or more overlapping holder pairs
 * each; this clear passed 10 of 10 at thirty-two. Reproduce: put that version in place, then
 * `yarn vitest run --config config/vitest/subprocess.ts privateTermsLockRace --retry 0`.
 * ANY overlap is a failure to investigate even where the lane's `retry: 1` would have re-run it green.
 */
import { spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { afterEach, describe, expect, it } from "vitest";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../../../..");
const TSX = join(repoRoot, "node_modules", ".bin", "tsx");
const CONTENDER = join(repoRoot, "src", "__tests__", "subprocess", "hygiene", "privateTermsLockContender.entry.ts");

/** Thirty-two, not eight: eight never reproduced the previous clear's overlap (header), thirty-two always did. */
const CONTENDERS = 32;
/** Long against the skew the clock barrier leaves, so a second holder overlaps visibly rather than by a hair. */
const HOLD_MS = 150;
/** Lead for the `tsx` boots before the barrier opens; a contender booting later is late, not excluded. */
const BARRIER_LEAD_MS = 3000;
/** Thirty-two sequential holds (4.8s) plus each dead holder's exit, with a wide margin for a loaded lane. */
const DEADLINE_AFTER_START_MS = 20_000;

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A pid that is genuinely finished, so the seeded holder reads as dead. */
function deadPid(): number {
  return spawnSync("true", [], { stdio: "ignore" }).pid;
}

interface Entered {
  readonly kind: "entered";
  readonly pid: number;
  readonly enteredAt: number;
  readonly leftAt: number;
}

interface Starved {
  readonly kind: "starved";
  readonly pid: number;
  readonly reason: string;
}

function parseOutcome({ line }: { line: string }): Entered | Starved {
  const [kind, pid, ...rest] = line.trim().split(" ");
  if (kind === "entered") {
    return { enteredAt: Number(rest[0]), kind: "entered", leftAt: Number(rest[1]), pid: Number(pid) };
  }
  return { kind: "starved", pid: Number(pid), reason: rest.join(" ") };
}

/** Every pair of hold intervals that overlaps, as `pidA/pidB` — empty is the property. */
function overlaps({ entered }: { entered: readonly Entered[] }): readonly string[] {
  const found: string[] = [];
  for (const a of entered) {
    for (const b of entered) {
      if (a.pid < b.pid && a.enteredAt < b.leftAt && b.enteredAt < a.leftAt) {
        found.push(`${String(a.pid)}/${String(b.pid)}`);
      }
    }
  }
  return found;
}

/** Release the contenders at one instant against a lock left by a dead pid, and collect every outcome. */
async function race(): Promise<{ readonly outcomes: readonly (Entered | Starved)[]; readonly directory: string }> {
  const directory = mkdtempSync(join(tmpdir(), "pt-lock-race-"));
  fixtureDirs.push(directory);
  const lockPath = join(directory, "private-terms.tsv.lock");
  writeFileSync(lockPath, `${String(deadPid())} 0123456789ab\n`);
  const outcomesDir = join(directory, "outcomes");
  mkdirSync(outcomesDir);
  const startAt = Date.now() + BARRIER_LEAD_MS;
  const deadline = startAt + DEADLINE_AFTER_START_MS;
  const children = Array.from({ length: CONTENDERS }, (_, index) => {
    const outcomeFile = join(outcomesDir, `${String(index)}.txt`);
    const args = [CONTENDER, lockPath, outcomeFile, String(startAt), String(HOLD_MS), String(deadline)];
    return { child: spawn(TSX, args, { stdio: ["ignore", "ignore", "inherit"] }), outcomeFile };
  });
  try {
    await Promise.all(
      children.map(
        ({ child }) =>
          new Promise<void>((resolveExit, rejectExit) => {
            child.once("error", rejectExit);
            child.once("exit", (code) => {
              if (code === 0) {
                resolveExit();
              } else {
                rejectExit(new Error(`contender exited ${String(code)}`));
              }
            });
          }),
      ),
    );
  } finally {
    for (const { child } of children) {
      child.kill();
    }
  }
  const outcomes = children.map(({ outcomeFile }) => parseOutcome({ line: readFileSync(outcomeFile, "utf8") }));
  return { directory, outcomes };
}

describe("thirty-two contenders that each die holding the private-terms lock", () => {
  it("never hold it at the same time, and every one gets in", async () => {
    const { directory, outcomes } = await race();
    const entered = outcomes.filter((outcome): outcome is Entered => outcome.kind === "entered");
    expect(outcomes.filter((outcome) => outcome.kind === "starved")).toEqual([]);
    expect(entered).toHaveLength(CONTENDERS);
    expect(overlaps({ entered })).toEqual([]);
    // Every clear released its marker and every take removed its staged copy: only the last holder's lock remains.
    expect(readdirSync(directory).toSorted()).toStrictEqual(["outcomes", "private-terms.tsv.lock"]);
  });
});
