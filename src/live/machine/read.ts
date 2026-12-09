/**
 * The real subprocess edges `slopweaver machine capacity` has: `top`, `sysctl` (swap usage, the compressor
 * oids, the swapfile prefix), a directory listing for the swapfile count, the core count that sizes the load
 * hold, and the process-table snapshot `../standing/processes.js` already knows how to decode. Synchronous by
 * construction, not by habit — `no-headless` bans the async `node:child_process` API repo-wide (AGENTS.md
 * rule 2, no allowlist).
 */
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { cpus } from "node:os";
import { dirname } from "node:path";

import { logger } from "#lib/logger.js";

import { defaultSessionsDir } from "../../measurement/sessions.js";
import { mainCheckoutsFromProfile } from "../../profileStore.js";
import { scanSessions } from "../../sessions/liveSessionStore.js";
import { readSupervisorPinDisposition } from "../../sessions/supervisorPinStore.js";
import { decideSupervisor, heldSupervisorSession } from "../../supervisor/authority.js";
import { claudeSessionIdOf } from "../../supervisor/session.js";
import type { PruneChanceReading } from "../../worktree/pruneChance.js";
import { readPruneChance } from "../../worktree/pruneChanceRead.js";
import { worktreePruneFloorGb } from "../../worktree/pruneFloor.js";
import { listRepoWorktrees } from "../../worktree/pruneScan.js";
import { productionPruneTriggerDeps, requestWorktreePrune } from "../../worktree/pruneTriggerLaunch.js";
import { type ProcessRow, parseProcessRows } from "../standing/processes.js";
import { countSwapfiles, type ProcessComm, parseCommRows } from "./capacityParse.js";
import {
  type DiskReading,
  diskReadingOf,
  parseDfKib,
  type RepoWorktreeCount,
  type VolumeReading,
} from "./diskFootprint.js";
import { type DiskLimitSettingRead, type DiskLimitsResolution, limitsOf, resolveDiskLimits } from "./diskLimits.js";
import type { CulpritChair } from "./fleetCulprit.js";
import { type ProcessElapsed, parseElapsedRows } from "./fleetLoad.js";
import { type ProcessStatRow, parseProcessStatRows } from "./hiddenCpu.js";
import type { ClaudeSession } from "./sessionOwner.js";

/** The four compressor oids `./capacity.ts#parseCompressorSysctl` reads — the two ratios the panic log grades. */
const COMPRESSOR_OIDS = [
  "vm.compressor.segment.total",
  "vm.compressor.segment.limit",
  "vm.compressor_segment_pages_compressed",
  "vm.compressor_segment_pages_compressed_limit",
] as const;

/** How long any one of these reads may block. Each is a single local syscall-backed snapshot — quick, or broken. */
export const READ_TIMEOUT_MS = 10_000;

/** More stdout than a `top`/`ps` snapshot produces, so a read never dies of ENOBUFS. */
const MAX_BUFFER = 8 * 1024 * 1024;

