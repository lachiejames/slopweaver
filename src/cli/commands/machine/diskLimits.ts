/**
 * `slopweaver machine disk-limits` — print the seat hold and the reclaim floor the fleet judges the state home's
 * volume by, record the owner's own two numbers for this volume, or clear them so both are calculated again
 * (`../../../live/machine/diskLimits.ts`). Setup never asks: with no setting both limits come from the volume.
 */
import { execFileSync } from "node:child_process";

import { logger } from "#lib/logger.js";
import type { Result } from "#lib/result.js";
import { safeJsonStringify } from "#lib/safeJson.js";

import { slopweaverHome } from "../../../homeDir.js";
import { parseDfKib, type VolumeReading } from "../../../live/machine/diskFootprint.js";
import {
  type DiskLimitSetting,
  type DiskLimitSettingRead,
  type DiskLimitsResolution,
  resolveDiskLimits,
} from "../../../live/machine/diskLimits.js";
import { diskLimitsDetailLines } from "../../../live/machine/diskLimitsRender.js";
import { diskLimitPort, diskLimitSettingRead } from "../../../live/machine/diskLimitsStore.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { helpBeforeSeparator } from "../../verbHelp.js";

import { type DiskLimitsArgs, parseMachineDiskLimitsArgs } from "./diskLimitsCore.js";
import { MACHINE_DISK_LIMITS_USAGE } from "./diskLimitsUsage.js";

/** argv positions before the verb's own arguments: `node`, `index.js`, `machine`, `disk-limits`. */
const VERB_ARG_OFFSET = 4;

/** Everything the verb touches outside itself. */
export interface MachineDiskLimitsDeps {
  /** The ambient state home, for a call with no `--home`. */
  readonly home: () => string;
  /** `df -k` of a state home's volume, or `undefined` when it could not be read. */
  readonly volume: (args: { home: string }) => VolumeReading | undefined;
  /** The owner's setting — an untrusted one, a store outage included, reads as `unreadable`. */
  readonly readSetting: (args: { home: string }) => Promise<DiskLimitSettingRead>;
  readonly writeSetting: (args: {
    home: string;
    setting: DiskLimitSetting;
  }) => Promise<Result<void, { message: string }>>;
  readonly clearSetting: (args: { home: string }) => Promise<Result<"absent" | "cleared", { message: string }>>;
  readonly writeOut: (line: string) => void;
  readonly writeDiagnostic: (line: string) => void;
}

/** Print the limits in force: one JSON document, or the detail lines. */
function emit({
  deps,
  json,
  resolution,
}: {
  deps: MachineDiskLimitsDeps;
  json: boolean;
  resolution: DiskLimitsResolution;
}): void {
  if (json) {
    deps.writeOut(
      safeJsonStringify({ label: "a machine disk-limits report", value: { resolution, schemaVersion: 1 } }),
    );
    return;
  }
  for (const line of diskLimitsDetailLines({ resolution })) {
    deps.writeOut(line);
  }
}

/** Read the volume and the setting afresh and resolve them, as every disk reading does. */
async function readNow({ deps, home }: { deps: MachineDiskLimitsDeps; home: string }): Promise<{
  volume: VolumeReading | undefined;
  resolution: DiskLimitsResolution;
}> {
  const volume = deps.volume({ home });
  return { resolution: resolveDiskLimits({ setting: await deps.readSetting({ home }), volume }), volume };
}

/** Record the owner's two numbers against the volume read now, then print what is in force after it. */
async function runSet({
  args,
  deps,
  home,
  holdGb,
  reclaimGb,
}: {
  args: DiskLimitsArgs;
  deps: MachineDiskLimitsDeps;
  home: string;
  holdGb: number;
  reclaimGb: number;
}): Promise<number> {
  const volume = deps.volume({ home });
  if (volume === undefined) {
    deps.writeDiagnostic(
      "machine disk-limits: df -k of the state home could not be read, so there is no volume to set",
    );
    return EXIT_ERROR;
  }
  const written = await deps.writeSetting({
    home,
    setting: { holdGb, reclaimGb, version: 1, volumeTotalKib: volume.totalKib },
  });
  if (written.isErr()) {
    deps.writeDiagnostic(`machine disk-limits: ${written.error.message}`);
    return EXIT_ERROR;
  }
  const after = await readNow({ deps, home });
  emit({ deps, json: args.json, resolution: after.resolution });
  return after.resolution.kind === "resolved" && after.resolution.value.setting.kind === "applied"
    ? EXIT_OK
    : EXIT_ERROR;
}

