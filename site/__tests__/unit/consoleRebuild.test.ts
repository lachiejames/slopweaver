/*
 * Reading a console child's stderr for a rebuild wait it never got past. The lines are the exact ones
 * `src/builtCli/invocationGuard.ts` prints, which `src/__tests__/unit/builtCli/invocationGuard.test.ts` pins on its
 * side, so a reworded line there fails a test on each side rather than silently reading every rebuild as a store fault.
 */
import { describe, expect, it } from "vitest";

import {
  REBUILD_EXPIRED_OPENING,
  REBUILD_LANDED_OPENING,
  REBUILD_NO_TIME_OPENING,
  REBUILD_WAITING_OPENING,
  unresolvedConsoleRebuild,
} from "../../lib/consoleRebuild";

const WAITING =
  "slopweaver: [stale-build] this build is stale; this console read waits up to 17.5s for a rebuild to land.";
const EXPIRED = "slopweaver: [stale-build] this console read waited 17.5s for a rebuild, and no fresh build landed.";
const NO_TIME =
  "slopweaver: [stale-build] this console read had no time left inside its caller's 10s bound to wait for a rebuild.";
const LANDED =
  "slopweaver: [stale-build] a rebuild landed 500ms into this console read — restarting on the fresh build.";
const REFUSAL =
  "slopweaver <any verb> blocked because the built CLI in this checkout no longer describes the source beside it, so a verdict it gives is about code nobody is editing (src/a.ts is 21 bytes, 20 at build time — rebuild with `slopweaver dev build`).";
const HATCH = "slopweaver: [stale-build] override in force — src/a.ts is 21 bytes, 20 at build time.";

describe("unresolvedConsoleRebuild", () => {
  it("reads a child killed mid-wait, one whose wait ran out, and one left no time as unresolved rebuilds", () => {
    const stderrs = [`${WAITING}\n`, `${WAITING}\n${EXPIRED}\n${REFUSAL}\n`, `${NO_TIME}\n${REFUSAL}\n`];
    expect(stderrs.map((stderr) => unresolvedConsoleRebuild({ stderr }))).toEqual([true, true, true]);
  });

  it("reads a landed rebuild, a hatch override, a bare refusal and unrelated stderr as no unresolved rebuild", () => {
    const stderrs = [
      `${WAITING}\n${LANDED}\nthe store said no\n`,
      `${LANDED}\n`,
      `${HATCH}\nverb failed\n`,
      `${REFUSAL}\n`,
      "",
      "a verb quoting [stale-build] this console read in its own words\n",
      "slopweaver: [stale-build] this console read encountered an unrelated error.\n",
    ];
    expect(stderrs.map((stderr) => unresolvedConsoleRebuild({ stderr }))).toEqual([
      false,
      false,
      false,
      false,
      false,
      false,
      false,
    ]);
  });

  it("pins the four openings the built CLI's guard prints", () => {
    expect([REBUILD_WAITING_OPENING, REBUILD_EXPIRED_OPENING, REBUILD_NO_TIME_OPENING, REBUILD_LANDED_OPENING]).toEqual(
      [
        "slopweaver: [stale-build] this build is stale; this console read waits up to ",
        "slopweaver: [stale-build] this console read waited ",
        "slopweaver: [stale-build] this console read had no time left inside its caller's ",
        "slopweaver: [stale-build] a rebuild landed ",
      ],
    );
  });
});
