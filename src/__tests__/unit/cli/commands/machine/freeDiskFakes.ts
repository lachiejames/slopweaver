/**
 * The fake machine `machine free-disk`'s verb tests drive: which paths exist, every seam call it was asked, and
 * the failures a test tells it to produce. Plain recording fakes, no mocks, kept beside `freeDisk.test.ts` so that
 * file holds its scenarios rather than its fixtures.
 */
import type { MachineFreeDiskDeps } from "../../../../../cli/commands/machine/freeDiskApply.js";
import { err, ok, type Result } from "../../../../../lib/result.js";
import type { VolumeReading } from "../../../../../live/machine/diskFootprint.js";
import { type FreeDiskError, FreeDiskErrors } from "../../../../../live/machine/freeDisk/errors.js";
import type { FreeDiskTarget } from "../../../../../live/machine/freeDisk/registry.js";
import type { FreeDiskObservation, PathObservation } from "../../../../../live/machine/freeDisk/types.js";

export const CACHES = "/Users/someone/Library/Caches";
export const BUNDLE = "Acme Scanner Edition.app";
const RULING = { kept: ["Acme Browser.app"], removable: [BUNDLE] };
export const SOURCE = `/Applications/${BUNDLE}`;
export const TRASH = "/Users/someone/.Trash";
export const RAW = "/Users/someone/Library/Containers/com.docker.docker/Data/vms/0/data/Docker.raw";
export const MAIN = "/Users/someone/dev/repo";
export const COPY = `${MAIN}.before-setup`;

/**
 * A present directory resolving to itself, holding `bytes`, all single-link.
 *
 * @returns the observation a read of it would produce
 */
export function dir({ path, bytes, ino }: { path: string; bytes: number; ino: number }): PathObservation {
  return {
    identity: { dev: 1, ino },
    kind: "directory",
    path,
    realPath: path,
    state: "present",
    usage: { allocatedBytes: bytes, freeableBytes: bytes, multiLinkFiles: 0, singleLinkFiles: 1 },
  };
}

/** A fake machine: which paths exist, what every seam was asked, and the failures it is told to produce. */
export interface FakeMachine {
  readonly present: Map<string, PathObservation>;
  readonly calls: string[];
  readonly out: string[];
  readonly diagnostics: string[];
  failRemoveOf?: string;
  /** Swap a path's inode on its next recheck read, as if it were replaced between plan and act. */
  replaceOnRecheck?: string;
  /** Give every file under a path another hard link on its next recheck read, so none of it is freeable. */
  linkOnRecheck?: string;
  /** What the trim prints when it runs; a recognised line unless a test says otherwise. */
  trimPrints?: string;
  /** The bundle ruling read, or the refusal reading it produces. */
  ruling?: Result<typeof RULING, FreeDiskError>;
  /** Fail every read once an act has happened, as a read after the act that hits EACCES. */
  failReadAfterAct?: boolean;
  /** Stand in a main checkout `profile.json` does not declare. */
  undeclaredCheckout?: boolean;
}

/** The observed state of one path. */
function observed({ machine, path }: { machine: FakeMachine; path: string }): PathObservation {
  const found = machine.present.get(path);
  if (found === undefined) {
    return { path, state: "absent" };
  }
  return found;
}

/** The fake's observation of a target, built from what is present. */
function observation({
  machine,
  kind,
  actedOnly,
}: {
  machine: FakeMachine;
  kind: FreeDiskObservation["kind"];
  actedOnly: boolean;
}): FreeDiskObservation {
  if (kind === "before-setup-copy") {
    if (machine.undeclaredCheckout === true) {
      return { checkout: "undeclared", kind, mainCheckout: MAIN };
    }
    const copy = observed({ machine, path: COPY });
    return { checkout: "declared", copy, gitEntries: 0, insideGitRepository: false, kind, mainCheckout: MAIN };
  }
  if (kind === "docker-data") {
    return {
      kind: "docker-data",
      raw: observed({ machine, path: RAW }),
      trimDryRunOutput: "/var/lib: 0 B (dry run) trimmed\n",
      vm: { totalKib: 65_739_308, usedKib: 1_000_000 },
    };
  }
  if (kind === "app") {
    return {
      bundle: BUNDLE,
      destination: observed({ machine, path: `${TRASH}/${BUNDLE}` }),
      kind: "app",
      runningPids: [],
      source: observed({ machine, path: SOURCE }),
      trash: observed({ machine, path: TRASH }),
    };
  }
  const clearable = [
    ["Poetry", "pypoetry"],
    ["pnpm", "pnpm"],
    ["pip", "pip"],
    ["pipenv", "pipenv"],
  ].map(([label, name]) => ({ label: label!, observed: observed({ machine, path: `${CACHES}/${name!}` }) }));
  if (actedOnly) {
    return { clearable, kept: [], kind: "package-caches", slopweaverChildren: [] };
  }
  return {
    clearable,
    kept: [{ label: "npm", observed: dir({ bytes: 5_000_000_000, ino: 90, path: "/Users/someone/.npm" }) }],
    kind: "package-caches",
    slopweaverChildren: [],
  };
}

