/**
 * Where a home's PROCESS-LIFETIME state lives: the locks, stamps and throttles that only mean something while the
 * processes that wrote them run, and so have no business in `$SLOPWEAVER_HOME` (which is moving whole into the
 * store) or in the store itself.
 *
 * The test is the one the home-into-the-store move states: a lock moves to the OS runtime directory rather than a
 * table UNLESS its exclusion must survive the process holding it. A lock judged by its holder's pid and process
 * start (`./admit/operationLock.ts`) is exactly that kind — the instant its holder dies it is free — so it lives
 * here. A lease that must outlive its holder would be a store row with an owner, an expiry and a takeover instead.
 *
 * ## The directory
 *
 * `/tmp/slopweaver-<uid>/<home key>`, one FIXED root per user, never under `os.tmpdir()`: `TMPDIR` is whatever a
 * process inherited, and a sandboxed shell sets its own, so two processes for one home could each hold "the" lock in a
 * different directory. `XDG_RUNTIME_DIR` is not read for the same reason. `/tmp` is shared, so
 * the `slopweaver-<uid>` directory is made `0700` and REFUSED when it is not this user's own `0700` directory — another
 * user who made it first could otherwise read or plant a lock. The one override is {@link RUNTIME_ROOT_VAR}, which
 * every test lane's setup points at its own sandbox (`src/__tests__/setup-temp-root.ts`), the shape
 * `./worktree/deleteLease.ts` set.
 *
 * The home key is the first 32 hex characters of the SHA-256 of the home's real path, so two homes on one machine
 * never share a lock and two spellings of one home always do. A home whose real path cannot be read is a refusal
 * rather than a hash of whatever string arrived, which would silently split one home's locks in two.
 *
 * Losing this directory is safe by construction: a reboot or the OS's temp sweep only removes state whose writers
 * are gone. (macOS's periodic sweep of `/tmp` removes entries left untouched for days; nothing kept here is held that
 * long.)
 */
