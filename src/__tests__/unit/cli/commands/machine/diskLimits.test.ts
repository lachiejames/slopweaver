/**
 * `machine disk-limits` over plain fake seams: a bare call prints both limits with their arithmetic, `set` records
 * the owner's numbers against the volume read now, `clear` says whether there was anything to clear, and every
 * invalid invocation is refused before any read.
 */
import { describe, expect, it } from "vitest";

import { err, ok, type Result, unwrap, unwrapErr } from "#lib/result.js";

import { type MachineDiskLimitsDeps, runMachineDiskLimits } from "../../../../../cli/commands/machine/diskLimits.js";
import {
  DiskLimitsArgsErrors,
  parseMachineDiskLimitsArgs,
} from "../../../../../cli/commands/machine/diskLimitsCore.js";
import { MACHINE_DISK_LIMITS_USAGE } from "../../../../../cli/commands/machine/diskLimitsUsage.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import type { DiskLimitSetting, DiskLimitSettingRead } from "../../../../../live/machine/diskLimits.js";

const THIS_MACHINE_KIB = 482_797_652;

/** Fake seams over one in-memory setting, recording every line and every read. */
function harness({ initial, volumeKib = THIS_MACHINE_KIB }: { initial: DiskLimitSettingRead; volumeKib?: number }) {
  let setting: DiskLimitSettingRead = initial;
  const out: string[] = [];
  const diagnostics: string[] = [];
  const reads: string[] = [];
  const deps: MachineDiskLimitsDeps = {
    clearSetting: (): Promise<Result<"absent" | "cleared", { message: string }>> => {
      if (setting.kind === "absent") {
        return Promise.resolve(ok("absent"));
      }
      setting = { kind: "absent" };
      return Promise.resolve(ok("cleared"));
    },
    home: () => "/home/ambient",
    readSetting: ({ home }) => {
      reads.push(`setting:${home}`);
      return Promise.resolve(setting);
    },
    volume: ({ home }) => {
      reads.push(`volume:${home}`);
      return { availableKib: 1, totalKib: volumeKib, usedPct: 91 };
    },
    writeDiagnostic: (line) => {
      diagnostics.push(line);
    },
    writeOut: (line) => {
      out.push(line);
    },
    writeSetting: ({ setting: written }: { setting: DiskLimitSetting }): Promise<Result<void, { message: string }>> => {
      setting = { kind: "present", setting: written };
      return Promise.resolve(ok(undefined));
    },
  };
  return { deps, diagnostics, out, reads, setting: () => setting };
}

