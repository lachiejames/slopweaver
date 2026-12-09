/**
 * `handover start` refuses a slug in the form reserved for fixtures (`src/handover/reservedRunSlug.ts`), while a
 * row already named that way — a home can hold one from before the reservation — still reads and finishes.
 *
 * Real filesystem fixtures throughout, a throwaway handovers and runs dir, per the zero-mock testing rule: the
 * assertion is what the journal on disk holds, never a call count.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { LessonsReader } from "../../../cli/commands/handover/lessonsGate.js";
import { finishRun, isContextError, runContext, startRun } from "../../../cli/commands/handover/lifecycle.js";
import type { DependencyDone } from "../../../cli/commands/handover/startGates.js";
import { homePageReachReaders } from "../../../cli/commands/handover/uncardedPageGate.js";
import { EXIT_OK, EXIT_USAGE } from "../../../cli/exitCodes.js";
import { runStateOf } from "../../../handover/ledger.js";
import { appendRunEvent, readRunJournal } from "../../../handover/runStore.js";
import { ok, unwrap } from "../../../lib/result.js";
import { fileHandRegister } from "../../handRegisterFixture.js";

/** The lesson gate reading a register that holds nothing for this run — a plain function passed in, not a mock. */
const NO_LESSONS_RECORDED: LessonsReader = () => Promise.resolve(ok([]));

/** The board composer reading no dependency as satisfied. */
const NO_DEPENDENCY_DONE: DependencyDone = () => false;

/** A slug in the reserved form, standing for a row a home already carried. */
const SLUG = "acme-legacy-rollout-run";

const WAIVER = 'probeWaiver: "a lifecycle fixture asserts the reserved-slug refusal, not a behaviour"';

const cleanups: (() => void)[] = [];

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => {
    cleanup();
  });
});

/** A throwaway home holding one ready doc under the reserved slug, and an empty runs dir beside it. */
function fixture(): { handoverDir: string; runsDir: string; home: string; journalPath: string } {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-reserved-slug-"));
  const handoverDir = join(home, "handovers");
  const runsDir = join(home, "runs");
  mkdirSync(handoverDir, { recursive: true });
  mkdirSync(runsDir, { recursive: true });
  writeFileSync(join(handoverDir, `${SLUG}.md`), `---\nslug: ${SLUG}\nstatus: ready\n${WAIVER}\n---\n# doc\n`);
  cleanups.push(() => {
    rmSync(home, { force: true, recursive: true });
  });
  return { handoverDir, home, journalPath: join(runsDir, `${SLUG}.jsonl`), runsDir };
}

/** Start the fixture's row, as `handover start` does. */
function start({
  handoverDir,
  home,
  runsDir,
  rerunAllowed,
}: {
  handoverDir: string;
  home: string;
  runsDir: string;
  rerunAllowed: boolean;
}): number {
  const context = runContext({ base: undefined, handoverDir, runsDir, seams: () => [], slug: SLUG });
  if (isContextError(context)) {
    throw new Error(`the fixture row did not resolve: ${context.message}`);
  }
  return startRun({
    all: [context.doc],
    branch: "work",
    context,
    dependencyDone: NO_DEPENDENCY_DONE,
    home,
    nowIso: "2026-11-29T05:00:00.000Z",
    rerunAllowed,
    runsDir,
    writer: undefined,
  });
}

describe("handover start refuses a run slug in the form reserved for fixtures", () => {
  it("opens no run for a never-started row, writing no journal", () => {
    const { handoverDir, home, journalPath, runsDir } = fixture();

    expect(start({ handoverDir, home, rerunAllowed: false, runsDir })).toBe(EXIT_USAGE);
    expect(existsSync(journalPath)).toBe(false);
  });

  it("opens no new cycle over a finished one, even with the rerun break-glass set, and leaves the journal as it was", () => {
    const { handoverDir, home, journalPath, runsDir } = fixture();
    appendRunEvent({
      event: { atIso: "2026-11-01T00:00:00.000Z", branch: "work", docHash: "abc", kind: "started" },
      runsDir,
      slug: SLUG,
    });
    appendRunEvent({
      event: { atIso: "2026-11-01T01:00:00.000Z", kind: "finished", residue: [] },
      runsDir,
      slug: SLUG,
    });
    const before = readFileSync(journalPath, "utf8");

    expect(start({ handoverDir, home, rerunAllowed: true, runsDir })).toBe(EXIT_USAGE);
    expect(readFileSync(journalPath, "utf8")).toBe(before);
  });
});

describe("a row already open under a reserved slug still reads and finishes", () => {
  it("resolves its open run and closes it with a finished line", async () => {
    const { handoverDir, home, runsDir } = fixture();
    appendRunEvent({
      event: { atIso: "2026-11-01T00:00:00.000Z", branch: "work", docHash: "abc", kind: "started" },
      runsDir,
      slug: SLUG,
    });
    const open = runContext({ base: undefined, handoverDir, runsDir, seams: () => [], slug: SLUG });
    if (isContextError(open)) {
      throw new Error(`the legacy row did not resolve: ${open.message}`);
    }
    expect(open.run.phase).toBe("open");

    const code = await finishRun({
      context: open,
      dryRun: false,
      forced: false,
      home,
      lessons: "none",
      mode: "refuse",
      nowIso: "2026-11-29T05:00:00.000Z",
      readLessons: NO_LESSONS_RECORDED,
      readPageReach: homePageReachReaders({ register: fileHandRegister() }),
      runsDir,
      structuralAllowed: false,
    });

    expect(code).toBe(EXIT_OK);
    expect(runStateOf({ events: unwrap(readRunJournal({ runsDir, slug: SLUG })).events }).phase).toBe("closed");
  });
});