/** The read seams `machine capacity` needs, injected so a test never shells out. */
export interface MachineCapacityDeps {
  /** `top -l 1 -o mem -stats pid,mem`'s stdout, or `undefined` when the read failed. */
  readonly topReport: () => string | undefined;
  /**
   * `top -l 1 -stats pid,mem` over exactly these pids — every watched daemon (`./daemonWatch.ts`), whatever its
   * rank, since the ranked read above keeps only `topN` rows. `undefined` when the read failed or `pids` is empty.
   */
  readonly watchedTopReport: (args: { pids: readonly number[] }) => string | undefined;
  /** `sysctl vm.swapusage`'s stdout, or `undefined` when the read failed. */
  readonly swapUsage: () => string | undefined;
  /** The four compressor oids' stdout (`vm.compressor.segment.total` …), or `undefined` when the read failed. */
  readonly compressorSysctl: () => string | undefined;
  /** How many swapfiles sit under `vm.swapfileprefix`'s directory, or `undefined` when it could not be listed. */
  readonly swapfileCount: () => number | undefined;
  /** The whole process table, decoded — read once per report, per `../standing/processes.ts`'s own header. */
  readonly processes: () => readonly ProcessRow[];
  /** Every process's short command name, decoded — the display label's source; see `./capacity.ts#parseCommRows`. */
  readonly comms: () => readonly ProcessComm[];
  /** The machine's core count, which sizes the load hold — `os.cpus().length`, the same number as `sysctl -n hw.ncpu`. */
  readonly cpuCount: () => number | undefined;
  /**
   * Every live Claude Code session `~/.claude/sessions/<pid>.json` names — what a spawned child is attributed
   * to. Empty when the registry could not be read, which leaves every child reading as it did before.
   */
  readonly sessions: () => readonly ClaudeSession[];
  /**
   * The pinned supervisor's Claude Code session id, which the culprit never offers a kill (`./fleetCulprit.ts`),
   * wherever it is hosted; `undefined` when no pin is recorded or a Codex thread holds it; unresolved when the record
   * is there and will not read, so no session is offered one.
   */
  readonly chairSessionId: () => CulpritChair;
  /** `top -l 2 -s 1 -stats pid,cpu`'s stdout — the unattributed-CPU residual's source — or `undefined` on failure. */
  readonly cpuSample: () => string | undefined;
  /** Every process's resident size and state, decoded — which ones refused their stats; see `./hiddenCpu.ts`. */
  readonly statRows: () => readonly ProcessStatRow[];
  /**
   * How long every process has been running, decoded — the hook-stall reading's only source; see
   * `./fleetLoad.ts`. Empty when the read failed, which leaves every stall `undefined` rather than zero.
   */
  readonly elapsed: () => readonly ProcessElapsed[];
  /**
   * The volume's own numbers and the worktree registration counts — `./diskFootprint.ts`.
   *
   * MEMOISED in the production seam, and that is a contract rather than an optimisation:
   * `git worktree list --porcelain` measured 1.0s against 766 registrations (repro:
   * `time git -C <checkout> worktree list --porcelain | wc -l`) and `machine capacity --wait` re-reads
   * everything on every poll. Disk fill and worktree counts move over hours; re-reading them per poll would
   * spend a second of `git` for a number that cannot have changed.
   */
  readonly disk: () => DiskReading | undefined;
}

/**
 * What builds the read seams for a resolved `topN`, state home and the owner's disk limits setting read for it —
 * {@link productionMachineCapacityDeps}, or a test's fixed text.
 */
export type MachineCapacityDepsFor = (args: {
  topN: number;
  home: string;
  setting: DiskLimitSettingRead;
}) => MachineCapacityDeps;

/** One `sysctl` invocation's stdout, or `undefined` when it failed — the shape every gauge read here shares. */
function sysctlText({ args }: { args: readonly string[] }): string | undefined {
  try {
    return execFileSync("sysctl", [...args], { encoding: "utf8", maxBuffer: MAX_BUFFER, timeout: READ_TIMEOUT_MS });
  } catch {
    return undefined;
  }
}

/**
 * `sysctl -n vm.loadavg`'s stdout, or `undefined` when it failed — the load a spawn reads without paying for
 * `top` (`./spawnBackoff.ts`).
 *
 * @returns the raw `{ load1 load5 load15 }` line, or `undefined`
 */
export function loadavgSysctlText(): string | undefined {
  return sysctlText({ args: ["-n", "vm.loadavg"] });
}

/** One `ps` listing's stdout, or `undefined` when it failed. */
function psText({ args }: { args: readonly string[] }): string | undefined {
  try {
    return execFileSync("ps", [...args], { encoding: "utf8", maxBuffer: MAX_BUFFER, timeout: READ_TIMEOUT_MS });
  } catch {
    return undefined;
  }
}

/**
 * The swapfiles under `vm.swapfileprefix`'s directory. The files themselves are root-only (mode 0600), but
 * their directory (`/System/Volumes/VM`, mode 0755) lists without sudo — a plain `ls` on it is how the count
 * in the panic line is reproduced.
 */