describe("runMachineDiskLimits", () => {
  it("prints both calculated limits with the arithmetic behind each", async () => {
    const h = harness({ initial: { kind: "absent" } });
    expect(await runMachineDiskLimits({ deps: h.deps, rest: [] })).toBe(EXIT_OK);
    expect(h.out).toStrictEqual([
      "hold 40 GB — room for a 5.6 GB seat tree each for the 6-seat boots burst and the next (39.2 GB, within 8% of this 494.4 GB volume), rounded up",
      "reclaim 75 GB — 15% of this 494.4 GB volume, rounded up",
      "source: calculated from this 494.4 GB volume",
    ]);
    expect(h.reads).toStrictEqual(["volume:/home/ambient", "setting:/home/ambient"]);
  });

  it("records the owner's numbers against this volume's total and prints them in force", async () => {
    const h = harness({ initial: { kind: "absent" } });
    expect(
      await runMachineDiskLimits({
        deps: h.deps,
        rest: ["set", "--hold-gb", "31", "--reclaim-gb", "63", "--home", "/h"],
      }),
    ).toBe(EXIT_OK);
    expect(h.setting()).toStrictEqual({
      kind: "present",
      setting: { holdGb: 31, reclaimGb: 63, version: 1, volumeTotalKib: THIS_MACHINE_KIB },
    });
    expect(h.out).toStrictEqual([
      "hold 31 GB — the owner's setting (slopweaver machine disk-limits)",
      "reclaim 63 GB — the owner's setting (slopweaver machine disk-limits)",
      "source: the owner's setting, on this 494.4 GB volume",
    ]);
  });

  it("reports a carried setting as not applied, and the calculated limits in force", async () => {
    const h = harness({
      initial: { kind: "present", setting: { holdGb: 31, reclaimGb: 63, version: 1, volumeTotalKib: 976_562_500 } },
    });
    expect(await runMachineDiskLimits({ deps: h.deps, rest: [] })).toBe(EXIT_OK);
    expect(h.out.at(-1)).toBe(
      "the owner's setting was made on a 1000 GB volume and is NOT applied on this 494.4 GB one — slopweaver machine disk-limits set re-makes it here, clear removes it",
    );
    expect(h.out[0]).toContain("hold 40 GB");
  });

  it("clears a setting, then prints the calculated limits", async () => {
    const h = harness({
      initial: {
        kind: "present",
        setting: { holdGb: 31, reclaimGb: 63, version: 1, volumeTotalKib: THIS_MACHINE_KIB },
      },
    });
    expect(await runMachineDiskLimits({ deps: h.deps, rest: ["clear"] })).toBe(EXIT_OK);
    expect(h.setting()).toStrictEqual({ kind: "absent" });
    expect(h.out.at(-1)).toBe("source: calculated from this 494.4 GB volume");
  });

  it("exits 3 when there is nothing to clear", async () => {
    const h = harness({ initial: { kind: "absent" } });
    expect(await runMachineDiskLimits({ deps: h.deps, rest: ["clear"] })).toBe(EXIT_EXPECTED_EMPTY);
    expect(h.diagnostics).toStrictEqual([
      "machine disk-limits: there was no setting to clear; both limits are already calculated",
    ]);
  });

  it("exits 1 and says why when the setting will not read", async () => {
    const h = harness({ initial: { kind: "unreadable", message: "the disk limits setting at /x is malformed" } });
    expect(await runMachineDiskLimits({ deps: h.deps, rest: [] })).toBe(EXIT_ERROR);
    expect(h.out).toStrictEqual([
      "disk limits: none judged — the disk limits setting at /x is malformed — no disk limit is judged until it reads; slopweaver machine disk-limits clear removes it",
    ]);
  });

  it("refuses a write the store could not make", async () => {
    const h = harness({ initial: { kind: "absent" } });
    const deps: MachineDiskLimitsDeps = {
      ...h.deps,
      writeSetting: () => Promise.resolve(err({ message: "disk full" })),
    };
    expect(await runMachineDiskLimits({ deps, rest: ["set", "--hold-gb", "40", "--reclaim-gb", "80"] })).toBe(
      EXIT_ERROR,
    );
    expect(h.diagnostics).toStrictEqual(["machine disk-limits: disk full"]);
  });

  it.each([
    [["set", "--hold-gb", "40"], "machine disk-limits: set needs both --hold-gb <n> and --reclaim-gb <n>"],
    [
      ["set", "--hold-gb", "80", "--reclaim-gb", "40"],
      "machine disk-limits: reclaimGb 40 is under holdGb 80: the prune must start before seating holds",
    ],
    [["clear", "--hold-gb", "40"], "machine disk-limits: --hold-gb and --reclaim-gb belong to set"],
    [["grow"], "machine disk-limits: unknown subcommand grow — set or clear"],
    [
      ["set", "--hold-gb", "4.5", "--reclaim-gb", "80"],
      "machine disk-limits: holdGb must be a positive whole number of GB, got 4.5",
    ],
  ])("refuses %j before any read", async (rest, first) => {
    const h = harness({ initial: { kind: "absent" } });
    expect(await runMachineDiskLimits({ deps: h.deps, rest })).toBe(EXIT_USAGE);
    expect(h.diagnostics[0]).toBe(first);
    expect(h.reads).toStrictEqual([]);
  });

  it("refuses an empty --home= before any read", async () => {
    const h = harness({ initial: { kind: "absent" } });
    expect(await runMachineDiskLimits({ deps: h.deps, rest: ["--home="] })).toBe(EXIT_USAGE);
    expect(h.diagnostics[0]).toBe("machine disk-limits: --home needs a directory, got an empty value");
    expect(h.reads).toStrictEqual([]);
  });

  it("reads --help after -- as data, so it is an unknown subcommand rather than a help request", async () => {
    const h = harness({ initial: { kind: "absent" } });
    expect(await runMachineDiskLimits({ deps: h.deps, rest: ["--", "--help"] })).toBe(EXIT_USAGE);
    expect(h.reads).toStrictEqual([]);
  });

  it("prints the usage on --help and reads nothing", async () => {
    const h = harness({ initial: { kind: "absent" } });
    expect(await runMachineDiskLimits({ deps: h.deps, rest: ["--help"] })).toBe(EXIT_OK);
    expect(h.out).toStrictEqual([MACHINE_DISK_LIMITS_USAGE]);
    expect(MACHINE_DISK_LIMITS_USAGE.split("\n")[0]).toBe(
      "usage: slopweaver machine disk-limits [set --hold-gb <n> --reclaim-gb <n> | clear] [--home <dir>] [--json]",
    );
    expect(h.reads).toStrictEqual([]);
  });
});

describe("parseMachineDiskLimitsArgs", () => {
  it("names which refusal fired, so a caller can branch on it", () => {
    expect(unwrapErr(parseMachineDiskLimitsArgs({ rest: ["grow"] }))).toStrictEqual(
      DiskLimitsArgsErrors.unknownSubcommand({ subcommand: "grow" }),
    );
    expect(unwrapErr(parseMachineDiskLimitsArgs({ rest: ["set", "--hold-gb", "9", "--reclaim-gb", "3"] })).code).toBe(
      "PAIR_INVALID",
    );
    expect(unwrapErr(parseMachineDiskLimitsArgs({ rest: ["a", "b"] }))).toStrictEqual(
      DiskLimitsArgsErrors.tooManySubcommands({ count: 2 }),
    );
  });

  it("parses a set with both numbers, and a bare call as a read", () => {
    expect(
      unwrap(parseMachineDiskLimitsArgs({ rest: ["set", "--hold-gb", "31", "--reclaim-gb", "63", "--json"] })),
    ).toStrictEqual({
      action: { holdGb: 31, kind: "set", reclaimGb: 63 },
      home: undefined,
      json: true,
    });
    expect(unwrap(parseMachineDiskLimitsArgs({ rest: [] }))).toStrictEqual({
      action: { kind: "read" },
      home: undefined,
      json: false,
    });
  });
});
