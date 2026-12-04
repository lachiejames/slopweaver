/**
 * A desktop build's inputs: the paths one commit's export carries, and whether two commits differ in them. Driven over
 * a scripted `git` passed in as the seam, so what is under test is the real comparison and its fail-closed edges.
 */
import { describe, expect, it } from "vitest";

import { err, ok, type Result, unwrap, unwrapErr } from "#lib/result.js";
import {
  buildInputPaths,
  buildInputsDiffer,
  literalPathspecs,
} from "../../../../../cli/commands/desktop/buildInputs.js";
import { type DesktopInstallError, DesktopInstallErrors } from "../../../../../desktop/errors.js";

const MANIFEST = JSON.stringify({ scripts: { build: "bash ../scripts/tsc-owner.sh -- tsc -p tsconfig.json" } });
const FROM = "1111111111111111111111111111111111111111";
const TO = "2222222222222222222222222222222222222222";

/** A scripted `git`: `show` answers the manifest, `diff` the given listing, each call recorded in `calls`. */
function gitSeam({
  show,
  diff,
}: {
  show: Result<string, DesktopInstallError>;
  diff: Result<string, DesktopInstallError>;
}): { seams: { run: (call: { args: readonly string[] }) => Result<string, DesktopInstallError> }; calls: string[] } {
  const calls: string[] = [];
  const run = (call: { args: readonly string[] }): Result<string, DesktopInstallError> => {
    calls.push(call.args.join(" "));
    return call.args[0] === "show" ? show : diff;
  };
  return { calls, seams: { run } };
}

const FAILED = DesktopInstallErrors.stepFailed({ command: "git", detail: "fatal: bad object" });

describe("buildInputPaths", () => {
  it("names desktop/ and every root path the committed manifest's scripts reach", () => {
    const { seams, calls } = gitSeam({ diff: ok(""), show: ok(MANIFEST) });
    expect(unwrap(buildInputPaths({ root: "/main", seams, sha: TO }))).toEqual(["desktop", "scripts/tsc-owner.sh"]);
    expect(calls).toEqual([`show ${TO}:desktop/package.json`]);
  });

  it("refuses a manifest that does not read, naming the commit it came from", () => {
    const { seams } = gitSeam({ diff: ok(""), show: ok("{") });
    expect(unwrapErr(buildInputPaths({ root: "/main", seams, sha: TO }))).toMatchObject({
      code: "STEP_FAILED",
      command: "git show 222222222:desktop/package.json",
    });
  });
});

describe("literalPathspecs", () => {
  it("marks each path literal, in order, so a path spelled like git magic selects itself", () => {
    expect(literalPathspecs({ paths: ["desktop", ":/foo"] })).toEqual([":(literal)desktop", ":(literal):/foo"]);
  });
});

describe("buildInputsDiffer", () => {
  it("reads the same inputs when git lists no differing path, diffing over the target's literal pathspecs", () => {
    const { seams, calls } = gitSeam({ diff: ok("\n"), show: ok(MANIFEST) });
    expect(buildInputsDiffer({ from: FROM, root: "/main", seams, to: TO })).toBe(false);
    expect(calls.at(-1)).toBe(`diff --name-only ${FROM} ${TO} -- :(literal)desktop :(literal)scripts/tsc-owner.sh`);
  });

  it("reads different inputs when git lists a path", () => {
    const { seams } = gitSeam({ diff: ok("desktop/src/main.ts\n"), show: ok(MANIFEST) });
    expect(buildInputsDiffer({ from: FROM, root: "/main", seams, to: TO })).toBe(true);
  });

  it("reads different inputs when the diff fails, so a comparison git cannot finish never passes a stage", () => {
    const { seams } = gitSeam({ diff: err(FAILED), show: ok(MANIFEST) });
    expect(buildInputsDiffer({ from: FROM, root: "/main", seams, to: TO })).toBe(true);
  });

  it("reads different inputs when the target's manifest cannot be read, and never diffs", () => {
    const { seams, calls } = gitSeam({ diff: ok(""), show: err(FAILED) });
    expect(buildInputsDiffer({ from: FROM, root: "/main", seams, to: TO })).toBe(true);
    expect(calls).toEqual([`show ${TO}:desktop/package.json`]);
  });
});
