/**
 * The effectful half of `desktop e2e --proof-home`: vet the proof home, start the worktree's console on it, prove from
 * the console's own run record that it records its calls there, and stop it afterwards — only ever the server this run
 * started and proved. The pure half is `../../../desktop/e2eCallHomes.ts`, which says why the proof home exists.
 *
 * The console is started the way a worktree's always is, `scripts/docs-site.sh --start`, with three variables in its
 * environment, every one read in place and none written into the proof home:
 *
 * - `SLOPWEAVER_HOME` names the proof home, so the console records every call there (`site/lib/consoleHome.ts`).
 * - `SLOPWEAVER_STORE_URL` carries the owner's store selection, the local database every console on the default home
 *   already reads, so its pages render; a proof home selects no store, and the console refuses to draw without the
 *   organisation row the store holds.
 * - `SLOPWEAVER_TALK_PLAN_HOME` names the owner's home, so the test instance's offer routes its paying plan from the
 *   owner's register (`talk offer --plan-home`).
 *
 * The script runs synchronously (`spawnSync`): nothing else runs while the console starts, and it starts no model
 * (rule 2). A proved console is bound to its process start stamp as well as its record, so a pid the OS hands to
 * another process after the server dies never passes for it.
 *
 * The live-store refusal is not this module's to keep and is not touched: a console that is not the owner's writing
 * the owner's home is still refused by `talk transcript` (`../talk/consoleOrigin.ts`). This module is what makes the
 * worktree's console write somewhere it may; that gate stays the last, independent word on every batch.
 */
import { spawnSync } from "node:child_process";
import { mkdirSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";

import { logger } from "#lib/logger.js";
import { processIdentityOf } from "#lib/processIdentity.js";
import { err, ok, type Result } from "#lib/result.js";
import { cachePaths } from "../../../cacheHome.js";
import { type ConsoleRunRecord, consoleRecordKey, parseConsoleRunRecord } from "../../../checkouts/consoleBuild.js";
import {
  type E2eCallRunHomes,
  proofConsoleRecordVerdict,
  proofProcessStands,
  sameConsoleRecord,
} from "../../../desktop/e2eCallHomes.js";
import { type DesktopE2eError, DesktopE2eErrors } from "../../../desktop/e2eErrors.js";
import type { E2eReportCallStore } from "../../../desktop/e2eReport.js";
import { accountDefaultHome, userDefaultHome } from "../../../homeDir.js";
import { STORE_URL_ENV, storeUrl } from "../../../store/config.js";
import { resolveHandoverDir } from "../handover/commandSupport.js";
import { liveHomeReach } from "../talk/consoleOrigin.js";

/**
 * How long `docs-site.sh --start` may take: an install of the site's own dependencies on a fresh worktree, then the
 * script's own 120 s wait for the server to listen. A judgement bound, past both.
 */
const START_TIMEOUT_MS = 10 * 60_000;

/** How long `docs-site.sh --stop` may take: it signals a process tree and waits for it to go. */
const STOP_TIMEOUT_MS = 60_000;

/** The worktree console a proof run started and proved. */
export interface E2eProofConsole {
  readonly checkout: string;
  readonly proofHome: string;
  readonly record: ConsoleRunRecord;
  /** The recorded pid's process start stamp when the run proved it, so a reused pid is never taken for this server. */
  readonly processStart: string;
}

/**
 * Make the proof home and vet it: it must be empty, and it must not reach the owner's live home — not be one, not sit
 * inside one, hold no `profile.json` and no link out (`liveHomeReach`, the console gate's own test), so the gate that
 * judges every batch admits it and nothing it holds is the owner's.
 *
 * @param path `--proof-home`, as resolved
 * @param ownerHome the owner's live home, vetted against beside the default and the account's own
 * @returns the proof home through every symlink, or why it cannot hold a proof call
 */
export function prepareProofHome({
  path,
  ownerHome,
}: {
  path: string;
  ownerHome: string;
}): Result<string, DesktopE2eError> {
  let real: string;
  try {
    mkdirSync(path, { recursive: true });
    real = realpathSync(path);
    if (readdirSync(real).length > 0) {
      return err(DesktopE2eErrors.callProofHomeUnsafe({ detail: "it is not empty", path }));
    }
  } catch (cause) {
    const detail = `it could not be made or read: ${cause instanceof Error ? cause.message : String(cause)}`;
    return err(DesktopE2eErrors.callProofHomeUnsafe({ detail, path }));
  }
  let liveHomes: readonly string[];
  try {
    liveHomes = [userDefaultHome(), accountDefaultHome(), ownerHome];
  } catch {
    const detail = "this account's own home directory could not be read to vet it against";
    return err(DesktopE2eErrors.callProofHomeUnsafe({ detail, path }));
  }
  const reach = liveHomeReach({
    handoverDir: resolveHandoverDir({ dir: undefined, home: real }),
    home: real,
    liveHomes,
  });
  if (reach !== undefined) {
    return err(DesktopE2eErrors.callProofHomeUnsafe({ detail: reach, path }));
  }
  return ok(real);
}

/**
 * The checkout's console run record as it stands now, in the cache root where `docs-site.sh` writes it.
 *
 * @param checkout the checkout, as the script computes its root
 * @returns the record, `undefined` when there is none or it does not decode
 */
function readConsoleRecord({ checkout }: { checkout: string }): ConsoleRunRecord | undefined {
  const path = join(cachePaths().docsSite, `${consoleRecordKey({ root: checkout })}.json`);
  try {
    return parseConsoleRunRecord({ text: readFileSync(path, "utf8") });
  } catch {
    return undefined;
  }
}

/**
 * Run `scripts/docs-site.sh <flag>` in the checkout with the proof console's environment.
 *
 * @param checkout the checkout whose script runs
 * @param flag `--start` or `--stop`
 * @param env the environment the script and its server run with
 * @param timeoutMs how long it may take before it is killed
 * @returns `undefined` when it exited 0, else why it failed and the last lines it wrote to stderr
 */
function docsSite({
  checkout,
  flag,
  env,
  timeoutMs,
}: {
  checkout: string;
  flag: "--start" | "--stop";
  env: NodeJS.ProcessEnv;
  timeoutMs: number;
}): string | undefined {
  const run = spawnSync("bash", [join(checkout, "scripts", "docs-site.sh"), flag], {
    cwd: checkout,
    encoding: "utf8",
    env,
    killSignal: "SIGKILL",
    maxBuffer: 4 * 1024 * 1024,
    timeout: timeoutMs,
  });
  if (run.error === undefined && run.status === 0) {
    return undefined;
  }
  const why = run.error === undefined ? `exit ${String(run.status)}` : run.error.message;
  const tail = run.stderr.trim().split("\n").slice(-3).join(" / ");
  return [`docs-site.sh ${flag} failed (${why})`, tail].filter((part) => part !== "").join(": ");
}

/**
 * The environment the proof console's script and server run with: this process's, its home moved to the proof home,
 * the owner's store selection carried when starting, and the plan home named.
 *
 * @param proofHome where the console records every call
 * @param ownerHome the owner's live home, whose register pays
 * @param base the environment it is built over, this process's in production
 * @param store the owner's store connection string, only when starting — a stop reaches no store, so one the base
 * already carries is removed
 * @returns the environment
 */
export function proofConsoleEnv({
  base,
  proofHome,
  ownerHome,
  store,
}: {
  base: NodeJS.ProcessEnv;
  proofHome: string;
  ownerHome: string;
  store: string | undefined;
}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base, SLOPWEAVER_HOME: proofHome, SLOPWEAVER_TALK_PLAN_HOME: ownerHome };
  if (store === undefined) {
    delete env[STORE_URL_ENV];
  } else {
    env[STORE_URL_ENV] = store;
  }
  return env;
}