/** The `--home` given, or the ambient state home when none was — absence by design. */
function homeFor({ args, deps }: { args: DiskLimitsArgs; deps: MachineDiskLimitsDeps }): string {
  if (args.home !== undefined) {
    return args.home;
  }
  return deps.home();
}

/**
 * Run `machine disk-limits` against injected seams.
 *
 * @param rest the argv tail after `machine disk-limits`
 * @param deps everything the verb touches outside itself
 * @returns the process exit code
 */
export async function runMachineDiskLimits({
  rest,
  deps,
}: {
  rest: readonly string[];
  deps: MachineDiskLimitsDeps;
}): Promise<number> {
  if (helpBeforeSeparator({ args: rest })) {
    deps.writeOut(MACHINE_DISK_LIMITS_USAGE);
    return EXIT_OK;
  }
  const parsed = parseMachineDiskLimitsArgs({ rest });
  if (parsed.isErr()) {
    for (const problem of parsed.error.problems) {
      deps.writeDiagnostic(`machine disk-limits: ${problem}`);
    }
    deps.writeDiagnostic(MACHINE_DISK_LIMITS_USAGE);
    return EXIT_USAGE;
  }
  const args = parsed.value;
  const home = homeFor({ args, deps });
  const { action } = args;
  if (action.kind === "set") {
    return runSet({ args, deps, holdGb: action.holdGb, home, reclaimGb: action.reclaimGb });
  }
  if (action.kind === "clear") {
    const cleared = await deps.clearSetting({ home });
    if (cleared.isErr()) {
      deps.writeDiagnostic(`machine disk-limits: ${cleared.error.message}`);
      return EXIT_ERROR;
    }
    if (cleared.value === "absent") {
      deps.writeDiagnostic("machine disk-limits: there was no setting to clear; both limits are already calculated");
      return EXIT_EXPECTED_EMPTY;
    }
  }
  const now = await readNow({ deps, home });
  emit({ deps, json: args.json, resolution: now.resolution });
  return now.resolution.kind === "resolved" ? EXIT_OK : EXIT_ERROR;
}

/** `df -k` of a state home, bounded. */
function stateHomeVolume({ home }: { home: string }): VolumeReading | undefined {
  try {
    return parseDfKib({
      text: execFileSync("df", ["-k", home], { encoding: "utf8", maxBuffer: 1024 * 1024, timeout: 30_000 }),
    });
  } catch {
    return undefined;
  }
}

/**
 * The real seams: `df`, the store's `machine-disk-limits` register and both output channels.
 *
 * @returns the production dependencies for {@link runMachineDiskLimits}
 */
export function productionMachineDiskLimitsDeps(): MachineDiskLimitsDeps {
  const limits = diskLimitPort();
  return {
    clearSetting: async ({ home }) => (await limits.clear({ home })).mapErr(({ message }) => ({ message })),
    home: slopweaverHome,
    readSetting: ({ home }) => diskLimitSettingRead({ home, limits }),
    volume: stateHomeVolume,
    writeDiagnostic: (line) => {
      logger.error({ msg: line });
    },
    writeOut: (line) => {
      logger.out({ line });
    },
    writeSetting: async ({ home, setting }) =>
      (await limits.set({ home, setting })).mapErr(({ message }) => ({ message })),
  };
}

export const machineDiskLimitsCommand = defineCommand({
  run: (argv) => runMachineDiskLimits({ deps: productionMachineDiskLimitsDeps(), rest: argv.slice(VERB_ARG_OFFSET) }),
});