function readSwapfileCount(): number | undefined {
  const prefix = sysctlText({ args: ["-n", "vm.swapfileprefix"] })?.trim();
  if (prefix === undefined || prefix.length === 0) {
    return undefined;
  }
  try {
    return countSwapfiles({ entries: readdirSync(dirname(prefix)), prefix });
  } catch {
    return undefined;
  }
}

/** `df -k <path>`'s stdout, or `undefined` when it failed. */
function dfText({ path }: { path: string }): string | undefined {
  try {
    return execFileSync("df", ["-k", path], { encoding: "utf8", maxBuffer: MAX_BUFFER, timeout: READ_TIMEOUT_MS });
  } catch {
    return undefined;
  }
}

/** The seams one disk reading runs through, in the order {@link readDiskInOrder} calls them. */
export interface DiskReadSeams {
  /** Every declared main checkout's root. */
  readonly checkouts: readonly string[];
  /** Whether the prune has had its chance, off the prune log — `../../worktree/pruneChanceRead.ts`. */
  readonly readPruneChance: () => PruneChanceReading;
  /** `df -k` over the state home's volume, parsed, or `undefined` when it could not be read. */
  readonly readVolume: () => VolumeReading | undefined;
  /**
   * Hand a fresh reading and the log witness read before it to the unasked prune
   * (`../../worktree/pruneTriggerLaunch.ts`), which decides whether it is owed or stands down.
   */
  readonly requestPrune: (args: {
    availableKib: number | undefined;
    chance: PruneChanceReading;
    limits: DiskLimitsResolution;
  }) => void;
  /**
   * The owner's disk limits setting — read from the store BEFORE this synchronous reading began
   * (`./diskLimitsStore.ts`, {@link productionMachineCapacityDeps}) and handed in, an outage as `unreadable`.
   */
  readonly readSetting: () => DiskLimitSettingRead;
  /** One checkout's registration count, or `null` when its list could not be read. */
  readonly countRepo: (args: { repoRoot: string }) => number | null;
}

/**
 * One whole disk reading: the volume the state home sits on, and every declared main checkout's registration
 * count. A repository whose list could not be read answers `null` rather than zero — the same rule the prune
 * classifier keeps, for the same reason.
 *
 * **A reading under the prune floor starts a prune the moment it is read**, unless the prune log already
 * witnesses an unrelieved disk and free space is over the seat hold; the floor is the reading's own reclaim
 * floor, calculated from the volume or the owner's setting (`./diskLimits.ts`, `../../worktree/pruneFloor.ts`). A
 * reading with no limits — `df` unreadable, or a setting that will not read — launches nothing.
 * The trigger is handed the volume as soon as the reading is whole, and not before: a prune launched
 * ahead of the registration counts would race them, unregistering trees mid-read, so this reading would no
 * longer be one instant's. The counts come before `df`, so the reading a caller gets back is whole.
 * Whether a prune is owed — the floor, the window already launched, a home with nothing to reclaim — is the
 * trigger's to decide, never this read's.
 *
 * **The prune log is read FIRST**, before the trigger can append a fresh launch heading: the witness of whether
 * the prune has had its chance (`../../worktree/pruneChance.ts`) must be the evidence that stood before this
 * reading acted, never a launch this reading just made.
 *
 * @param seams the reads and the trigger, in call order
 * @returns the reading the report carries
 */
export function readDiskInOrder({ seams }: { seams: DiskReadSeams }): DiskReading {
  const pruneChance = seams.readPruneChance();
  const repos = seams.checkouts.map((repoRoot): RepoWorktreeCount => ({
    registered: seams.countRepo({ repoRoot }),
    repoRoot,
  }));
  const volume = seams.readVolume();
  const limits = resolveDiskLimits({ setting: seams.readSetting(), volume });
  seams.requestPrune({ availableKib: volume?.availableKib, chance: pruneChance, limits });
  return diskReadingOf({ limits, pruneChance, repos, volume });
}