/**
 * The proof console a run's call leg reads, started and proved before anything launches, its line printed; none when
 * the run records into the owner's home, whose console the owner already serves.
 *
 * @param target the checkout and the run's homes
 * @returns the proved console, `undefined` with no proof home, or why it could not be started and proved
 */
export function proofConsoleFor({
  target,
}: {
  target: { checkout: string; homes: E2eCallRunHomes };
}): Result<E2eProofConsole | undefined, DesktopE2eError> {
  const { checkout, homes } = target;
  if (homes.proofHome === undefined) {
    return ok(undefined);
  }
  const store = storeUrl({ home: homes.ownerHome });
  if (store.isErr()) {
    const detail = `the owner's store selection, which its pages read, could not be resolved: ${store.error.message}`;
    return err(DesktopE2eErrors.callConsoleStartFailed({ checkout, detail }));
  }
  const started = startProofConsole({
    checkout,
    env: proofConsoleEnv({
      base: process.env,
      ownerHome: homes.ownerHome,
      proofHome: homes.proofHome,
      store: store.value,
    }),
    proofHome: homes.proofHome,
  });
  if (started.isOk()) {
    const { port, pid } = started.value.record;
    logger.error({
      msg: `PROOF CONSOLE  ${checkout} on port ${String(port)} (pid ${String(pid)}), recording calls in ${homes.proofHome}`,
    });
  }
  return started;
}

/**
 * Start the checkout's console on the proof home and prove it from its run record and its process. A console already
 * serving the checkout is refused rather than adopted or stopped: it is not this run's, and the script would reuse it.
 *
 * @param checkout the worktree, its symlinks resolved
 * @param env the proof console's environment
 * @param proofHome the vetted proof home
 * @returns the proved console, or why none could be started and proved — anything this run started is stopped then
 */