/** A volume reading whose free space is `freeKib`. */
function volume({ freeKib }: { freeKib: number }): VolumeReading {
  return { availableKib: freeKib, totalKib: 971_298_980, usedPct: 95 };
}

/** What the fake seams share across calls: whether any act has happened, and the volume's free space. */
interface FakeState {
  acted: boolean;
  freeKib: number;
}

/** The fake's read of one target, applying any replacement or new hard link the machine asks for at a recheck. */
function fakeObserve({
  machine,
  state,
  target,
  actedOnly,
}: {
  machine: FakeMachine;
  state: FakeState;
  target: FreeDiskTarget;
  actedOnly: boolean;
}): Result<FreeDiskObservation, FreeDiskError> {
  machine.calls.push(`observe ${target.kind}${actedOnly ? " (recheck)" : ""}`);
  if (machine.failReadAfterAct === true && state.acted) {
    return err(FreeDiskErrors.readFailed({ cause: new Error("EACCES"), path: "the read after the act" }));
  }
  const replaced = machine.replaceOnRecheck === undefined ? undefined : machine.present.get(machine.replaceOnRecheck);
  if (actedOnly && replaced?.state === "present") {
    // The same kind of entry at the same path, on a new inode — a replacement, not a removal.
    machine.present.set(replaced.path, { ...replaced, identity: { dev: 1, ino: 999 } });
  }
  const linked = machine.linkOnRecheck === undefined ? undefined : machine.present.get(machine.linkOnRecheck);
  if (actedOnly && linked?.state === "present") {
    const usage = { ...linked.usage, freeableBytes: 0, multiLinkFiles: 1, singleLinkFiles: 0 };
    machine.present.set(linked.path, { ...linked, usage });
  }
  return ok(observation({ actedOnly, kind: target.kind, machine }));
}

/** The fake Trash move: the source's observation lands at the destination, present or absent as it was. */
function fakeMoveToTrash({
  machine,
  state,
  source,
  destination,
}: {
  machine: FakeMachine;
  state: FakeState;
  source: string;
  destination: string;
}): Result<true, FreeDiskError> {
  machine.calls.push(`move ${source} -> ${destination}`);
  state.acted = true;
  const moving = machine.present.get(source)!;
  machine.present.delete(source);
  if (moving.state === "present") {
    machine.present.set(destination, { ...moving, path: destination, realPath: destination });
  } else {
    machine.present.set(destination, { path: destination, state: "absent" });
  }
  return ok(true);
}

/**
 * The fake seams over one machine. Free space rises by what each act freed, so the volume line is exact.
 *
 * @returns the dependencies, every call recorded on `machine`
 */
export function fakeDeps({ machine }: { machine: FakeMachine }): MachineFreeDiskDeps {
  const state: FakeState = { acted: false, freeKib: 41_015_625 };
  return {
    bundleRuling: () => {
      if (machine.ruling === undefined) {
        return ok(RULING);
      }
      return machine.ruling;
    },
    moveToTrash: ({ source, destination }) => fakeMoveToTrash({ destination, machine, source, state }),
    observe: ({ target, actedOnly }) => fakeObserve({ actedOnly, machine, state, target }),
    removeTree: ({ path, guard }): Result<true, FreeDiskError> => {
      machine.calls.push(`remove ${path} (guard ${guard})`);
      if (machine.failRemoveOf === path) {
        return err(FreeDiskErrors.applyFailed({ cause: new Error("EACCES"), path }));
      }
      const removed = machine.present.get(path)!;
      machine.present.delete(path);
      state.acted = true;
      if (removed.state === "present") {
        state.freeKib += removed.usage.freeableBytes / 1024;
      }
      return ok(true);
    },
    runDocker: ({ argv }) => {
      machine.calls.push(`docker ${argv.join(" ")}`);
      state.acted = true;
      if (machine.trimPrints === undefined) {
        return ok("/var/lib: 1.1 GiB (1181116006 bytes) trimmed\n");
      }
      return ok(machine.trimPrints);
    },
    volume: () => {
      machine.calls.push("volume");
      return volume({ freeKib: state.freeKib });
    },
    writeDiagnostic: (line) => machine.diagnostics.push(line),
    writeOut: (line) => machine.out.push(line),
  };
}

/**
 * A machine with pip (0.5 GB) and pnpm (0.25 GB) present.
 *
 * @returns the fresh fake machine
 */
export function cacheMachine(): FakeMachine {
  return {
    calls: [],
    diagnostics: [],
    out: [],
    present: new Map([
      [`${CACHES}/pip`, dir({ bytes: 512_000_000, ino: 11, path: `${CACHES}/pip` })],
      [`${CACHES}/pnpm`, dir({ bytes: 256_000_000, ino: 12, path: `${CACHES}/pnpm` })],
    ]),
  };
}
