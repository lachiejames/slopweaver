/**
 * The two kind answers — note mutes and escalation holds — as their registers keep them, and the RETIRED directories
 * each register's one-time import reads. FAIL CLOSED throughout: a torn, irregular or mismatched retired record is
 * named as unreadable by key, imported as an entry that still STANDS, and removable by the key it is listed under;
 * a record round-trips through the register and its forget says whether one stood.
 *
 * deleted-with-code: recordNoteMute, forgetNoteMute, kindMuted, noteMuteDir, recordEscalationHold, forgetEscalationHold, escalationHeld, escalationDir
 * — the file writers these cases once drove are gone; nothing writes the retired directories any more, so the cases
 * that proved a write's mode or an unwritable directory's refusal left with them.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { MonitorErrors } from "../../../monitor/errors.js";
import { readEscalationHolds } from "../../../monitor/escalationHolds.js";
import { ESCALATION_HOLD_ANSWERS, NOTE_MUTE_ANSWERS } from "../../../monitor/kindAnswerStore.js";
import { readNoteMutes } from "../../../monitor/noteMutes.js";
import { stateHomePaths } from "../../../stateHome.js";
import { memoryKindAnswerStorePort } from "../../handSingletonStoresFixture.js";

const PRESSED = "2026-11-05T01:00:00.000Z";
/** The mutes and holds registers, each over this file's own in-memory row per home. */
const MUTES = memoryKindAnswerStorePort({ domain: NOTE_MUTE_ANSWERS });
const HOLDS = memoryKindAnswerStorePort({ domain: ESCALATION_HOLD_ANSWERS });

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

/** Whether the mutes register holds one kind, imported or recorded. */
async function muted({ monitorId }: { monitorId: string }): Promise<boolean> {
  return unwrap(await MUTES.stands({ home, key: monitorId }));
}

describe("the note-mute register", () => {
  it("round-trips a mute pressed on a note, and reads the kind muted until it is removed", async () => {
    const mute = {
      from: { kind: "note", stepId: "mon-chair-unpinned" },
      monitorId: "chair-off-fable",
      mutedIso: PRESSED,
    } as const;
    unwrap(await MUTES.record({ home, key: mute.monitorId, value: mute }));
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(true);
    expect(await muted({ monitorId: "fseventsd-bloated" })).toBe(false);
    expect(unwrap(await MUTES.read({ home }))).toEqual({ problems: [], records: [mute], unreadable: [] });
    expect(unwrap(await MUTES.forget({ home, key: "chair-off-fable" }))).toBe(true);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(false);
    expect(unwrap(await MUTES.forget({ home, key: "chair-off-fable" }))).toBe(false);
  });

  it("reads an absent register as no mutes", async () => {
    expect(unwrap(await MUTES.read({ home }))).toEqual({ problems: [], records: [], unreadable: [] });
  });
});

