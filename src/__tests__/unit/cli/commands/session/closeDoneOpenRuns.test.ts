/**
 * The open-run index behind close-done's `holds-open-run` hold, over real temp journals: which open runs' writer stands
 * in a worktree, which journals keep the answer from being known, and that a sweep reads each journal once.
 */
import { appendFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  cachedJournalReader,
  type JournalRead,
  openRunsReader,
} from "../../../../../cli/commands/session/closeDoneOpenRuns.js";
import { type HandoverDoc, parseHandoverDoc } from "../../../../../handover/doc.js";
import { appendRunEvent, runJournalPath } from "../../../../../handover/runStore.js";

const AT = "2026-09-03T08:00:00.000Z";
const SEAT = "/w/.claude/worktrees/seat";
const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh runs directory, removed after the test. */
function runsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "open-runs-"));
  dirs.push(dir);
  return dir;
}

/** A board doc for one slug. */
function docFor({ slug }: { slug: string }): HandoverDoc {
  const text = ["---", `slug: ${slug}`, "summary: a thing", "status: ready", "---", "", "body"].join("\n");
  return parseHandoverDoc({ path: `/board/${slug}.md`, text });
}

/** A run started and launched from `worktree`, finished when `finished`. */
function journal({
  dir,
  finished,
  slug,
  worktree,
}: {
  dir: string;
  finished: boolean;
  slug: string;
  worktree: string | undefined;
}): void {
  appendRunEvent({ event: { atIso: AT, branch: slug, docHash: "h", kind: "started" }, runsDir: dir, slug });
  appendRunEvent({
    event: { atIso: AT, host: "claude-code", kind: "launched", pid: 1, sessionId: "s", worktree },
    runsDir: dir,
    slug,
  });
  if (finished) {
    appendRunEvent({ event: { atIso: AT, kind: "finished", residue: [] }, runsDir: dir, slug });
  }
}

describe("openRunsReader", () => {
  it("names the open runs whose writer stands in the worktree, never a finished one, one elsewhere or one placed nowhere", () => {
    const dir = runsDir();
    journal({ dir, finished: false, slug: "held-b", worktree: SEAT });
    journal({ dir, finished: false, slug: "held-a", worktree: SEAT });
    journal({ dir, finished: true, slug: "done", worktree: SEAT });
    journal({ dir, finished: false, slug: "elsewhere", worktree: "/w/.claude/worktrees/other" });
    journal({ dir, finished: false, slug: "nowhere", worktree: undefined });
    const docs = ["held-b", "held-a", "done", "elsewhere", "nowhere", "never-started"].map((slug) => docFor({ slug }));
    const lookup = openRunsReader({ docs, readJournal: cachedJournalReader({ runsDir: dir }) });
    expect(lookup({ worktree: SEAT })).toEqual({ kind: "known", slugs: ["held-b", "held-a"] });
    expect(lookup({ worktree: "/w/.claude/worktrees/third" })).toEqual({ kind: "known", slugs: [] });
  });

  it("answers unreadable for every worktree while one journal carries a line that does not decode", () => {
    const dir = runsDir();
    journal({ dir, finished: false, slug: "garbled", worktree: "/w/.claude/worktrees/other" });
    appendFileSync(runJournalPath({ runsDir: dir, slug: "garbled" }), "{not json\n");
    const lookup = openRunsReader({
      docs: [docFor({ slug: "garbled" })],
      readJournal: cachedJournalReader({ runsDir: dir }),
    });
    expect(lookup({ worktree: SEAT })).toEqual({ kind: "unreadable", slugs: ["garbled"] });
  });

  it("skips a doc whose slug no journal file can be named after, rather than reading it as unreadable", () => {
    const dir = runsDir();
    const unsafe = { ...docFor({ slug: "fine" }), slug: "has a space" };
    const lookup = openRunsReader({ docs: [unsafe], readJournal: cachedJournalReader({ runsDir: dir }) });
    expect(lookup({ worktree: SEAT })).toEqual({ kind: "known", slugs: [] });
  });

  it("reads no journal until asked, and each journal once however many seats ask", () => {
    const dir = runsDir();
    journal({ dir, finished: false, slug: "held", worktree: SEAT });
    const reads: string[] = [];
    const cached = cachedJournalReader({ runsDir: dir });
    const counting: JournalRead = ({ slug }) => {
      reads.push(slug);
      return cached({ slug });
    };
    const lookup = openRunsReader({ docs: [docFor({ slug: "held" })], readJournal: counting });
    expect(reads).toEqual([]);
    lookup({ worktree: SEAT });
    lookup({ worktree: "/w/.claude/worktrees/other" });
    expect(reads).toEqual(["held"]);
  });
});
