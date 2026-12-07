/**
 * The incident as a sweep over a real temp ledger, real temp run journals and a real temp board
 * (`../../../../../sessions/closeDoneCandidateHold.ts` carries it): a seat whose own run finished long ago, idle at its
 * prompt, while four other runs held from its worktree wait on the owner and the owner has just typed into it. The
 * fake cmux client is the only thing faked, and it records what it was asked to close.
 */
import { appendFileSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";

import { closeDoneWithClient } from "../../../../../cli/commands/session/closeDone.js";
import { appendRunEvent, runJournalPath } from "../../../../../handover/runStore.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { fakeClient } from "./closeDoneFakeCmux.js";
import {
  CLAUDE_IDLE,
  deps,
  home,
  openKeys,
  outcomesOf,
  removeFixtureDirs,
  run,
  SPAWNED_AT,
  spawnedRow,
  workspace,
  writeDoc,
} from "./closeDoneHarness.js";

afterEach(removeFixtureDirs);

const SEAT_SLUG = "a-seat-the-owner-talks-to";
const SEAT_DIR = `/w/.claude/worktrees/${SEAT_SLUG}`;
const HELD = ["acme-run-a", "acme-run-b", "acme-run-c", "acme-run-d"];

/** One run on the board, started and launched from `worktree`, waiting on the owner when `waiting`. */
function heldRun({
  fixture,
  slug,
  waiting,
  worktree,
}: {
  fixture: { readonly home: string; readonly handoverDir: string };
  slug: string;
  waiting: boolean;
  worktree: string | undefined;
}): void {
  const runsDir = stateHomePaths({ home: fixture.home }).runs;
  writeDoc({ handoverDir: fixture.handoverDir, lines: ["status: ready"], slug });
  appendRunEvent({ event: { atIso: SPAWNED_AT, branch: slug, docHash: "h", kind: "started" }, runsDir, slug });
  appendRunEvent({
    event: { atIso: SPAWNED_AT, host: "claude-code", kind: "launched", pid: 95_801, sessionId: "s-seat", worktree },
    runsDir,
    slug,
  });
  if (waiting) {
    appendRunEvent({ event: { atIso: SPAWNED_AT, kind: "question", question: "which role?" }, runsDir, slug });
  }
}

/** The seat: its row, its own finished run on the board, and its live idle workspace. */
function seat({ latestSubmittedAtIso }: { latestSubmittedAtIso?: string } = {}): {
  readonly fixture: ReturnType<typeof home>;
  readonly fake: ReturnType<typeof fakeClient>;
} {
  const fixture = home();
  spawnedRow({ cwd: SEAT_DIR, home: fixture.home, slug: SEAT_SLUG, workspaceRef: "workspace:1" });
  writeDoc({ handoverDir: fixture.handoverDir, lines: ["status: ready"], slug: SEAT_SLUG });
  run({ finished: true, home: fixture.home, slug: SEAT_SLUG });
  const fake = fakeClient({
    screens: { "id-1": CLAUDE_IDLE },
    workspaces: [workspace({ currentDirectory: SEAT_DIR, latestSubmittedAtIso })],
  });
  return { fake, fixture };
}

describe("closeDoneWithClient — a seat whose own run is done but which is not", () => {
  it("keeps the incident's seat on the four runs its worktree still holds, open and waiting alike, closing nothing", async () => {
    const { fake, fixture } = seat();
    HELD.forEach((slug, index) => {
      heldRun({ fixture, slug, waiting: index % 2 === 0, worktree: SEAT_DIR });
    });
    const outcomes = outcomesOf(await closeDoneWithClient({ deps: deps({ client: fake.client, fixture }) }));
    expect(outcomes.map((outcome) => outcome.item)).toEqual([
      expect.objectContaining({ heldSlugs: HELD, kind: "kept", reason: "holds-open-run" }),
    ]);
    expect(fake.closed).toEqual([]);
    expect(openKeys({ home: fixture.home })).toEqual([SEAT_SLUG]);
  });

  it("keeps a seat the owner typed into 22 minutes ago, after its run ended, closing nothing", async () => {
    const submitted = "2026-09-03T09:38:00.000Z";
    const { fake, fixture } = seat({ latestSubmittedAtIso: submitted });
    const outcomes = outcomesOf(await closeDoneWithClient({ deps: deps({ client: fake.client, fixture }) }));
    expect(outcomes.map((outcome) => outcome.item)).toEqual([
      expect.objectContaining({
        endedAtIso: "2026-09-03T09:00:00.000Z",
        latestSubmittedAtIso: submitted,
        reason: "worked-past-run-end",
      }),
    ]);
    expect(fake.closed).toEqual([]);
  });

  it("still closes the seat when the last submission came before its run ended and no open run names its worktree", async () => {
    const { fake, fixture } = seat({ latestSubmittedAtIso: "2026-09-03T08:30:00.000Z" });
    heldRun({ fixture, slug: "elsewhere-run", waiting: true, worktree: "/w/.claude/worktrees/elsewhere-run" });
    heldRun({ fixture, slug: "placeless-run", waiting: false, worktree: undefined });
    const outcomes = outcomesOf(await closeDoneWithClient({ deps: deps({ client: fake.client, fixture }) }));
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["closed"]);
    expect(fake.closed).toEqual(["id-1"]);
  });

  it("keeps the seat, naming the journal, when a board journal holds a line nothing can decode", async () => {
    const { fake, fixture } = seat();
    heldRun({ fixture, slug: "garbled-run", waiting: false, worktree: "/w/.claude/worktrees/garbled-run" });
    appendFileSync(
      runJournalPath({ runsDir: stateHomePaths({ home: fixture.home }).runs, slug: "garbled-run" }),
      "{not json\n",
    );
    const outcomes = outcomesOf(await closeDoneWithClient({ deps: deps({ client: fake.client, fixture }) }));
    expect(outcomes.map((outcome) => outcome.item)).toEqual([
      expect.objectContaining({ reason: "open-run-evidence-unreadable", unreadableSlugs: ["garbled-run"] }),
    ]);
    expect(fake.closed).toEqual([]);
  });

  it("keeps the seat once the owner rules it standing, though its run finished before the ruling", async () => {
    const { fake, fixture } = seat();
    appendRunEvent({
      event: {
        anchor: "talk:standing",
        atIso: "2026-09-03T09:30:00.000Z",
        decidedIso: "2026-09-03T09:30:00.000Z",
        kind: "ruling",
        ruling: "I'd like to keep talking to this one",
        standingSession: {},
      },
      runsDir: stateHomePaths({ home: fixture.home }).runs,
      slug: SEAT_SLUG,
    });
    const outcomes = outcomesOf(await closeDoneWithClient({ deps: deps({ client: fake.client, fixture }) }));
    expect(outcomes.map((outcome) => outcome.item)).toEqual([
      expect.objectContaining({ kind: "kept", reason: "standing-session" }),
    ]);
    expect(fake.closed).toEqual([]);
    expect(openKeys({ home: fixture.home })).toEqual([SEAT_SLUG]);
  });
});
