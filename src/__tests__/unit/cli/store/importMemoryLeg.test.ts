/**
 * The `memory` leg of `store import-fleet`, run dry over a real temp home: it reads the two memory directories and
 * nothing else — never `talk/`, never a boot file — plans the auto-memory mirror, and between it and the `authored`
 * leg every authored file is projected exactly once.
 */
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { runAuthoredLeg } from "../../../../cli/commands/store/importAuthoredLeg.js";
import { FLEET_LEGS } from "../../../../cli/commands/store/importFleetUsage.js";
import { HOME_ROOTED_LEGS } from "../../../../cli/commands/store/importHomeRootedLegs.js";
import { runMemoryLeg } from "../../../../cli/commands/store/importMemoryLeg.js";
import { listAuthoredFiles } from "../../../../store/fleet/authoredFiles.js";
import { FleetImportErrors } from "../../../../store/fleet/errors.js";

const homes: string[] = [];

afterEach(() => {
  for (const dir of homes.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A throwaway state home. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "memory-leg-"));
  homes.push(home);
  return home;
}

/** Write one file under the home, making its directory. */
function put({ home, path, bytes }: { home: string; path: string; bytes: Buffer }): void {
  const full = join(home, path);
  mkdirSync(join(full, ".."), { recursive: true });
  writeFileSync(full, bytes);
}

/** A home holding one file of each kind the split has to keep apart. */
function mixedHome(): string {
  const home = freshHome();
  put({ bytes: Buffer.from("- [a](a.md)\n"), home, path: "claude-memory/-u-repo/MEMORY.md" });
  put({ bytes: Buffer.from("a memory\n"), home, path: "claude-memory/-u-repo/a.md" });
  put({ bytes: Buffer.from("pruned\n"), home, path: "memory-deindexed-13sep/a.md" });
  put({ bytes: Buffer.from("a brief\n"), home, path: "briefs/a.md" });
  put({ bytes: Buffer.from("{}\n"), home, path: "talk/calls/a.json" });
  put({ bytes: Buffer.from("{}\n"), home, path: "plans.json" });
  return home;
}

describe("runMemoryLeg, dry", () => {
  it("projects the two memory directories alone and runs no retention", async () => {
    const home = mixedHome();

    const outcome = await runMemoryLeg({ client: undefined, home });

    expect(outcome).toEqual({
      absentSource: undefined,
      leg: "memory",
      notes: [
        "2 memory director(ies), 28 byte(s) read",
        "0 binary file(s) scanned as raw bytes, 0 of them git bundles also scanned object by object — a secret inside an image's compressed data is not seen",
      ],
      projected: 3,
      refused: [],
      unreadableLines: 0,
      written: 0,
    });
  });

  it("refuses a memory file carrying a credential by name", async () => {
    const home = freshHome();
    put({ bytes: Buffer.from(`export T=ghp_${"a".repeat(36)}\n`), home, path: "claude-memory/-u-repo/leak.md" });

    const outcome = await runMemoryLeg({ client: undefined, home });

    expect(outcome.projected).toBe(0);
    expect(outcome.refused).toEqual([
      FleetImportErrors.unstorableAuthoredFile({
        path: "claude-memory/-u-repo/leak.md",
        reason: "line 1 trips the github-oauth-token secret class, and the store's dump leaves this machine",
      }),
    ]);
  });

  it("plans the auto-memory mirror without writing it, and names the corpus it would carry", async () => {
    const home = freshHome();
    const projects = freshHome();
    const still = new Date("2026-09-01T00:00:00.000Z");
    put({ bytes: Buffer.from("- [a](a.md)\n"), home: projects, path: "-u-repo/memory/MEMORY.md" });
    utimesSync(join(projects, "-u-repo/memory/MEMORY.md"), still, still);

    const outcome = await runMemoryLeg({
      claudeProjects: projects,
      client: undefined,
      home,
      now: still.getTime() + 3_600_000,
    });

    expect(outcome.refused).toEqual([]);
    expect(outcome.notes).toContain(
      "1 Claude auto-memory corpus(es) mirrored into claude-memory: 1 file(s) would be written, 0 would be removed, 0 replaced version(s) would be kept in an attic",
    );
    expect(existsSync(join(home, "claude-memory"))).toBe(false);
  });
});

describe("the memory walk and talk/", () => {
  it("never enters talk/: a talk/ nobody can read is unreadable to the authored walk and unseen by the memory walk", () => {
    const home = mixedHome();
    const talk = join(home, "talk");
    chmodSync(talk, 0o000);
    try {
      const memory = listAuthoredFiles({ home, selection: "memory" });
      const authored = listAuthoredFiles({ home, selection: "not-memory" });

      expect(memory.unreadable).toEqual([]);
      expect(memory.directories).toEqual(["claude-memory", "memory-deindexed-13sep"]);
      expect(memory.files.some((path) => path.startsWith(`${talk}/`))).toBe(false);
      expect(authored.unreadable.map((entry) => entry.locator)).toEqual([talk]);
    } finally {
      chmodSync(talk, 0o700);
    }
  });
});

describe("a run of every leg", () => {
  it("projects each memory file exactly once, through the memory leg, and every other file through authored", async () => {
    const home = mixedHome();
    const every = listAuthoredFiles({ home });
    const memory = listAuthoredFiles({ home, selection: "memory" });
    const authored = listAuthoredFiles({ home, selection: "not-memory" });

    expect(every.files.length).toBe(6);
    expect([...memory.files, ...authored.files].toSorted()).toEqual([...every.files].toSorted());
    expect(memory.files.filter((path) => authored.files.includes(path))).toEqual([]);

    const legs = FLEET_LEGS.filter((leg) => leg === "memory" || leg === "authored");
    const outcomes = await Promise.all(legs.map((leg) => HOME_ROOTED_LEGS[leg]!({ client: undefined, home })));

    expect(outcomes.map((outcome) => [outcome.leg, outcome.projected])).toEqual([
      ["memory", 3],
      ["authored", 3],
    ]);
    expect((await runAuthoredLeg({ client: undefined, home })).projected).toBe(3);
  });
});
