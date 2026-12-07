/**
 * `src/worktree/pruneChance.ts`: whether the prune log witnesses a whole pass between two threshold launches, and
 * whether a disk is unrelieved. The lines are the exact shapes `pruneTriggerLaunch.ts` and `pruneProgress.ts` write,
 * cut from the episode the module header measures.
 */
import { describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import {
  diskUnrelieved,
  type PruneChanceReading,
  parsePruneLogLine,
  pruneChanceFromLines,
} from "../../../worktree/pruneChance.js";

const T1 = "2026-12-07T02:11:14.109Z cause=threshold free=64.4GB launching: worktree prune --apply --if-idle";
const SCHEDULE = "2026-12-07T03:00:01.298Z cause=schedule launching: automation run-due --recipe worktree-prune";
const PASS_COMPLETE = 'prune-progress {"candidates":68,"owedAfter":56,"removed":12,"scanComplete":true}';
const PASS_PARTIAL = 'prune-progress {"candidates":30,"owedAfter":30,"removed":0,"scanComplete":false}';
const T2 = "2026-12-07T02:33:57.428Z cause=threshold free=65.4GB launching: worktree prune --apply --if-idle";
const KEPT = "  KEPT c3-image-check — git declined: its work could not be put on a remote, so nothing was removed";

/** 100 GB in KiB, one below and exactly on it. */
const FLOOR_GB = 100;
const AT_FLOOR_KIB = 97_656_250;

describe("parsePruneLogLine", () => {
  it("reads a threshold heading's instant and free figure", () => {
    expect(unwrap(parsePruneLogLine({ line: T1 }))).toStrictEqual({
      kind: "threshold-launch",
      launch: { freeGb: 64.4, observedIso: "2026-12-07T02:11:14.109Z" },
    });
  });

  it("reads a progress line's four fields", () => {
    expect(unwrap(parsePruneLogLine({ line: PASS_COMPLETE }))).toStrictEqual({
      kind: "progress",
      progress: { candidates: 68, owedAfter: 56, removed: 12, scanComplete: true },
    });
  });

  it("skips prose and a schedule heading", () => {
    expect(unwrap(parsePruneLogLine({ line: KEPT }))).toBe(undefined);
    expect(unwrap(parsePruneLogLine({ line: SCHEDULE }))).toBe(undefined);
  });

  it("names a heading that claims to be one and does not parse", () => {
    const line = "2026-12-07T02:11:14.109Z cause=threshold launching: worktree prune --apply --if-idle";
    expect(unwrapErr(parsePruneLogLine({ line })).code).toBe("MALFORMED_HEADING");
  });

  it("names a progress line whose document is not the four fields", () => {
    expect(unwrapErr(parsePruneLogLine({ line: 'prune-progress {"removed":"twelve"}' })).code).toBe(
      "MALFORMED_PROGRESS",
    );
    expect(unwrapErr(parsePruneLogLine({ line: "prune-progress {not json" })).code).toBe("MALFORMED_PROGRESS");
  });

  it("names a heading whose command, tail or free figure is not what the trigger writes as malformed", () => {
    const lines = [
      "2026-12-07T02:11:14.109Z cause=threshold free=64.4GB launching: x\u0000",
      "2026-12-07T02:11:14.109Z cause=threshold free=64.4GB launching: worktree prune --apply --if-idle trailing",
      "2026-12-07T02:11:14.109Z cause=schedule free=64.4GB launching: automation run-due --recipe worktree-prune",
      "2026-12-07T02:11:14Z cause=threshold free=64.4GB launching: worktree prune --apply --if-idle",
    ];

    expect(lines.map((line) => unwrapErr(parsePruneLogLine({ line })).code)).toStrictEqual([
      "MALFORMED_HEADING",
      "MALFORMED_HEADING",
      "MALFORMED_HEADING",
      "MALFORMED_HEADING",
    ]);
  });

  it("never witnesses off two junk-command headings — the second review's counterexample", () => {
    const before = "2026-12-07T02:11:14.109Z cause=threshold free=64.4GB launching: x\u0000";
    const after = "2026-12-07T02:33:57.428Z cause=threshold free=65.4GB launching: x\u0000";

    expect(pruneChanceFromLines({ lines: [before, PASS_COMPLETE, after] }).kind).toBe("unreadable");
  });

  it("names an interface line torn by a tab or a missing space as malformed, never prose", () => {
    const tabbed = 'prune-progress\t{"candidates":1,"owedAfter":0,"removed":1,"scanComplete":true}';
    const fused = 'prune-progress{"candidates":1,"owedAfter":0,"removed":1,"scanComplete":true}';
    const tabbedHeading = "2026-12-07T02:11:14.109Z\tcause=threshold free=64.4GB launching: worktree prune --apply";

    expect(unwrapErr(parsePruneLogLine({ line: tabbed })).code).toBe("MALFORMED_PROGRESS");
    expect(unwrapErr(parsePruneLogLine({ line: fused })).code).toBe("MALFORMED_PROGRESS");
    expect(unwrapErr(parsePruneLogLine({ line: tabbedHeading })).code).toBe("MALFORMED_HEADING");
  });
});

describe("pruneChanceFromLines", () => {
  it("witnesses a threshold launch, a whole pass, and a later launch, with the span between the launches", () => {
    expect(pruneChanceFromLines({ lines: [T1, KEPT, PASS_COMPLETE, SCHEDULE, T2] })).toStrictEqual({
      kind: "had-chance",
      witness: {
        after: { freeGb: 65.4, observedIso: "2026-12-07T02:33:57.428Z" },
        before: { freeGb: 64.4, observedIso: "2026-12-07T02:11:14.109Z" },
        pass: { candidates: 68, owedAfter: 56, removed: 12, scanComplete: true },
        spanSeconds: 1363,
      },
    });
  });

  it("takes the newest triple: the newest launch, the newest whole pass before it, the newest launch before that", () => {
    const newer = 'prune-progress {"candidates":30,"owedAfter":30,"removed":0,"scanComplete":true}';
    const t3 = "2026-12-07T04:05:48.637Z cause=threshold free=71.5GB launching: worktree prune --apply --if-idle";
    const reading = pruneChanceFromLines({ lines: [T1, PASS_COMPLETE, T2, newer, t3] });

    expect(reading).toStrictEqual({
      kind: "had-chance",
      witness: {
        after: { freeGb: 71.5, observedIso: "2026-12-07T04:05:48.637Z" },
        before: { freeGb: 65.4, observedIso: "2026-12-07T02:33:57.428Z" },
        pass: { candidates: 30, owedAfter: 30, removed: 0, scanComplete: true },
        spanSeconds: 5511,
      },
    });
  });

  it("does not count a pass whose scan was incomplete as a chance", () => {
    expect(pruneChanceFromLines({ lines: [T1, PASS_PARTIAL, T2] })).toStrictEqual({
      gap: "no-complete-pass",
      kind: "not-witnessed",
    });
  });

  it("names each missing part rather than calling the disk relieved", () => {
    expect(pruneChanceFromLines({ lines: [] })).toStrictEqual({ gap: "no-threshold-launch", kind: "not-witnessed" });
    expect(pruneChanceFromLines({ lines: [PASS_COMPLETE, T2] })).toStrictEqual({
      gap: "no-earlier-threshold-launch",
      kind: "not-witnessed",
    });
    expect(pruneChanceFromLines({ lines: [T1, PASS_COMPLETE] })).toStrictEqual({
      gap: "no-complete-pass",
      kind: "not-witnessed",
    });
  });

  it("reads an indented interface line as malformed, never prose — the third review's counterexample", () => {
    expect(pruneChanceFromLines({ lines: [T1, " prune-progress {not json", PASS_COMPLETE, T2] }).kind).toBe(
      "unreadable",
    );
    expect(unwrapErr(parsePruneLogLine({ line: ` ${T1}` })).code).toBe("MALFORMED_HEADING");
  });

  it("never witnesses past a torn progress line beside a whole triple — the review's counterexample", () => {
    expect(pruneChanceFromLines({ lines: [T1, "prune-progress\t{not json", PASS_COMPLETE, T2] })).toStrictEqual({
      kind: "unreadable",
      message: "a prune-progress line did not parse: prune-progress\t{not json",
    });
  });

  it("reads a log whose interface line is malformed as unreadable, naming it", () => {
    expect(pruneChanceFromLines({ lines: [T1, "prune-progress {not json", T2] })).toStrictEqual({
      kind: "unreadable",
      message: "a prune-progress line did not parse: prune-progress {not json",
    });
  });
});

describe("diskUnrelieved", () => {
  const witnessed = pruneChanceFromLines({ lines: [T1, PASS_COMPLETE, T2] });

  it("is true under the floor with a witnessed chance", () => {
    expect(diskUnrelieved({ availableKib: AT_FLOOR_KIB - 1, chance: witnessed, floorGb: FLOOR_GB })).toBe(true);
  });

  it("is false exactly at the floor, and at 266 GB free", () => {
    expect(diskUnrelieved({ availableKib: AT_FLOOR_KIB, chance: witnessed, floorGb: FLOOR_GB })).toBe(false);
    expect(diskUnrelieved({ availableKib: 259_765_625, chance: witnessed, floorGb: FLOOR_GB })).toBe(false);
  });

  it("is false under the floor with no witness, an unreadable log, or an unread volume", () => {
    const unwitnessed: PruneChanceReading = { gap: "no-complete-pass", kind: "not-witnessed" };
    const unreadable: PruneChanceReading = { kind: "unreadable", message: "EACCES" };
    expect(diskUnrelieved({ availableKib: 1, chance: unwitnessed, floorGb: FLOOR_GB })).toBe(false);
    expect(diskUnrelieved({ availableKib: 1, chance: unreadable, floorGb: FLOOR_GB })).toBe(false);
    expect(diskUnrelieved({ availableKib: undefined, chance: witnessed, floorGb: FLOOR_GB })).toBe(false);
  });
});