/** The production disk reading under `home`, launching the threshold prune through the real trigger. */
function readDisk({ home, setting }: { home: string; setting: DiskLimitSettingRead }): DiskReading {
  return readDiskInOrder({
    seams: {
      checkouts: mainCheckoutsFromProfile({ home }).map((checkout) => checkout.path),
      countRepo: ({ repoRoot }) => {
        const listed = listRepoWorktrees({ repoRoot });
        return listed === null ? null : listed.length;
      },
      readPruneChance: () => readPruneChance({ home }),
      readSetting: () => setting,
      readVolume: () => parseDfKib({ text: dfText({ path: home }) }),
      requestPrune: ({ availableKib, chance, limits }) => {
        const resolved = limitsOf({ resolution: limits });
        if (resolved === undefined) {
          // No limits, so nothing to judge a launch against: the hourly row still prunes. A setting the owner
          // made that will not read is said on every reading, never only on the surfaces that render limits.
          if (limits.kind === "unavailable" && limits.reason === "setting-unreadable") {
            logger.error({ msg: `threshold prune: not judged — ${limits.message}` });
          }
          return;
        }
        // Best effort by construction: a capacity read never fails, or blocks, for maintenance.
        try {
          // Never below the floor capacity holds spawns at (`../../worktree/pruneFloor.ts`); on an unrelieved
          // disk, launched only once free space falls under that hold (`thresholdStandsDown`).
          requestWorktreePrune({
            availableKib,
            cause: "threshold",
            chance,
            deps: productionPruneTriggerDeps({ home, importMetaUrl: import.meta.url }),
            floorGb: worktreePruneFloorGb({ limits: resolved }),
            holdFloorGb: resolved.holdGb,
          });
        } catch {
          // An unreadable profile or trigger directory costs this launch; the next reading asks again.
        }
      },
    },
  });
}

/**
 * The real seams: actual `top`, `sysctl`, `ps`, `df`, `git` and directory reads.
 *
 * @param topN how many processes `top` is asked to report — bounds `-n`, so the subprocess itself does the
 *   ranking rather than this process sorting a system-wide table
 * @param home the state home, which names the volume to measure and holds the declared main checkouts
 * @param setting the owner's disk limits setting, read from the store before this synchronous reading
 *   (`./diskLimitsStore.ts`'s `diskLimitSettingRead`) — the disk reading is memoised, so it is judged once anyway
 * @returns the production {@link MachineCapacityDeps}
 */
export function productionMachineCapacityDeps({
  topN,
  home,
  setting,
}: {
  topN: number;
  home: string;
  setting: DiskLimitSettingRead;
}): MachineCapacityDeps {
  // Read at most once per process, per the seam’s own contract: a `--wait` loop polls every few seconds and
  // neither the volume’s fill nor a repository’s worktree count can move meaningfully between two polls. The
  // flag rather than a null check on `cached` is what memoises an UNREADABLE reading too — a `df` that
  // refuses is not a reason to shell out again on every poll of the same loop.
  let diskRead = false;
  let cached: DiskReading | undefined;
  return {
    ...productionDisklessCapacityDeps({ home, topN }),
    disk: () => {
      if (!diskRead) {
        diskRead = true;
        cached = readDisk({ home, setting });
      }
      return cached;
    },
  };
}

/**
 * Every real seam but the disk — for a caller that paces on processes, boots and sessions and never judges the
 * volume, so it has no owner's disk-limit setting to read from the store first.
 *
 * @param topN how many processes `top` is asked to report
 * @param home the state home whose supervisor pin names the chair session
 * @returns every production capacity seam except the disk reading
 */
