/**
 * Rapid triage in the menu bar: the report is parsed exactly, the countdown reads as you would say it, the menu offers
 * only what the pass can do now, and a note's press is taken only when it is one and fresh. The notes' file and inbox
 * sit exactly where the CLI's `src/stateRuntime.ts` names them, which a real home in a scratch directory proves.
 */
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import type { Result } from "neverthrow";
import { afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  parseTriageClockReport,
  parseTriageCommand,
  TRIAGE_OFF,
  triageCommandFile,
  triageMenuItems,
  triageProjectionText,
  triageTicking,
  triageTitle,
} from "../../src/triageClock";
import { triageHomeKeyOf, triagePathsOf } from "../../src/triageRuntime";

const RUNNING = { deadlineMs: 1_120_000, on: true, phase: "running" } as const;
const PRESS = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

describe("parseTriageClockReport", () => {
  it("takes a running clock with its deadline", () => {
    expect(parseTriageClockReport({ value: { ...RUNNING } })).toEqual(RUNNING);
  });

  it("takes off, paused and between", () => {
    expect([
      parseTriageClockReport({ value: { on: false } }),
      parseTriageClockReport({ value: { on: true, phase: "paused" } }),
      parseTriageClockReport({ value: { on: true, phase: "between" } }),
    ]).toEqual([TRIAGE_OFF, { on: true, phase: "paused" }, { on: true, phase: "between" }]);
  });

  it("refuses a report with any other key", () => {
    expect(parseTriageClockReport({ value: { on: false, phase: "paused" } })).toBeUndefined();
  });

  it("refuses a running clock with no whole, positive deadline", () => {
    expect([
      parseTriageClockReport({ value: { on: true, phase: "running" } }),
      parseTriageClockReport({ value: { deadlineMs: 1.5, on: true, phase: "running" } }),
      parseTriageClockReport({ value: { deadlineMs: -1, on: true, phase: "running" } }),
      parseTriageClockReport({ value: { deadlineMs: "1120000", on: true, phase: "running" } }),
    ]).toEqual([undefined, undefined, undefined, undefined]);
  });

  it("refuses a deadline on a paused clock and anything that is not a record", () => {
    expect([
      parseTriageClockReport({ value: { deadlineMs: 1_120_000, on: true, phase: "paused" } }),
      parseTriageClockReport({ value: "on" }),
      parseTriageClockReport({ value: null }),
    ]).toEqual([undefined, undefined, undefined]);
  });
});

describe("parseTriageCommand", () => {
  it("takes the four commands and nothing else", () => {
    expect(["start", "pause", "resume", "off", "stop", 1].map((value) => parseTriageCommand({ value }))).toEqual([
      "start",
      "pause",
      "resume",
      "off",
      undefined,
      undefined,
    ]);
  });
});

describe("triageTitle", () => {
  it("shows two minutes as the card is presented", () => {
    expect(triageTitle({ nowMs: 1_000_000, report: RUNNING })).toBe("2:00");
  });

  it("rounds up, so a part second still left never reads as zero", () => {
    expect(triageTitle({ nowMs: 1_119_001, report: RUNNING })).toBe("0:01");
  });

  it("pads the seconds", () => {
    expect(triageTitle({ nowMs: 1_065_000, report: RUNNING })).toBe("0:55");
  });

  it("says time is up at the deadline and after it, never a stuck 0:00", () => {
    expect([
      triageTitle({ nowMs: 1_120_000, report: RUNNING }),
      triageTitle({ nowMs: 1_500_000, report: RUNNING }),
    ]).toEqual(["Time up", "Time up"]);
  });

  it("names paused and between, and draws nothing while off", () => {
    expect([
      triageTitle({ nowMs: 0, report: { on: true, phase: "paused" } }),
      triageTitle({ nowMs: 0, report: { on: true, phase: "between" } }),
      triageTitle({ nowMs: 0, report: TRIAGE_OFF }),
    ]).toEqual(["Paused", "Triage", ""]);
  });
});

