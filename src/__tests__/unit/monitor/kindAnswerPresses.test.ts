/**
 * `recordKindAnswerPresses` — each press the note left becomes a mute or a pending hold in its register, and only then is
 * its marker removed. A mute stands even after its card settled; a hold on a card no longer open is moot; every refusal
 * is reported and consumed, so a press this lane never honours cannot hold a note down forever; a register that will
 * not answer keeps the marker.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { type HandStep, MONITOR_WITNESS } from "../../../hand/step.js";
import { unwrap } from "../../../lib/result.js";
import { MonitorErrors } from "../../../monitor/errors.js";
import { recordKindAnswerPresses } from "../../../monitor/kindAnswerPresses.js";
import { stateHomePaths } from "../../../stateHome.js";
import { handRuntimePaths } from "../../../stateRuntime.js";
import { memoryHandStatePorts, unavailableHandSingletonPorts } from "../../handSingletonStoresFixture.js";

const PRESSED = "2026-11-05T01:00:00.000Z";
/** The mute and hold registers, empty for every home this file mints. */
const PORTS = memoryHandStatePorts();

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kind-presses-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** A monitor card open under `id`. */
function card({ id, witness = MONITOR_WITNESS }: { id: string; witness?: string }): HandStep {
  return { id, postedBy: "monitor", postedIso: PRESSED, unblocks: "u", what: "w", witness };
}

/** Leave the press the note would: `<id>.<answer>` stamped with `stamp`. */
function pressed({ id, answer, stamp = PRESSED }: { id: string; answer: string; stamp?: string }): string {
  const dir = unwrap(handRuntimePaths({ home })).dismissDir;
  mkdirSync(dir, { recursive: true });
  const path = join(dir, `${id}.${answer}`);
  writeFileSync(path, `${stamp}\n`);
  return path;
}

/** Record the waiting presses against this file's registers. */
async function record({ open }: { open: readonly HandStep[] }): ReturnType<typeof recordKindAnswerPresses> {
  return recordKindAnswerPresses({ home, kindAnswers: PORTS, open });
}

/** Whether the mutes register holds one kind. */
async function muted({ monitorId }: { monitorId: string }): Promise<boolean> {
  return unwrap(await PORTS.noteMutes.stands({ home, key: monitorId }));
}

