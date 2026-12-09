/**
 * The process-lifetime files that left `$SLOPWEAVER_HOME/live` (`../../stateRuntime.ts`'s `liveRuntimePaths`): every
 * one resolves under the home's runtime directory, none under the home, and two homes never share one.
 *
 * `TMPDIR` and the runtime root are this file's own sandbox (`../setup-temp-root.ts`).
 */
import { createHash } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, relative } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../lib/result.js";
import { homeKeyOf, homeRuntimeDir, liveRuntimePaths, liveRuntimePathsUnder } from "../../stateRuntime.js";

let home: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "runtime-live-home-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/**
 * Every leaf path of a nested path record, in key order.
 *
 * @returns each string the record holds, however deep
 */
function leaves({ record }: { record: Record<string, unknown> }): string[] {
  return Object.values(record).flatMap((value) =>
    typeof value === "string" ? [value] : leaves({ record: value as Record<string, unknown> }),
  );
}

describe("homeKeyOf", () => {
  it("is the first 32 hex characters of the SHA-256 of the real path", () => {
    expect(homeKeyOf({ realHome: "/Users/acme/.slopweaver" })).toBe(
      createHash("sha256").update("/Users/acme/.slopweaver", "utf8").digest("hex").slice(0, 32),
    );
    expect(homeKeyOf({ realHome: "/Users/acme/.slopweaver" })).toHaveLength(32);
  });
});

describe("liveRuntimePathsUnder", () => {
  it("names every process-lifetime file under the directory it is handed", () => {
    expect(liveRuntimePathsUnder({ directory: "/run/x" })).toEqual({
      browserSessionsDir: "/run/x/browser-sessions",
      claudeUsageSnapshotsDir: "/run/x/claude-usage",
      codexPassReservationsJson: "/run/x/codex-pass-reservations.json",
      detectiveWavesDir: "/run/x/detective-waves",
      fseventsdOnsetDir: "/run/x/fseventsd-onset",
      listener: {
        armJson: "/run/x/listener/arm.json",
        heartbeatJson: "/run/x/listener/heartbeat.json",
        logsDir: "/run/x/listener/logs",
      },
      metricsPushHandoffDir: "/run/x/metrics-push",
      planConnectionsDir: "/run/x/plan-connections",
      pollGateDir: "/run/x/poll-gate",
      seatPassDir: "/run/x/seat-pass",
      spawnBackoffJson: "/run/x/spawn-backoff.json",
      standingRespawnPendingJson: "/run/x/respawn-pending.json",
      turnDropsDir: "/run/x/turn-drops",
    });
  });
});

describe("liveRuntimePaths", () => {
  it("roots every leaf in the home's runtime directory and none in the home", () => {
    const directory = unwrap(homeRuntimeDir({ home }));
    const paths = unwrap(liveRuntimePaths({ home }));
    const all = leaves({ record: { ...paths } });
    expect(all.length).toBeGreaterThan(0);
    expect(all.filter((path) => relative(directory, path).startsWith(".."))).toEqual([]);
    expect(all.filter((path) => !relative(realpathSync(home), path).startsWith(".."))).toEqual([]);
    expect(paths.pollGateDir).toBe(join(directory, "poll-gate"));
  });

  it("gives two homes two directories", () => {
    const other = mkdtempSync(join(tmpdir(), "runtime-live-other-"));
    const mine = unwrap(liveRuntimePaths({ home })).seatPassDir;
    const theirs = unwrap(liveRuntimePaths({ home: other })).seatPassDir;
    rmSync(other, { force: true, recursive: true });
    expect(mine).not.toBe(theirs);
  });

  it("refuses a home with no real path rather than hashing the string it was given", () => {
    const missing = join(home, "absent");
    const refused = unwrapErr(liveRuntimePaths({ home: missing }));
    expect(refused.code).toBe("RUNTIME_DIRECTORY_UNAVAILABLE");
    expect(refused.message).toContain("has no real path");
  });
});