describe("triageTicking", () => {
  it("ticks only while a running clock has time left", () => {
    expect([
      triageTicking({ nowMs: 1_000_000, report: RUNNING }),
      triageTicking({ nowMs: 1_120_000, report: RUNNING }),
      triageTicking({ nowMs: 0, report: { on: true, phase: "paused" } }),
      triageTicking({ nowMs: 0, report: TRIAGE_OFF }),
    ]).toEqual([true, false, false, false]);
  });
});

describe("triageMenuItems", () => {
  it("offers only Start triage while off", () => {
    expect(triageMenuItems({ report: TRIAGE_OFF })).toEqual([{ command: "start", label: "Start triage" }]);
  });

  it("offers pause and the way out while the clock runs or you are between cards", () => {
    const expected = [
      { command: "pause", label: "Pause timer" },
      { command: "off", label: "Turn triage off" },
    ];
    expect([triageMenuItems({ report: RUNNING }), triageMenuItems({ report: { on: true, phase: "between" } })]).toEqual(
      [expected, expected],
    );
  });

  it("offers resume while paused", () => {
    expect(triageMenuItems({ report: { on: true, phase: "paused" } })).toEqual([
      { command: "resume", label: "Resume timer" },
      { command: "off", label: "Turn triage off" },
    ]);
  });
});

/** The CLI's runtime paths, as `src/stateRuntime.ts` exports them; bound before any case runs. */
let handRuntimePaths: (input: {
  home: string;
}) => Result<{ readonly triageStateJson: string; readonly triageCommandsDir: string }, { readonly message: string }>;
/** The CLI's home key, as `src/stateRuntime.ts` exports it. */
let homeKeyOf: (input: { realHome: string }) => string;

beforeAll(async () => {
  // The shell is its own project and cannot import `src/` statically, so the CLI's module is loaded at run time.
  const path = fileURLToPath(new URL("../../../src/stateRuntime.ts", import.meta.url));
  const cli = (await import(path)) as { handRuntimePaths: typeof handRuntimePaths; homeKeyOf: typeof homeKeyOf };
  handRuntimePaths = cli.handRuntimePaths;
  homeKeyOf = cli.homeKeyOf;
});

