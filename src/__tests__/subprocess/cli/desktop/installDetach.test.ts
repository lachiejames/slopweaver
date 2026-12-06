/**
 * The property a fake cannot show for `desktop install` from an app-hosted seat: the child the hand-off launches runs
 * in a process group of its own — so the app ending the seat's group on quit misses it — without the app's session
 * key, on this checkout's code, still running after the launch has returned, with its output in the log. No install,
 * Electron or `open` is run: the child is a shell that reports what it was given.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import {
  detachedDesktopInstallEnvironment,
  machineDesktopInstallDetachSeams,
} from "../../../../cli/commands/desktop/installDetach.js";
import { launchDetachedProcess } from "../../../../lib/detachedProcess.js";
import { unwrap, unwrapErr } from "../../../../lib/result.js";

let dir = "";

afterEach(() => {
  rmSync(dir, { force: true, recursive: true });
});

/** What the child shell records, one field a line, after a pause long enough to outlast the launch. */
const REPORT =
  '/bin/sleep 1; { /bin/ps -o pgid= -p $$; echo "app=${SLOPWEAVER_APP_SESSION_ID-unset}"; echo "cli=$SLOPWEAVER_CLI_DIR"; } >"$0.tmp"; ' +
  '/bin/mv "$0.tmp" "$0"; echo to-stdout; echo to-stderr >&2';

describe("machineDesktopInstallDetachSeams().launch", () => {
  it("starts the child in its own process group, without the app's key, pinned to this checkout", async () => {
    dir = mkdtempSync(join(tmpdir(), "install-detach-"));
    const report = join(dir, "report");
    const log = join(dir, "install.log");
    const env = detachedDesktopInstallEnvironment({
      env: { ...process.env, SLOPWEAVER_APP_SESSION_ID: "3a049964" },
      codeRoot: dir,
    });
    const startedMs = Date.now();
    unwrap(
      machineDesktopInstallDetachSeams().launch({
        argv: ["/bin/sh", "-c", REPORT, report],
        cwd: dir,
        env,
        logPath: log,
      }),
    );
    expect(Date.now() - startedMs).toBeLessThan(900);
    expect(existsSync(report)).toBe(false);
    const lines = (await waitForContent({ path: report, withinMs: 5_000 })).trim().split("\n");
    const ownPgid = execFileSync("/bin/ps", ["-o", "pgid=", "-p", String(process.pid)], { encoding: "utf8" }).trim();
    expect(lines[0]!.trim()).toMatch(/^\d+$/u);
    expect(lines[0]!.trim()).not.toBe(ownPgid);
    expect(lines.slice(1)).toEqual(["app=unset", `cli=${dir}`]);
    expect(await waitForContent({ path: log, withinMs: 5_000, until: "to-stderr\n" })).toBe("to-stdout\nto-stderr\n");
  });

  it("finds the code root from the running module, never the working directory", () => {
    dir = mkdtempSync(join(tmpdir(), "install-detach-"));
    const before = process.cwd();
    process.chdir(dir);
    try {
      expect(machineDesktopInstallDetachSeams().codeRoot()).toBe(resolve(import.meta.dirname, "../../../../.."));
    } finally {
      process.chdir(before);
    }
  });

  it("refuses a launcher that is not there, naming the log no install will write", () => {
    dir = mkdtempSync(join(tmpdir(), "install-detach-"));
    const log = join(dir, "install.log");
    const launcher = join(dir, "bin", "slopweaver");
    const refused = machineDesktopInstallDetachSeams().launch({ argv: [launcher], cwd: dir, env: {}, logPath: log });
    expect(unwrapErr(refused)).toEqual({
      code: "DETACHED_LAUNCH_FAILED",
      logPath: log,
      message:
        `could not hand the install to a process outside this app-hosted session (the launcher is not an executable ` +
        `file: ${launcher}), so no install started and the installed app was not touched; its output would have gone ` +
        `to ${log}`,
    });
  });
});

describe("launchDetachedProcess", () => {
  it("reports a refusal through the calling domain's own factories, never an error type of its own", () => {
    dir = mkdtempSync(join(tmpdir(), "install-detach-"));
    const errors = {
      commandNotAbsolute: ({ command }: { command: string }) => `not absolute: ${command}`,
      commandNotExecutable: ({ command }: { command: string }) => `not executable: ${command}`,
      launchFailed: ({ detail }: { detail: string }) => `launch failed: ${detail}`,
    };
    const common = { claimPath: undefined, cwd: dir, env: {}, errors, logPath: "/dev/null", shellName: "test" };
    expect(unwrapErr(launchDetachedProcess({ ...common, argv: ["eval", "x"] }))).toBe("not absolute: eval");
    expect(unwrapErr(launchDetachedProcess({ ...common, argv: [dir] }))).toBe(`not executable: ${dir}`);
  });

  it("runs a command whose exec fails with no claim to hand back, leaving the log to say why", async () => {
    dir = mkdtempSync(join(tmpdir(), "install-detach-"));
    const log = join(dir, "log");
    unwrap(
      launchDetachedProcess({
        argv: ["/bin/sh", "-c", "echo before-exit; exit 127"],
        claimPath: undefined,
        cwd: dir,
        env: process.env,
        errors: { commandNotAbsolute: () => "a", commandNotExecutable: () => "b", launchFailed: () => "c" },
        logPath: log,
        shellName: "test",
      }),
    );
    expect(await waitForContent({ path: log, withinMs: 5_000 })).toBe("before-exit\n");
  });
});

/** Poll for a file to carry content (ending with `until` when given), bounded, so a broken launch fails, never hangs. */
async function waitForContent({
  path,
  withinMs,
  until,
}: {
  path: string;
  withinMs: number;
  until?: string;
}): Promise<string> {
  const read = (): string => (existsSync(path) ? readFileSync(path, "utf8") : "");
  const done = (): boolean => (until === undefined ? read().length > 0 : read().endsWith(until));
  const deadline = Date.now() + withinMs;
  while (Date.now() < deadline && !done()) {
    await new Promise((settle) => setTimeout(settle, 50));
  }
  return read();
}
