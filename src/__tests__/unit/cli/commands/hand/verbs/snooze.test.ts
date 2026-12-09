/**
 * `hand snooze`: the note closed until a time the owner chose with the step left open, and the store failures and
 * arguments it refuses.
 */
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runHandList } from "../../../../../../cli/commands/hand/list.js";
import { runHandPost } from "../../../../../../cli/commands/hand/post.js";
import { runHandSnooze } from "../../../../../../cli/commands/hand/snooze.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../../../../../cli/exitCodes.js";
import type { NoteCommand } from "../../../../../../hand/note/raise.js";
import { unwrap } from "../../../../../../lib/result.js";
import { stateHomePaths } from "../../../../../../stateHome.js";
import { handRuntimePaths } from "../../../../../../stateRuntime.js";
import { memoryHandStatePorts, unavailableHandSingletonPorts } from "../../../../../handSingletonStoresFixture.js";
import { freshHand, handHarness } from "./harness.js";

/** The same in-memory stores every `deps()` this file builds is handed, read back here. */
const STORES = memoryHandStatePorts();

let home = "";

/** The directory the note's presses land in, for the current home. */
function dismissDir(): string {
  return unwrap(handRuntimePaths({ home })).dismissDir;
}
let out: string[] = [];
let diagnostics: string[] = [];
let commands: NoteCommand[] = [];
let looked: string[] = [];

const { deps, post } = handHarness({ state: () => ({ commands, diagnostics, home, looked, out }) });

beforeEach(() => {
  ({ commands, diagnostics, home, looked, out } = freshHand());
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("hand snooze", () => {
  it("refuses out loud when the snooze store will not write, leaving the note UP rather than down with no wake time", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    const down = deps({ ports: { snoozes: unavailableHandSingletonPorts().snoozes } });
    expect(await runHandSnooze({ deps: down, rest: ["gcloud-signin", "--for", "1h", "--home", home] })).toBe(
      EXIT_ERROR,
    );
    expect(diagnostics[0]).toContain("for the hand-snoozes register");
    expect(existsSync(join(dismissDir(), "gcloud-signin.snooze-1h"))).toBe(false);
  });

  it("records no snooze when the push lane's memory will not take its departure, so no wake can land in a stale one", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    const down = deps({ ports: { pushLedger: unavailableHandSingletonPorts().pushLedger } });
    expect(await runHandSnooze({ deps: down, rest: ["gcloud-signin", "--for", "1h", "--home", home] })).toBe(
      EXIT_ERROR,
    );
    expect(unwrap(await STORES.snoozes.stands({ home, id: "gcloud-signin" }))).toBe(false);
    expect(existsSync(join(dismissDir(), "gcloud-signin.snooze-1h"))).toBe(false);
  });

  it("writes nothing under the home's retired snooze directory or push ledger", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    expect(await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] })).toBe(EXIT_OK);
    expect(existsSync(stateHomePaths({ home }).handSnoozesDir)).toBe(false);
    expect(existsSync(stateHomePaths({ home }).handPushedJsonl)).toBe(false);
    expect(unwrap(await STORES.snoozes.find({ home, id: "gcloud-signin" }))!.untilIso).toBe("2026-09-19T06:01:07.803Z");
  });

  it("closes the window until a time the owner chose and leaves the step OPEN, marked snoozed on the list", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    out = [];
    expect(await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] })).toBe(EXIT_OK);
    expect(out).toEqual(["hand snooze: gcloud-signin snoozed until Sat 16:01 — still open, the note comes back then"]);
    expect(existsSync(join(dismissDir(), "gcloud-signin.snooze-1h"))).toBe(true);
    out = [];
    await runHandList({ deps: deps(), rest: ["--home", home] });
    expect(out[0]).toBe("gcloud-signin  Sign in to Google Cloud so the monitor deploy can finish");
    expect(out[3]).toBe("    snoozed until Sat 16:01");
    out = [];
    await runHandList({ deps: deps(), rest: ["--home", home, "--json"] });
    expect(JSON.parse(out[0]!).snoozedUntil).toBe("2026-09-19T06:01:07.803Z");
  });

  it("draws nothing on an identical re-post while the snooze holds, and keeps the snooze", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] });
    await runHandList({ deps: deps(), rest: ["--home", home] });
    commands = [];
    out = [];
    expect(await runHandPost({ deps: deps(), rest: post() })).toBe(EXIT_OK);
    expect(out.some((line) => line.includes("snoozed until Sat 16:01 — its note comes back then"))).toBe(true);
    expect(commands).toEqual([]);
    expect(unwrap(await STORES.snoozes.stands({ home, id: "gcloud-signin" }))).toBe(true);
  });

  it("refuses the list, exit 1, while the snooze store will not answer, rather than printing every card awake", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    out = [];
    diagnostics = [];
    const down = deps({ ports: { snoozes: unavailableHandSingletonPorts().snoozes } });
    expect(await runHandList({ deps: down, rest: ["--home", home, "--json"] })).toBe(EXIT_ERROR);
    expect(out).toEqual([]);
    expect(diagnostics.at(-1)).toContain("for the hand-snoozes register");
  });

  it("draws no note on a post while the snooze store will not answer, saying why", async () => {
    commands = [];
    out = [];
    const down = deps({ ports: { snoozes: unavailableHandSingletonPorts().snoozes } });
    expect(await runHandPost({ deps: down, rest: post() })).toBe(EXIT_OK);
    expect(commands).toEqual([]);
    expect(out.some((line) => line.startsWith("  note: ") && line.includes("for the hand-snoozes register"))).toBe(
      true,
    );
  });

  it("keeps the owner's LATEST press when an older one a store failure kept is read beside it", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    expect(await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] })).toBe(EXIT_OK);
    writeFileSync(join(dismissDir(), "gcloud-signin.snooze-tomorrow"), "2026-09-19T04:01:07.803Z\n");
    out = [];
    await runHandList({ deps: deps(), rest: ["--home", home, "--json"] });
    expect(JSON.parse(out[0]!).snoozedUntil).toBe("2026-09-19T06:01:07.803Z");
    expect(existsSync(join(dismissDir(), "gcloud-signin.snooze-tomorrow"))).toBe(false);
    expect(existsSync(join(dismissDir(), "gcloud-signin.snooze-1h"))).toBe(false);
  });

  it("prints the snooze as one JSON line, settling nothing", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    out = [];
    expect(
      await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "tomorrow", "--home", home, "--json"] }),
    ).toBe(EXIT_OK);
    expect(JSON.parse(out[0]!)).toEqual({
      choice: "tomorrow",
      id: "gcloud-signin",
      settled: false,
      untilIso: "2026-09-19T23:00:00.000Z",
    });
  });

  it("refuses a choice that is not one of the band's, and a missing id, as usage", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    expect(await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "forever", "--home", home] })).toBe(
      EXIT_USAGE,
    );
    expect(diagnostics[0]).toBe("hand snooze: --for must be one of 1h, 3h, tomorrow");
    diagnostics = [];
    expect(await runHandSnooze({ deps: deps(), rest: ["--for", "1h", "--home", home] })).toBe(EXIT_USAGE);
    expect(diagnostics[0]).toBe("hand snooze: name exactly one step id");
  });

  it("refuses an id nothing open carries", async () => {
    expect(await runHandSnooze({ deps: deps(), rest: ["nope", "--for", "1h", "--home", home] })).toBe(EXIT_ERROR);
    expect(diagnostics[0]).toContain("no open hand step carries the id nope");
  });
});