function startProofConsole({
  checkout,
  env,
  proofHome,
}: {
  checkout: string;
  env: NodeJS.ProcessEnv;
  proofHome: string;
}): Result<E2eProofConsole, DesktopE2eError> {
  const before = readConsoleRecord({ checkout });
  if (before !== undefined && processIdentityOf({ pid: before.pid }).running) {
    const recordedHome = before.home === undefined ? "no recorded home" : `home ${before.home}`;
    const detail =
      `a console already serves it (pid ${String(before.pid)}, port ${String(before.port)}, ${recordedHome}), and this ` +
      `run never adopts or stops one it did not start — stop it with \`bash scripts/docs-site.sh --stop\` in ` +
      `${checkout}, then run again`;
    return err(DesktopE2eErrors.callConsoleHomeUnproven({ checkout, detail }));
  }
  const startFailed = docsSite({ checkout, env, flag: "--start", timeoutMs: START_TIMEOUT_MS });
  if (startFailed !== undefined) {
    return err(DesktopE2eErrors.callConsoleStartFailed({ checkout, detail: startFailed }));
  }
  const proved = proofConsoleRecordVerdict({ checkout, proofHome, record: readConsoleRecord({ checkout }) });
  if (proved.isOk()) {
    const identity = processIdentityOf({ pid: proved.value.pid });
    if (identity.running && identity.start !== undefined && !identity.zombie) {
      return ok({ checkout, processStart: identity.start, proofHome, record: proved.value });
    }
  }
  // Started by this run and not proved: stopped only when the record is still the one it wrote.
  if (readConsoleRecord({ checkout })?.home === proofHome) {
    docsSite({ checkout, env, flag: "--stop", timeoutMs: STOP_TIMEOUT_MS });
  }
  if (proved.isErr()) {
    return err(proved.error);
  }
  const detail = "its recorded process gave no start stamp to bind it to, so a reused pid could pass for it";
  return err(DesktopE2eErrors.callConsoleHomeUnproven({ checkout, detail }));
}

/**
 * Whether the proof console is still exactly the server this run proved: the same record, and the same live process
 * holding its pid.
 *
 * @param console the console the run proved
 * @returns whether it still stands
 */
function proofConsoleStands({ console }: { console: E2eProofConsole }): boolean {
  const now = readConsoleRecord({ checkout: console.checkout });
  const identity = processIdentityOf({ pid: console.record.pid });
  return (
    sameConsoleRecord({ now, proved: console.record }) &&
    proofProcessStands({ identity, provedStart: console.processStart })
  );
}

/**
 * Why the proof console no longer stands, read again before a scenario launches anything: its record replaced, gone or
 * moved to another home, or its pid now another process's, means the instance would read a console this run never
 * proved.
 *
 * @param console the console the run proved
 * @returns why it no longer stands, or `undefined` when it does
 */
export function proofConsoleProblem({ console }: { console: E2eProofConsole }): string | undefined {
  if (proofConsoleStands({ console })) {
    return undefined;
  }
  return DesktopE2eErrors.callConsoleHomeUnproven({
    checkout: console.checkout,
    detail: "the console this run started and proved is no longer the one recorded, or its process is gone or reused",
  }).message;
}

/**
 * What the report says of the proof console: its run record's identity and home, or nothing on the owner's console.
 *
 * @param proofConsole the console the run started and proved, if any
 * @returns the receipt
 */
export function proofConsoleReceipt({
  proofConsole,
}: {
  proofConsole: E2eProofConsole | undefined;
}): E2eReportCallStore["proofConsole"] {
  if (proofConsole === undefined) {
    return undefined;
  }
  const { pid, port, startedIso } = proofConsole.record;
  return { home: proofConsole.proofHome, pid, port, startedIso };
}

/**
 * Stop the proof console, only while it is still exactly the server this run proved: a server swapped in since, or a
 * process now holding a reused pid, belongs to somebody else and is left alone.
 *
 * @param console the console the run proved
 * @param ownerHome the owner's live home, for the script's environment
 * @returns a line saying what was done, for the run's output
 */
export function stopProofConsole({ console, ownerHome }: { console: E2eProofConsole; ownerHome: string }): string {
  if (!proofConsoleStands({ console })) {
    return `PROOF CONSOLE  left alone: ${console.checkout}'s record or process changed since this run proved it, so it is not this run's to stop`;
  }
  const env = proofConsoleEnv({ base: process.env, ownerHome, proofHome: console.proofHome, store: undefined });
  const stopFailed = docsSite({ checkout: console.checkout, env, flag: "--stop", timeoutMs: STOP_TIMEOUT_MS });
  if (stopFailed !== undefined) {
    return `PROOF CONSOLE  could not be stopped (pid ${String(console.record.pid)}): ${stopFailed}`;
  }
  return `PROOF CONSOLE  stopped pid ${String(console.record.pid)}; its calls stay in ${console.proofHome}`;
}