import { createHash } from "node:crypto";
import { chmodSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";

import { errorMessage } from "#lib/errorMessage.js";
import { err, ok, type Result } from "#lib/result.js";

/** The environment variable a test lane sets to keep its runtime directories inside its own sandbox. */
export const RUNTIME_ROOT_VAR = "SLOPWEAVER_RUNTIME_ROOT";

/**
 * The directory the per-user root sits in: {@link RUNTIME_ROOT_VAR} when a test lane set it, else `/tmp`.
 *
 * The residue: two processes given DIFFERENT values each hold their own locks. That
 * takes a deliberate setting, unlike `TMPDIR`, which a sandbox sets unasked — nothing but the test lanes' setup sets
 * this variable. Closing it would mean no override at all, so tests could not keep their locks out of `/tmp`.
 *
 * @returns the parent of `slopweaver-<uid>`
 */
function runtimeParent(): string {
  const override = process.env[RUNTIME_ROOT_VAR];
  if (override !== undefined && override !== "") {
    return override;
  }
  return "/tmp";
}

/** The one way finding a home's runtime directory fails, carrying what was attempted and why it stopped. */
export interface RuntimeDirectoryError {
  readonly code: "RUNTIME_DIRECTORY_UNAVAILABLE";
  readonly message: string;
}

/**
 * The refusal, in one spelling.
 *
 * @param why what went wrong, finishing "the runtime directory is unavailable: …"
 * @returns the typed error
 */
function unavailable({ why }: { why: string }): RuntimeDirectoryError {
  return { code: "RUNTIME_DIRECTORY_UNAVAILABLE", message: `the runtime directory is unavailable: ${why}` };
}

/** Owner-only, as every directory here is. */
const DIRECTORY_MODE = 0o700;

/**
 * This user's own `slopweaver-<uid>` directory under `/tmp`, made `0700` when absent and refused when
 * it is a link, not a directory, not this user's, or open to anyone else.
 *
 * @returns the directory, or why it cannot be trusted
 */
function userRuntimeRoot(): Result<string, RuntimeDirectoryError> {
  const uid = process.getuid?.();
  if (uid === undefined) {
    return err(unavailable({ why: "this platform has no user id to key it by" }));
  }
  const root = join(runtimeParent(), `slopweaver-${String(uid)}`);
  try {
    mkdirSync(root, { mode: DIRECTORY_MODE, recursive: true });
    const stats = lstatSync(root);
    if (!stats.isDirectory()) {
      return err(unavailable({ why: `${root} is not a directory` }));
    }
    if (stats.uid !== uid) {
      return err(unavailable({ why: `${root} belongs to user ${String(stats.uid)}, not ${String(uid)}` }));
    }
    if ((stats.mode & 0o077) !== 0) {
      return err(unavailable({ why: `${root} is open to other users (mode ${(stats.mode & 0o777).toString(8)})` }));
    }
  } catch (cause) {
    return err(unavailable({ why: `${root}: ${errorMessage({ error: cause })}` }));
  }
  return ok(root);
}

/**
 * Whether a path is an outer directory or anything under it. Measured by `relative`, never a prefix, so a home of `/`
 * contains everything.
 *
 * @param outer the containing directory's real path
 * @param path the real path judged
 * @returns true when `path` is `outer` or below it
 */
function isWithin({ outer, path }: { outer: string; path: string }): boolean {
  const fromOuter = relative(outer, path);
  return fromOuter === "" || (!fromOuter.startsWith("..") && !isAbsolute(fromOuter));
}

/**
 * The real path a directory would have once made: its nearest existing ancestor resolved through every link, with
 * the missing tail appended. Nothing is created.
 *
 * @param path the directory, absent or present
 * @returns its real path as it would be
 */
function plannedRealPath({ path }: { path: string }): string {
  const missing: string[] = [];
  let probe = resolve(path);
  for (;;) {
    try {
      return join(realpathSync(probe), ...missing.toReversed());
    } catch {
      const up = dirname(probe);
      if (up === probe) {
        return resolve(path);
      }
      missing.push(basename(probe));
      probe = up;
    }
  }
}

/**
 * The key one home's per-home directories are named by: the first 32 hex characters of the SHA-256 of its REAL path,
 * so two homes never share one and two spellings of one home always do. Shared with `./cacheHome.ts`'s per-home
 * children; `hooks/lib/state-runtime.sh` computes the same key in bash, and `desktop/src/triageRuntime.ts` mirrors it
 * under a contract test that holds the two to agreement.
 *
 * @param realHome the home's real path, already resolved through every link
 * @returns the 32-character hex key
 */
export function homeKeyOf({ realHome }: { realHome: string }): string {
  return createHash("sha256").update(realHome, "utf8").digest("hex").slice(0, 32);
}

/**
 * The runtime directory for one home, made owner-only when absent.
 *
 * @param home the Slopweaver home whose process-lifetime state is meant
 * @returns `/tmp/slopweaver-<uid>/<home key>`, or why it could not be made or trusted
 */
export function homeRuntimeDir({ home }: { home: string }): Result<string, RuntimeDirectoryError> {
  let real: string;
  try {
    real = realpathSync(home);
  } catch (cause) {
    return err(unavailable({ why: `the home ${home} has no real path: ${errorMessage({ error: cause })}` }));
  }
  // An override inside the home would put the home's process-lifetime state back in it, so the parent is judged
  // BEFORE the root is made — refusing after `mkdir` would already have written into the home.
  const parent = runtimeParent();
  if (isWithin({ outer: real, path: plannedRealPath({ path: parent }) })) {
    return err(unavailable({ why: `${parent} is inside the home ${real}` }));
  }
  const root = userRuntimeRoot();
  if (root.isErr()) {
    return err(root.error);
  }
  // Judged again on what now exists, so a link planted at the root is caught too.
  if (isWithin({ outer: real, path: realpathSync(root.value) })) {
    return err(unavailable({ why: `${root.value} is inside the home ${real}` }));
  }
  const directory = join(root.value, homeKeyOf({ realHome: real }));
  try {
    mkdirSync(directory, { mode: DIRECTORY_MODE, recursive: true });
    // Refused when it is a link or anything but a directory, which would carry every lock to wherever it points,
    // the home included. The residue: a process of THIS user swapping the
    // directory for a link between this check and a lock's write still wins. That is out of
    // reach by construction — the `0700` root admits no other user, and this user's own processes can already write
    // the home directly — so the check stops a stale or planted link, not a racer holding the same uid.
    if (!lstatSync(directory).isDirectory()) {
      return err(unavailable({ why: `${directory} is not a directory` }));
    }
    chmodSync(directory, DIRECTORY_MODE);
  } catch (cause) {
    return err(unavailable({ why: `${directory}: ${errorMessage({ error: cause })}` }));
  }
  return ok(directory);
}

/**
 * Where a home's process-lifetime operation locks are made: `<runtime>/operation-locks`, handed to
 * `acquireOperationLock`'s `directory` (`./admit/operationLock.ts`).
 *
 * @param home the Slopweaver home
 * @returns the lock directory (made by the lock itself on first use), or why the runtime directory is unavailable
 */
export function runtimeLockDir({ home }: { home: string }): Result<string, RuntimeDirectoryError> {
  return homeRuntimeDir({ home }).map((directory) => join(directory, "operation-locks"));
}

/**
 * Where this USER's machine-wide operation locks are made: `<root>/user-locks`, one directory for every home. A lock
 * here excludes across homes, which a per-home lock cannot — the local Supabase stack is one per Docker daemon, so
 * two homes reconciling it must see one another (`./store/lock/edge.ts` `holdStackLock`).
 *
 * @returns the lock directory (made by the lock itself on first use), or why the runtime directory is unavailable
 */
export function userRuntimeLockDir(): Result<string, RuntimeDirectoryError> {
  return userRuntimeRoot().map((root) => join(root, "user-locks"));
}

/**
 * Where a home's cmux stamps are written: what the seats' calls last heard (`./cmux/insideCalls.ts`) and the dialog
 * decline's claim (`./cmux/dialogRecovery.ts`). Each only means something inside one run of the cmux app, which a
 * reboot ends with this directory.
 *
 * @param home the Slopweaver home
 * @returns `<runtime>/cmux` (made by the first writer), or why the runtime directory is unavailable
 */
export function runtimeCmuxDir({ home }: { home: string }): Result<string, RuntimeDirectoryError> {
  return homeRuntimeDir({ home }).map((directory) => join(directory, "cmux"));
}

/**
 * The process-lifetime files that once lived under `$SLOPWEAVER_HOME/live`, each now a path under the home's runtime
 * directory. Every one is meaningful only while the process or boot that wrote it lives, and every reader already
 * treats an absent file as cold state, so a reboot or the OS's temp sweep loses nothing a reader relies on.
 */
export interface LiveRuntimePaths {
  /**
   * `<runtime>/browser-sessions` — one `<id>/` per OPEN `slopweaver browser` interaction session: its record, the
   * private workspace the terminal client runs in, and the evidence each action filed. Deleted when the session
   * closes (`./browser/interactionSessionStore.ts`).
   */
  readonly browserSessionsDir: string;
  /**
   * `<runtime>/claude-usage` — one `<alias>.json` per Claude plan: the newest weekly reading `claude gauge` or a
   * `claude watch` tick took of it. The seat check judges a limited plan's running seat against it, and a reboot ends
   * every such seat; the next reading rewrites it (`./claude/planUsageSnapshotStore.ts`). `hooks/lib/seat-pass.sh`
   * spells the same path.
   */
  readonly claudeUsageSnapshotsDir: string;
  /**
   * `<runtime>/codex-pass-reservations.json` — one row per Codex pass still running on a usage-limited account, each
   * expiring on its own (`./codex/passReservationStore.ts`).
   */
  readonly codexPassReservationsJson: string;
  /**
   * `<runtime>/detective-waves` — one `<askKey>/<wave>/` per running detective wave: the briefs it hands its detectives
   * and the `report-*.md` each detective session writes with its own Write tool. Working material for a wave in
   * flight; the wave's record is the `slack-detective-waves` store row.
   */
  readonly detectiveWavesDir: string;
  /** `<runtime>/fseventsd-onset` — the fseventsd onset monitor's own markers (`./monitor/fseventsdOnset/onset.ts`). */
  readonly fseventsdOnsetDir: string;
  /** How the standing Slack listener's CURRENT arm is run and watched (`./live/listen/supervise/store.ts`). */
  readonly listener: {
    /** `<runtime>/listener/arm.json` — the current detached listener's pid, arm id and per-arm log path. */
    readonly armJson: string;
    /** `<runtime>/listener/heartbeat.json` — the beat the listener rewrites whole on every interval. */
    readonly heartbeatJson: string;
    /** `<runtime>/listener/logs` — one `<armId>.log` per arm. */
    readonly logsDir: string;
  };
  /**
   * `<runtime>/metrics-push` — one `<recipeId>/<utcDay>.json` series payload per metrics-push firing: the file
   * `datadog produce --out` writes and `datadog submit --series` reads, handed between the two subprocesses. The
   * durable copy of what was sent is the `recipe-metrics-push` store row.
   */
  readonly metricsPushHandoffDir: string;
  /**
   * `<runtime>/plan-connections` — one `<provider>.json` per plan sign-in the Settings modal started, and one
   * `<id>.cancel` marker while a Cancel is pending (`./plans/connectionStore.ts`).
   */
  readonly planConnectionsDir: string;
  /** `<runtime>/poll-gate` — one `<session-id>.json` per session: the poll gate's memory (`./admit/pollGateStore.ts`). */
  readonly pollGateDir: string;
  /**
   * `<runtime>/seat-pass` — one `<session-id>` marker per seat the seat check passed on a plan (`./claude/seatPass.ts`).
   * `hooks/lib/seat-pass.sh` spells the same path.
   */
  readonly seatPassDir: string;
  /** `<runtime>/spawn-backoff.json` — the fleet-wide spawn backoff (`./live/machine/spawnBackoffStore.ts`). */
  readonly spawnBackoffJson: string;
  /**
   * `<runtime>/respawn-pending.json` — the loop respawn booted but not yet confirmed
   * (`./live/standing/respawnStore.ts`).
   */
  readonly standingRespawnPendingJson: string;
  /**
   * `<runtime>/turn-drops` — one `<askKey>/` per Slack ask under review: the `packet.md` a reviewer session opens
   * (rebuilt from the `slack-review-packets` row), the `verdict.json` it writes with its own Write tool, and the
   * `verdict-claim-*` rename that claims it. A claimed verdict is ingested into `slack-review-verdicts` and removed.
   */
  readonly turnDropsDir: string;
}

/**
 * Every process-lifetime path under one home's runtime directory. Pure.
 *
 * @param directory the home's runtime directory, from {@link homeRuntimeDir}
 * @returns the paths, none of them created
 */
export function liveRuntimePathsUnder({ directory }: { directory: string }): LiveRuntimePaths {
  return {
    browserSessionsDir: join(directory, "browser-sessions"),
    claudeUsageSnapshotsDir: join(directory, "claude-usage"),
    codexPassReservationsJson: join(directory, "codex-pass-reservations.json"),
    detectiveWavesDir: join(directory, "detective-waves"),
    fseventsdOnsetDir: join(directory, "fseventsd-onset"),
    listener: {
      armJson: join(directory, "listener", "arm.json"),
      heartbeatJson: join(directory, "listener", "heartbeat.json"),
      logsDir: join(directory, "listener", "logs"),
    },
    metricsPushHandoffDir: join(directory, "metrics-push"),
    planConnectionsDir: join(directory, "plan-connections"),
    pollGateDir: join(directory, "poll-gate"),
    seatPassDir: join(directory, "seat-pass"),
    spawnBackoffJson: join(directory, "spawn-backoff.json"),
    standingRespawnPendingJson: join(directory, "respawn-pending.json"),
    turnDropsDir: join(directory, "turn-drops"),
  };
}

/**
 * Every process-lifetime path for one home, under its runtime directory (made owner-only when absent).
 *
 * @param home the Slopweaver home
 * @returns the paths, or why the runtime directory is unavailable
 */
export function liveRuntimePaths({ home }: { home: string }): Result<LiveRuntimePaths, RuntimeDirectoryError> {
  return homeRuntimeDir({ home }).map((directory) => liveRuntimePathsUnder({ directory }));
}

/** The two records `claude watch` keeps about the current boot, each a path under `<runtime>/claude-watch`. */
export interface ClaudeWatchRuntimePaths {
  /** When each credential store was last refreshed, so the next tick knows which are due (`./claude/keepAlive.ts`). */
  readonly keepAliveJson: string;
  /** The running standing watch's own pid, checkout and last tick (`./claude/watchSession.ts`). */
  readonly watchSessionJson: string;
}

/**
 * Where `claude watch` keeps its two process-lifetime records: `<runtime>/claude-watch/keep-alive.json` and
 * `watch-session.json`.
 *
 * Both are safe to lose, which is why they live here and not in the store. A missing watch-session record
 * reads as "no recorded watch", and the process table stays the authority on whether one runs. A missing
 * keep-alive record makes every store DUE for consideration, and a due store is still refreshed only when its
 * own credential is inside its refresh window and the touch guard clears it (`./claude/keepAliveTouch.ts`,
 * `./claude/watchTouchGuard.ts`), so a reboot costs one keychain read per store and nothing else.
 *
 * @param home the Slopweaver home the watch runs for
 * @returns both paths (the directory is made by the first writer), or why the runtime directory is unavailable
 */
export function claudeWatchRuntimePaths({
  home,
}: {
  home: string;
}): Result<ClaudeWatchRuntimePaths, RuntimeDirectoryError> {
  return homeRuntimeDir({ home }).map((directory) => ({
    keepAliveJson: join(directory, "claude-watch", "keep-alive.json"),
    watchSessionJson: join(directory, "claude-watch", "watch-session.json"),
  }));
}

/** Where the floating note's process-lifetime files sit, each a path under `<runtime>/hand`. */
export interface HandRuntimePaths {
  /** `<runtime>/hand`, the parent of everything below. */
  readonly root: string;
  /** Each step's `.want`, each panel's `.beat` and `.beat.pid`, each raise's `.slot` and `.failed`, and `slot.lock/`. */
  readonly liveDir: string;
  /** The answers a note, a settle or a CLI press leaves (`./hand/note/markers.ts`), kind answers included. */
  readonly dismissDir: string;
  /** The desktop shell's triage projection, which a note's Pause timer and Triage off buttons read. */
  readonly triageStateJson: string;
  /** Where a note's triage press lands for the desktop shell to take. */
  readonly triageCommandsDir: string;
  /** The browser relay's scratch for a recheck probe (`./hand/recheckProbes.ts`). */
  readonly recheckDir: string;
}

/**
 * Where the floating note keeps what only means something while its panels and the processes raising them run:
 * `<runtime>/hand/{live,dismiss,triage/state.json,triage/commands,recheck}`. A reboot ends every panel, so losing
 * any of it takes nothing a running note still needs. `desktop/src/triageRuntime.ts` spells the triage half itself.
 *
 * @param home the Slopweaver home the notes belong to
 * @returns every path (each directory is made by its first writer), or why the runtime directory is unavailable
 */
export function handRuntimePaths({ home }: { home: string }): Result<HandRuntimePaths, RuntimeDirectoryError> {
  return homeRuntimeDir({ home }).map((directory) => {
    const root = join(directory, "hand");
    return {
      dismissDir: join(root, "dismiss"),
      liveDir: join(root, "live"),
      recheckDir: join(root, "recheck"),
      root,
      triageCommandsDir: join(root, "triage", "commands"),
      triageStateJson: join(root, "triage", "state.json"),
    };
  });
}