describe("triagePathsOf", () => {
  const RUNTIME_ROOT_VAR = "SLOPWEAVER_RUNTIME_ROOT";
  let scratch: string;
  let laneRoot: string | undefined;
  let runtimeRoot: string;
  let home: string;
  const uid = process.getuid?.();

  beforeEach(() => {
    scratch = mkdtempSync(join(tmpdir(), "sw-triage-"));
    runtimeRoot = join(scratch, "runtime");
    home = join(scratch, "home");
    mkdirSync(home);
    laneRoot = process.env[RUNTIME_ROOT_VAR];
    process.env[RUNTIME_ROOT_VAR] = runtimeRoot;
  });
  afterEach(() => {
    if (laneRoot === undefined) {
      delete process.env[RUNTIME_ROOT_VAR];
    } else {
      process.env[RUNTIME_ROOT_VAR] = laneRoot;
    }
    rmSync(scratch, { force: true, recursive: true });
  });

  it("names exactly the CLI's triage paths, for the home as spelled and through a symlink", () => {
    const link = join(scratch, "link");
    symlinkSync(home, link);
    const cli = handRuntimePaths({ home })._unsafeUnwrap();
    for (const spelling of [home, link]) {
      const shell = triagePathsOf({ envHome: spelling, runtimeRoot, uid, userHome: "/Users/someone" })._unsafeUnwrap();
      expect({ commands: shell.commands, state: shell.state }).toEqual({
        commands: cli.triageCommandsDir,
        state: cli.triageStateJson,
      });
    }
    expect(handRuntimePaths({ home: link })._unsafeUnwrap()).toEqual(cli);
  });

  it("puts them under slopweaver-<uid>/<key of the real home>/hand/triage, never in the home", () => {
    const shell = triagePathsOf({ envHome: home, runtimeRoot, uid, userHome: "/Users/someone" })._unsafeUnwrap();
    const key = triageHomeKeyOf({ realHome: realpathSync(home) });
    expect(shell.dir).toBe(join(runtimeRoot, `slopweaver-${String(uid)}`, key, "hand", "triage"));
    expect(key).toBe(homeKeyOf({ realHome: realpathSync(home) }));
    expect(shell.state.startsWith(join(realpathSync(home), ""))).toBe(false);
  });

  it("refuses a home with no real path, a root inside the home, and a platform with no user id", () => {
    expect(
      triagePathsOf({ envHome: join(scratch, "absent"), runtimeRoot, uid, userHome: "/u" })._unsafeUnwrapErr(),
    ).toContain(`the runtime directory is unavailable: the home ${join(scratch, "absent")} has no real path`);
    expect(
      triagePathsOf({ envHome: home, runtimeRoot: join(home, "run"), uid, userHome: "/u" })._unsafeUnwrapErr(),
    ).toContain("is inside the home");
    expect(triagePathsOf({ envHome: home, runtimeRoot, uid: undefined, userHome: "/u" })._unsafeUnwrapErr()).toBe(
      "the runtime directory is unavailable: this platform has no user id to key it by",
    );
  });

  it("refuses a root inside the home before making anything there", () => {
    const refused = triagePathsOf({ envHome: home, runtimeRoot: join(home, "hand-steps"), uid, userHome: "/u" });
    expect([refused._unsafeUnwrapErr(), readdirSync(home)]).toEqual([
      `the runtime directory is unavailable: ${join(home, "hand-steps")} is inside the home ${realpathSync(home)}`,
      [],
    ]);
  });

  it("refuses a per-user root open to other users", () => {
    const root = join(runtimeRoot, `slopweaver-${String(uid)}`);
    mkdirSync(root, { recursive: true });
    chmodSync(root, 0o755);
    expect(triagePathsOf({ envHome: home, runtimeRoot, uid, userHome: "/u" })._unsafeUnwrapErr()).toBe(
      `the runtime directory is unavailable: ${root} is open to other users (mode 755)`,
    );
  });
});

describe("triageProjectionText", () => {
  it("writes on, paused and the instant, one line", () => {
    expect([
      triageProjectionText({ nowMs: 5, report: RUNNING }),
      triageProjectionText({ nowMs: 6, report: { on: true, phase: "paused" } }),
      triageProjectionText({ nowMs: 7, report: TRIAGE_OFF }),
    ]).toEqual([
      '{"on":true,"paused":false,"writtenMs":5}\n',
      '{"on":true,"paused":true,"writtenMs":6}\n',
      '{"on":false,"paused":false,"writtenMs":7}\n',
    ]);
  });
});

describe("triageCommandFile", () => {
  it("takes a fresh press a note may send", () => {
    expect([
      triageCommandFile({ name: `1700000000000-${PRESS}.pause`, nowMs: 1_700_000_001_000 }),
      triageCommandFile({ name: `1700000000000-${PRESS}.resume`, nowMs: 1_700_000_001_000 }),
      triageCommandFile({ name: `1700000000000-${PRESS}.off`, nowMs: 1_700_000_001_000 }),
    ]).toEqual(["pause", "resume", "off"]);
  });

  it("refuses start, which only the menu bar and the voice may send", () => {
    expect(triageCommandFile({ name: `1700000000000-${PRESS}.start`, nowMs: 1_700_000_001_000 })).toBeUndefined();
  });

  it("refuses a press older than ten seconds", () => {
    expect(triageCommandFile({ name: `1700000000000-${PRESS}.off`, nowMs: 1_700_000_010_001 })).toBeUndefined();
  });

  it("refuses a name that is not exactly a press", () => {
    expect([
      triageCommandFile({ name: `1700000000000-${PRESS}.off.tmp`, nowMs: 1_700_000_000_000 }),
      triageCommandFile({ name: `170000000000-${PRESS}.off`, nowMs: 1_700_000_000_000 }),
      triageCommandFile({ name: "../state.json", nowMs: 1_700_000_000_000 }),
    ]).toEqual([undefined, undefined, undefined]);
  });
});
