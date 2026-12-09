/**
 * The two RETIRED kind-answer directories — note mutes and escalation holds — as each register's one-time import reads
 * them: FAIL CLOSED, so a torn, irregular or mismatched record is named as unreadable by key (and the import keeps it
 * suppressive) rather than silently dropped.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { MonitorErrors } from "../../../monitor/errors.js";
import { readEscalationHolds } from "../../../monitor/escalationHolds.js";
import { readNoteMutes } from "../../../monitor/noteMutes.js";
import { stateHomePaths } from "../../../stateHome.js";

const PRESSED = "2026-11-05T01:00:00.000Z";

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kind-stores-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The retired mute directory, created. */
function muteDir(): string {
  const dir = stateHomePaths({ home }).handNoteMutesDir;
  mkdirSync(dir, { recursive: true });
  return dir;
}

describe("the retired note-mute directory", () => {
  it("reads a mute pressed on a note back", () => {
    const mute = {
      from: { kind: "note", stepId: "mon-chair-unpinned" },
      monitorId: "chair-off-fable",
      mutedIso: PRESSED,
    } as const;
    writeFileSync(join(muteDir(), "chair-off-fable.json"), `${JSON.stringify(mute)}\n`);
    expect(readNoteMutes({ home })).toEqual({ problems: [], records: [mute], unreadable: [] });
  });

  it("reads an absent directory as no mutes", () => {
    expect(readNoteMutes({ home })).toEqual({ problems: [], records: [], unreadable: [] });
  });

  it("names a torn record unreadable", () => {
    const path = join(muteDir(), "chair-off-fable.json");
    writeFileSync(path, "{not json");
    const read = readNoteMutes({ home });
    expect([read.records, read.unreadable, read.problems.map((problem) => problem.path)]).toEqual([
      [],
      ["chair-off-fable"],
      [path],
    ]);
  });

  it("names a DIRECTORY standing at a record path unreadable", () => {
    mkdirSync(join(muteDir(), "chair-off-fable.json", "inside"), { recursive: true });
    expect(readNoteMutes({ home }).unreadable).toEqual(["chair-off-fable"]);
  });

  it("names a DANGLING symlink standing at a record path unreadable", () => {
    symlinkSync(join(home, "nowhere"), join(muteDir(), "chair-off-fable.json"));
    expect(readNoteMutes({ home }).unreadable).toEqual(["chair-off-fable"]);
  });

  it("lists a FIFO at a record path unread rather than hanging", () => {
    const path = join(muteDir(), "chair-off-fable.json");
    execFileSync("mkfifo", [path]);
    expect(readNoteMutes({ home })).toEqual({
      problems: [MonitorErrors.kindAnswerStore({ cause: "the record is no regular file", path })],
      records: [],
      unreadable: ["chair-off-fable"],
    });
  });

  it("lists a record whose suffix is upper-cased, which a case-insensitive volume read as standing", () => {
    writeFileSync(join(muteDir(), "chair-off-fable.JSON"), "{torn");
    expect(readNoteMutes({ home }).unreadable).toEqual(["chair-off-fable"]);
  });

  it("lists an upper-cased record under the lower-case key every verb accepts", () => {
    writeFileSync(join(muteDir(), "CHAIR-OFF-FABLE.json"), "{torn");
    expect(readNoteMutes({ home }).unreadable).toEqual(["chair-off-fable"]);
  });

  it("reads a record file named for no kind as no record", () => {
    mkdirSync(join(muteDir(), "chair-off-fable x.json"), { recursive: true });
    expect(readNoteMutes({ home })).toEqual({ problems: [], records: [], unreadable: [] });
  });

  it("names a directory that lists but cannot be searched, never reading it as empty", () => {
    const dir = muteDir();
    // Readable, never searchable: the listing answers empty while every record under it stays unread.
    chmodSync(dir, 0o400);
    try {
      const read = readNoteMutes({ home });
      expect([read.records, read.problems.map((problem) => problem.path)]).toEqual([[], [dir]]);
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it("refuses a record naming a kind other than its file's, applying it to neither", () => {
    const path = join(muteDir(), "chair-off-fable.json");
    writeFileSync(
      path,
      JSON.stringify({ from: { kind: "command" }, monitorId: "fseventsd-bloated", mutedIso: PRESSED }),
    );
    expect(readNoteMutes({ home })).toEqual({
      problems: [
        MonitorErrors.kindAnswerStore({
          cause: "the record names fseventsd-bloated, not its file's chair-off-fable",
          path,
        }),
      ],
      records: [],
      unreadable: ["chair-off-fable"],
    });
  });
});

describe("the retired escalation-hold directory", () => {
  const hold = {
    base: "mon-fsev-97860",
    monitorId: "fseventsd-bloated",
    pressedIso: PRESSED,
    state: { baseline: 3_000_000_000, kind: "holding", measuredIso: PRESSED },
    stepId: "mon-fsev-97860.2",
  } as const;

  /** The retired hold directory, created. */
  function holdDir(): string {
    const dir = stateHomePaths({ home }).handEscalationHoldsDir;
    mkdirSync(dir, { recursive: true });
    return dir;
  }

  it("reads a holding hold keyed by the occurrence base", () => {
    writeFileSync(join(holdDir(), "mon-fsev-97860.json"), JSON.stringify(hold));
    expect(readEscalationHolds({ home })).toEqual({ problems: [], records: [hold], unreadable: [] });
  });

  it("reads a pending hold, which carries no number yet", () => {
    const pending = { ...hold, state: { kind: "pending" } } as const;
    writeFileSync(join(holdDir(), "mon-fsev-97860.json"), JSON.stringify(pending));
    expect(readEscalationHolds({ home }).records).toEqual([pending]);
  });

  it("names a torn hold unreadable", () => {
    writeFileSync(join(holdDir(), "mon-fsev-97860.json"), "");
    expect(readEscalationHolds({ home }).unreadable).toEqual(["mon-fsev-97860"]);
  });
});
