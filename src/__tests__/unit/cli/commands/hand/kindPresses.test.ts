/**
 * `recordAndReportKindPresses` — the one line each verb writes per press it honoured, and per problem met: a refusal
 * is named once, by its problem, never twice.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  recordAndReportKindPresses,
  recordKindPressesAndCheckStores,
} from "../../../../../cli/commands/hand/kindPresses.js";
import { type HandStep, MONITOR_WITNESS } from "../../../../../hand/step.js";
import { unwrap } from "../../../../../lib/result.js";
import { MonitorErrors } from "../../../../../monitor/errors.js";
import { handRuntimePaths } from "../../../../../stateRuntime.js";
import { memoryHandStatePorts, unavailableHandSingletonPorts } from "../../../../handSingletonStoresFixture.js";
import { FIXTURE_OUTAGE_REASON } from "../../../../singletonRegisterFixture.js";

const PRESSED = "2026-11-05T01:00:00.000Z";
/** The mute and hold registers, empty for every home this file mints. */
const PORTS = memoryHandStatePorts();

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "kind-press-lines-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** A card open under `id`. */
function card({ id, witness = MONITOR_WITNESS }: { id: string; witness?: string }): HandStep {
  return { id, postedBy: "monitor", postedIso: PRESSED, unblocks: "u", what: "w", witness };
}

/** Leave the press the note would: `<id>.<answer>`. */
function pressed({ id, answer }: { id: string; answer: string }): void {
  const dir = unwrap(handRuntimePaths({ home })).dismissDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${id}.${answer}`), `${PRESSED}\n`);
}

/** Run the report, collecting its lines. */
async function report({
  open,
}: {
  open: readonly HandStep[];
}): Promise<{ lines: readonly string[]; problems: number }> {
  const lines: string[] = [];
  const problems = await recordAndReportKindPresses({
    home,
    kindAnswers: PORTS,
    open,
    verb: "hand push",
    writeDiagnostic: (line) => lines.push(line),
  });
  return { lines, problems };
}

describe("recordAndReportKindPresses", () => {
  it("names a mute, with the command that reverses it", async () => {
    pressed({ answer: "mute-kind", id: "mon-chair-unpinned" });
    expect(await report({ open: [card({ id: "mon-chair-unpinned" })] })).toEqual({
      lines: [
        "hand push: muted chair-off-fable's note (pressed on mon-chair-unpinned) — its cards still post; `slopweaver hand mute remove chair-off-fable` reverses it",
      ],
      problems: 0,
    });
  });

  it("names a hold by the subject it waits on", async () => {
    pressed({ answer: "when-worse", id: "mon-fsev-97860.2" });
    expect(await report({ open: [card({ id: "mon-fsev-97860.2" })] })).toEqual({
      lines: ["hand push: mon-fsev-97860.2's note stays down until mon-fsev-97860 reads worse"],
      problems: 0,
    });
  });

  it("names a hold pressed on a card no longer open as moot", async () => {
    pressed({ answer: "when-worse", id: "mon-fsev-97860" });
    expect(await report({ open: [] })).toEqual({
      lines: ['hand push: "When it gets worse" on mon-fsev-97860 came to nothing: the card is no longer open'],
      problems: 0,
    });
  });

  it("names a refusal once, by its problem, and counts it", async () => {
    pressed({ answer: "when-worse", id: "mon-chair-unpinned" });
    const why = "no monitor declares what worse means for this card";
    expect(await report({ open: [card({ id: "mon-chair-unpinned" })] })).toEqual({
      lines: [`hand push: ${MonitorErrors.kindAnswerRefused({ subject: "mon-chair-unpinned", why }).message}`],
      problems: 1,
    });
  });
});

describe("recordKindPressesAndCheckStores", () => {
  it("counts a kind-answer register that will not answer as a problem, named, never as an empty register", async () => {
    const lines: string[] = [];
    const problems = await recordKindPressesAndCheckStores({
      home,
      kindAnswers: { ...PORTS, escalationHolds: unavailableHandSingletonPorts().escalationHolds },
      open: [],
      verb: "hand wake",
      writeDiagnostic: (line) => lines.push(line),
    });
    expect([
      problems,
      lines.length,
      lines[0]!.startsWith("hand wake: "),
      lines[0]!.includes(FIXTURE_OUTAGE_REASON),
    ]).toEqual([1, 1, true, true]);
  });

  it("counts nothing over two registers that read whole", async () => {
    const lines: string[] = [];
    const problems = await recordKindPressesAndCheckStores({
      home,
      kindAnswers: PORTS,
      open: [],
      verb: "hand wake",
      writeDiagnostic: (line) => lines.push(line),
    });
    expect([problems, lines]).toEqual([0, []]);
  });
});