export function productionDisklessCapacityDeps({
  topN,
  home,
}: {
  topN: number;
  home: string;
}): Omit<MachineCapacityDeps, "disk"> {
  return {
    ...processTableSeams(),
    ...topSeams({ topN }),
    chairSessionId: () => {
      const authority = decideSupervisor({
        candidate: { kind: "not-asked" },
        disposition: readSupervisorPinDisposition({ home }),
      });
      if (authority.kind === "unresolved") {
        return { unresolved: authority.why };
      }
      return claudeSessionIdOf({ session: heldSupervisorSession({ authority }) });
    },
    compressorSysctl: () => sysctlText({ args: COMPRESSOR_OIDS }),
    cpuCount: () => {
      // `os.cpus()` reads `hw.ncpu` — the same 15 `sysctl -n hw.ncpu` reports on this device, without a
      // subprocess. An empty array (it can be one on a constrained host) is `undefined`, not zero cores.
      const count = cpus().length;
      return count > 0 ? count : undefined;
    },
    sessions: () =>
      scanSessions({ sessionsDir: defaultSessionsDir() }).records.map((record): ClaudeSession => ({
        cwd: record.cwd,
        pid: record.pid,
        sessionId: record.sessionId,
      })),
    swapUsage: () => sysctlText({ args: ["vm.swapusage"] }),
    swapfileCount: readSwapfileCount,
  };
}

/**
 * The process-table and `top` seams alone — for a caller that reads processes and never the disk, so it has no
 * owner's setting to read first.
 *
 * @param topN how many processes the ranked `top` read reports
 * @returns the `ps` and `top` seams of {@link productionMachineCapacityDeps}
 */
export function productionProcessSeams({
  topN,
}: {
  topN: number;
}): Pick<
  MachineCapacityDeps,
  "comms" | "cpuSample" | "elapsed" | "processes" | "statRows" | "topReport" | "watchedTopReport"
> {
  return { ...processTableSeams(), ...topSeams({ topN }) };
}

/** The four `ps` listings, each decoded by its own parser and each answering EMPTY rather than throwing. */
function processTableSeams(): Pick<MachineCapacityDeps, "comms" | "elapsed" | "processes" | "statRows"> {
  return {
    comms: () => {
      const text = psText({ args: ["-ax", "-o", "pid=,comm="] });
      return text === undefined ? [] : parseCommRows({ text });
    },
    elapsed: () => {
      const text = psText({ args: ["-ax", "-o", "pid=,etime="] });
      return text === undefined ? [] : parseElapsedRows({ text });
    },
    processes: () => {
      const text = psText({ args: ["-ax", "-o", "pid=,ppid=,args="] });
      return text === undefined ? [] : parseProcessRows({ text });
    },
    statRows: () => {
      const text = psText({ args: ["-ax", "-o", "pid=,rss=,stat=,comm="] });
      return text === undefined ? [] : parseProcessStatRows({ text });
    },
  };
}

/** The three `top` invocations: the ranked footprint snapshot, the watched daemons by pid, and the two-sample CPU read. */
function topSeams({
  topN,
}: {
  topN: number;
}): Pick<MachineCapacityDeps, "cpuSample" | "topReport" | "watchedTopReport"> {
  const top = ({ args }: { args: readonly string[] }): string | undefined => {
    try {
      return execFileSync("top", [...args], { encoding: "utf8", maxBuffer: MAX_BUFFER, timeout: READ_TIMEOUT_MS });
    } catch {
      return undefined;
    }
  };
  return {
    // Two samples one second apart: the first sample's per-process %CPU is always zero. Measured 1.45 s wall.
    cpuSample: () => top({ args: ["-l", "2", "-s", "1", "-stats", "pid,cpu"] }),
    topReport: () => top({ args: ["-l", "1", "-o", "mem", "-n", String(topN), "-stats", "pid,mem"] }),
    // `-pid` may repeat, and an empty list would read the whole table, which is the ranked read's job.
    watchedTopReport: ({ pids }) =>
      pids.length === 0
        ? undefined
        : top({ args: ["-l", "1", ...pids.flatMap((pid) => ["-pid", String(pid)]), "-stats", "pid,mem"] }),
  };
}