describe("recordKindAnswerPresses", () => {
  it("records Never for this kind as a mute of the card's monitor, and removes the marker", async () => {
    const marker = pressed({ answer: "mute-kind", id: "mon-chair-unpinned" });
    const report = await record({ open: [card({ id: "mon-chair-unpinned" })] });
    expect(report).toEqual({
      outcomes: [{ kind: "muted", monitorId: "chair-off-fable", stepId: "mon-chair-unpinned" }],
      problems: [],
    });
    expect(unwrap(await PORTS.noteMutes.read({ home })).records).toEqual([
      { from: { kind: "note", stepId: "mon-chair-unpinned" }, monitorId: "chair-off-fable", mutedIso: PRESSED },
    ]);
    expect(existsSync(marker)).toBe(false);
  });

  it("keeps a mute pressed on a card that settled since — a mute is about the kind", async () => {
    pressed({ answer: "mute-kind", id: "mon-chair-unpinned" });
    const report = await record({ open: [] });
    expect(report.outcomes).toEqual([{ kind: "muted", monitorId: "chair-off-fable", stepId: "mon-chair-unpinned" }]);
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(true);
  });

  it("refuses a mute on an open step that is no monitor's card, and consumes the press", async () => {
    const marker = pressed({ answer: "mute-kind", id: "mon-chair-unpinned" });
    const report = await record({
      open: [card({ id: "mon-chair-unpinned", witness: "slopweaver hand done mon-chair-unpinned" })],
    });
    const why = "the step is no monitor's card, so it names no kind to mute";
    expect(report).toEqual({
      outcomes: [{ kind: "refused", stepId: "mon-chair-unpinned", why }],
      problems: [MonitorErrors.kindAnswerRefused({ subject: "mon-chair-unpinned", why })],
    });
    expect(await muted({ monitorId: "chair-off-fable" })).toBe(false);
    expect(existsSync(marker)).toBe(false);
  });

  it("refuses to mute a notice kind", async () => {
    pressed({ answer: "mute-kind", id: "mon-repairing-abc" });
    const report = await record({ open: [card({ id: "mon-repairing-abc" })] });
    expect(report.outcomes).toEqual([
      {
        kind: "refused",
        stepId: "mon-repairing-abc",
        why: "recipe-repairing is a notice, whose note is its only delivery — it is never muted",
      },
    ]);
    expect(await muted({ monitorId: "recipe-repairing" })).toBe(false);
  });

  it("refuses a press whose stamp is no instant", async () => {
    pressed({ answer: "mute-kind", id: "mon-chair-unpinned", stamp: "" });
    const report = await record({ open: [card({ id: "mon-chair-unpinned" })] });
    expect(report.outcomes).toEqual([
      { kind: "refused", stepId: "mon-chair-unpinned", why: "the press carries no instant this lane can read" },
    ]);
  });

  it("records When it gets worse as a pending hold keyed by the occurrence base", async () => {
    pressed({ answer: "when-worse", id: "mon-fsev-97860.2" });
    const report = await record({ open: [card({ id: "mon-fsev-97860.2" })] });
    expect(report).toEqual({
      outcomes: [{ base: "mon-fsev-97860", kind: "held", stepId: "mon-fsev-97860.2" }],
      problems: [],
    });
    expect(unwrap(await PORTS.escalationHolds.read({ home })).records).toEqual([
      {
        base: "mon-fsev-97860",
        monitorId: "fseventsd-bloated",
        pressedIso: PRESSED,
        state: { kind: "pending" },
        stepId: "mon-fsev-97860.2",
      },
    ]);
  });

  it("reads a hold pressed on a card no longer open as moot — its subject is gone — and holds nothing", async () => {
    pressed({ answer: "when-worse", id: "mon-fsev-97860" });
    const report = await record({ open: [] });
    expect(report).toEqual({
      outcomes: [{ kind: "moot", stepId: "mon-fsev-97860", why: "the card is no longer open" }],
      problems: [],
    });
    expect(unwrap(await PORTS.escalationHolds.read({ home })).records).toEqual([]);
  });

  it("refuses a hold on a monitor that declares no worse", async () => {
    pressed({ answer: "when-worse", id: "mon-chair-unpinned" });
    const report = await record({ open: [card({ id: "mon-chair-unpinned" })] });
    expect(report.outcomes).toEqual([
      { kind: "refused", stepId: "mon-chair-unpinned", why: "no monitor declares what worse means for this card" },
    ]);
  });

  it("keeps the marker when the register will not answer, so a later pass records the press", async () => {
    const marker = pressed({ answer: "mute-kind", id: "mon-chair-unpinned" });
    const report = await recordKindAnswerPresses({
      home,
      kindAnswers: { ...PORTS, noteMutes: unavailableHandSingletonPorts().noteMutes },
      open: [card({ id: "mon-chair-unpinned" })],
    });
    expect(report.outcomes).toEqual([]);
    expect(report.problems.map((problem) => problem.code)).toEqual(["MONITOR_REGISTER_UNAVAILABLE"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("keeps the marker when the register's one-time import is refused, so the press waits for the store", async () => {
    const marker = pressed({ answer: "mute-kind", id: "mon-chair-unpinned" });
    // A FILE where the retired mutes directory belongs: the import cannot list it, so the row is never created.
    mkdirSync(stateHomePaths({ home }).handSteps, { recursive: true });
    writeFileSync(stateHomePaths({ home }).handNoteMutesDir, "");
    const report = await record({ open: [card({ id: "mon-chair-unpinned" })] });
    expect(report.outcomes).toEqual([]);
    expect(report.problems.map((problem) => problem.code)).toEqual(["KIND_ANSWER_STORE"]);
    expect(existsSync(marker)).toBe(true);
  });

  it("keeps a press whose file will not READ, never refusing the owner's answer away", async () => {
    const marker = pressed({ answer: "mute-kind", id: "mon-chair-unpinned" });
    chmodSync(marker, 0o000);
    try {
      const report = await record({ open: [card({ id: "mon-chair-unpinned" })] });
      expect(report.outcomes).toEqual([]);
      expect(report.problems.map((problem) => problem.code)).toEqual(["KIND_ANSWER_STORE"]);
      expect(existsSync(marker)).toBe(true);
    } finally {
      chmodSync(marker, 0o600);
    }
  });

  it("keeps a press that is a FIFO, unread, rather than hanging on it", async () => {
    const dir = unwrap(handRuntimePaths({ home })).dismissDir;
    mkdirSync(dir, { recursive: true });
    const marker = join(dir, "mon-chair-unpinned.mute-kind");
    execFileSync("mkfifo", [marker]);
    const report = await record({ open: [card({ id: "mon-chair-unpinned" })] });
    expect(report.outcomes).toEqual([]);
    expect(report.problems).toEqual([
      MonitorErrors.kindAnswerStore({ cause: "the press would not read: the press is no regular file", path: marker }),
    ]);
    expect(existsSync(marker)).toBe(true);
  });

  it("leaves every other marker in the directory alone", async () => {
    pressed({ answer: "done", id: "gcloud-signin" });
    expect(await record({ open: [] })).toEqual({ outcomes: [], problems: [] });
    expect(readdirSync(unwrap(handRuntimePaths({ home })).dismissDir)).toEqual(["gcloud-signin.done"]);
  });
});