describe("the retired note-mute directory", () => {
  it("reads a mute pressed on a note back, and the import keeps it", async () => {
    const mute = {
      from: { kind: "note", stepId: "mon-chair-unpinned" },
      monitorId: "chair-off-fable",
      mutedIso: PRESSED,
    } as const;
    writeFileSync(join(muteDir(), "chair-off-fable.json"), `${JSON.stringify(mute)}\n`);
    expect(readNoteMutes({ home })).toEqual({ problems: [], records: [mute], unreadable: [] });
    expect(unwrap(await MUTES.read({ home })).records).toEqual([mute]);
  });

  it("reads an absent directory as no mutes", () => {
    expect(readNoteMutes({ home })).toEqual({ problems: [], records: [], unreadable: [] });
  });

  it("keeps a torn record's kind muted through the import, and names it unreadable", async () => {
    const path = join(muteDir(), "chair-off-fable.json");
    writeFileSync(path, "{not json");
    const read = readNoteMutes({ home });
    expect(read.records).toEqual([]);
    expect(read.unreadable).toEqual(["chair-off-fable"]);
    expect(read.problems.map((problem) => problem.path)).toEqual([path]);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(true);
    expect(unwrap(await MUTES.read({ home })).unreadable).toEqual(["chair-off-fable"]);
  });

  it("keeps a kind muted while a DIRECTORY stood at its record path, and the remove the list prints takes it", async () => {
    mkdirSync(join(muteDir(), "chair-off-fable.json", "inside"), { recursive: true });
    expect(readNoteMutes({ home }).unreadable).toEqual(["chair-off-fable"]);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(true);
    expect(unwrap(await MUTES.forget({ home, key: "chair-off-fable" }))).toBe(true);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(false);
  });

  it("keeps a kind muted while a DANGLING symlink stood at its record path, and forgetting it says it stood", async () => {
    symlinkSync(join(home, "nowhere"), join(muteDir(), "chair-off-fable.json"));
    expect(readNoteMutes({ home }).unreadable).toEqual(["chair-off-fable"]);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(true);
    expect(unwrap(await MUTES.forget({ home, key: "chair-off-fable" }))).toBe(true);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(false);
  });

  it("keeps a kind muted while a FIFO stood at its record path, and lists it unread rather than hanging", async () => {
    const path = join(muteDir(), "chair-off-fable.json");
    execFileSync("mkfifo", [path]);
    expect(readNoteMutes({ home })).toEqual({
      problems: [MonitorErrors.kindAnswerStore({ cause: "the record is no regular file", path })],
      records: [],
      unreadable: ["chair-off-fable"],
    });
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(true);
    expect(unwrap(await MUTES.forget({ home, key: "chair-off-fable" }))).toBe(true);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(false);
  });

  it("lists a record whose suffix is upper-cased, which a case-insensitive volume read as standing", async () => {
    writeFileSync(join(muteDir(), "chair-off-fable.JSON"), "{torn");
    expect(readNoteMutes({ home }).unreadable).toEqual(["chair-off-fable"]);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(true);
  });

  it("lists an upper-cased record under the lower-case key every verb accepts", async () => {
    writeFileSync(join(muteDir(), "CHAIR-OFF-FABLE.json"), "{torn");
    expect(readNoteMutes({ home }).unreadable).toEqual(["chair-off-fable"]);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(true);
  });

  it("reads a record file named for no kind as no record, keeping nothing down", async () => {
    mkdirSync(join(muteDir(), "chair-off-fable x.json"), { recursive: true });
    expect(readNoteMutes({ home })).toEqual({ problems: [], records: [], unreadable: [] });
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(false);
  });

  it("names a directory that lists but cannot be searched, and refuses the import rather than reading it empty", async () => {
    const dir = muteDir();
    // Readable, never searchable: the listing answers empty while every record under it stays unread.
    chmodSync(dir, 0o400);
    try {
      const read = readNoteMutes({ home });
      expect(read.records).toEqual([]);
      expect(read.problems.map((problem) => problem.path)).toEqual([dir]);
      const imported = unwrapErr(await MUTES.stands({ home, key: "chair-off-fable" }));
      expect(imported.code).toBe("KIND_ANSWER_STORE");
      expect(imported.message).toContain(dir);
    } finally {
      chmodSync(dir, 0o700);
    }
  });

  it("refuses a record naming a kind other than its file's, applying it to neither", async () => {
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
    expect(await muted({ monitorId: "fseventsd-bloated" })).toBe(false);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(true);
  });
});

describe("escalation holds", () => {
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

  /** Whether the holds register holds one subject. */
  async function held({ base }: { base: string }): Promise<boolean> {
    return unwrap(await HOLDS.stands({ home, key: base }));
  }

  it("round-trips a holding hold keyed by the occurrence base through the register, and forgets it", async () => {
    unwrap(await HOLDS.record({ home, key: hold.base, value: hold }));
    expect(await held({ base: "mon-fsev-97860" })).toBe(true);
    expect(unwrap(await HOLDS.read({ home }))).toEqual({ problems: [], records: [hold], unreadable: [] });
    expect(unwrap(await HOLDS.forget({ home, key: "mon-fsev-97860" }))).toBe(true);
    expect(await held({ base: "mon-fsev-97860" })).toBe(false);
  });

  it("round-trips a pending hold, which carries no number yet", async () => {
    const pending = { ...hold, state: { kind: "pending" } } as const;
    unwrap(await HOLDS.record({ home, key: pending.base, value: pending }));
    expect(unwrap(await HOLDS.read({ home })).records).toEqual([pending]);
  });

  it("reads a retired holding hold keyed by the occurrence base, and the import keeps it", async () => {
    writeFileSync(join(holdDir(), "mon-fsev-97860.json"), JSON.stringify(hold));
    expect(readEscalationHolds({ home })).toEqual({ problems: [], records: [hold], unreadable: [] });
    expect(await held({ base: "mon-fsev-97860" })).toBe(true);
  });

  it("reads a retired pending hold, which carries no number yet", () => {
    const pending = { ...hold, state: { kind: "pending" } } as const;
    writeFileSync(join(holdDir(), "mon-fsev-97860.json"), JSON.stringify(pending));
    expect(readEscalationHolds({ home }).records).toEqual([pending]);
  });

  it("keeps a torn retired hold's note down through the import, and names it unreadable", async () => {
    writeFileSync(join(holdDir(), "mon-fsev-97860.json"), "");
    expect(readEscalationHolds({ home }).unreadable).toEqual(["mon-fsev-97860"]);
    expect(await held({ base: "mon-fsev-97860" })).toBe(true);
    expect(unwrap(await HOLDS.read({ home })).unreadable).toEqual(["mon-fsev-97860"]);
  });
});
