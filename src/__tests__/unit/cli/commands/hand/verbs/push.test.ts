/**
 * `hand push`: one banner per arrival, silence once the owner knows, a snoozed step left out until it arrives again, and
 * a failed banner retried rather than retired.
 */
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { runHandPost } from "../../../../../../cli/commands/hand/post.js";
import { runHandPush } from "../../../../../../cli/commands/hand/push.js";
import { runHandSnooze } from "../../../../../../cli/commands/hand/snooze.js";
import { runHandWake } from "../../../../../../cli/commands/hand/wake.js";
import { EXIT_ERROR, EXIT_OK } from "../../../../../../cli/exitCodes.js";
import type { NoteCommand } from "../../../../../../hand/note/raise.js";
import { unwrap } from "../../../../../../lib/result.js";
import { stateHomePaths } from "../../../../../../stateHome.js";
import { handRuntimePaths } from "../../../../../../stateRuntime.js";
import { memoryHandStatePorts, unavailableHandSingletonPorts } from "../../../../../handSingletonStoresFixture.js";
import { inMemoryAskLedgers } from "../../../../../askLedgersFake.js";
import { NOW } from "./fixtures.js";
import { freshHand, handHarness } from "./harness.js";

/** The same in-memory stores every `deps()` this file builds is handed, read back here. */
const STORES = memoryHandStatePorts();

let home = "";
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

describe("hand push", () => {
  it("sends ONE banner on the first pass and is silent on the second", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    out = [];
    commands = [];
    expect(await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: deps(), rest: ["--home", home] })).toBe(
      EXIT_OK,
    );
    expect(out[0]).toBe("hand push: 1 new of 1 outstanding — sending one notification");
    const notify = commands.find((command) => command.file === "osascript")!;
    expect(notify.args.slice(4)).toEqual([
      "One step needs your hand",
      "Sign in to Google Cloud so the monitor deploy can finish",
      "The note is on screen, top right",
    ]);

    out = [];
    commands = [];
    expect(await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: deps(), rest: ["--home", home] })).toBe(
      EXIT_OK,
    );
    expect(out[0]).toBe("hand push: 1 outstanding, none new — the owner already knows, so nothing is sent");
    expect(commands).toEqual([]);
  });

  it("leaves a snoozed step out until its time comes, then hears it ARRIVE again", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] });
    out = [];
    expect(
      await runHandPush({
        askLedgers: inMemoryAskLedgers().ledgers,
        deps: deps(),
        rest: ["--home", home, "--dry-run"],
      }),
    ).toBe(EXIT_OK);
    expect(out[0]).toBe("hand push: nothing is waiting on the owner");
    out = [];
    const lapsed = deps({ nowIso: "2026-09-19T06:01:07.803Z" });
    expect(
      await runHandPush({
        askLedgers: inMemoryAskLedgers().ledgers,
        deps: lapsed,
        rest: ["--home", home, "--dry-run"],
      }),
    ).toBe(EXIT_OK);
    expect(out[0]).toBe("hand push: 1 new of 1 outstanding — sending one notification");
  });

  it("hears a step the owner was already pushed ARRIVE again when its snooze lapses with no pass in between", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    expect(await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: deps(), rest: ["--home", home] })).toBe(
      EXIT_OK,
    );
    await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] });
    const lapsed = deps({ nowIso: "2026-09-19T06:01:07.803Z" });
    expect(await runHandWake({ deps: lapsed, rest: ["--home", home] })).toBe(EXIT_OK);
    out = [];
    commands = [];
    expect(await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: lapsed, rest: ["--home", home] })).toBe(
      EXIT_OK,
    );
    expect(out[0]).toBe("hand push: 1 new of 1 outstanding — sending one notification");
    expect(commands.filter((command) => command.file === "osascript").length).toBe(1);
  });

  it("sends no banner and exits 1 while the snooze store will not answer, keeping the owner's press", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    const press = join(unwrap(handRuntimePaths({ home })).dismissDir, "gcloud-signin.snooze-1h");
    mkdirSync(dirname(press), { recursive: true });
    writeFileSync(press, `${NOW}\n`);
    out = [];
    diagnostics = [];
    commands = [];
    const down = deps({ ports: { snoozes: unavailableHandSingletonPorts().snoozes } });
    expect(await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: down, rest: ["--home", home] })).toBe(
      EXIT_ERROR,
    );
    expect(commands).toEqual([]);
    expect(out).toEqual([]);
    expect(diagnostics.at(-1)).toContain("the store could not be opened for the hand-snoozes register");
    expect(existsSync(press)).toBe(true);
    expect(unwrap(await STORES.pushLedger.read({ home })).ids).toEqual([]);
  });

  it("sends no banner and exits 1 while the push lane's memory will not answer, never re-pushing everything", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    out = [];
    diagnostics = [];
    commands = [];
    const down = deps({ ports: { pushLedger: unavailableHandSingletonPorts().pushLedger } });
    expect(await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: down, rest: ["--home", home] })).toBe(
      EXIT_ERROR,
    );
    expect(commands).toEqual([]);
    expect(out).toEqual([]);
    expect(diagnostics.at(-1)).toContain("the store could not be opened for the hand-push-state register");
  });

  it("holds a step out while its snooze entry stands but will not read, naming it", async () => {
    const retired = stateHomePaths({ home }).handSnoozesDir;
    mkdirSync(retired, { recursive: true });
    writeFileSync(join(retired, "gcloud-signin.json"), "{ torn\n");
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    out = [];
    diagnostics = [];
    commands = [];
    expect(await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: deps(), rest: ["--home", home] })).toBe(
      EXIT_OK,
    );
    expect(out[0]).toBe("hand push: nothing is waiting on the owner");
    expect(commands).toEqual([]);
    expect(diagnostics.some((line) => line.includes("gcloud-signin.json"))).toBe(true);
  });

  it("sends nothing and records nothing under --dry-run", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    out = [];
    commands = [];
    expect(
      await runHandPush({
        askLedgers: inMemoryAskLedgers().ledgers,
        deps: deps(),
        rest: ["--home", home, "--dry-run"],
      }),
    ).toBe(EXIT_OK);
    expect(out[1]).toBe("  not sent (--dry-run)");
    expect(commands).toEqual([]);
    out = [];
    await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: deps(), rest: ["--home", home, "--dry-run"] });
    expect(out[0]).toBe("hand push: 1 new of 1 outstanding — sending one notification");
  });

  it("says nothing is waiting on an install with an empty register", async () => {
    expect(await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: deps(), rest: ["--home", home] })).toBe(
      EXIT_OK,
    );
    expect(out[0]).toBe("hand push: nothing is waiting on the owner");
    expect(commands).toEqual([]);
  });

  it("RETRIES an arrival whose banner failed, instead of retiring it into the ledger", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    out = [];
    diagnostics = [];
    expect(
      await runHandPush({
        askLedgers: inMemoryAskLedgers().ledgers,
        deps: deps({ throws: true }),
        rest: ["--home", home],
      }),
    ).toBe(EXIT_ERROR);
    expect(diagnostics[0]).toBe(
      "hand push: the banner did not go out, so nothing was recorded — the next pass retries it",
    );
    expect(unwrap(await STORES.pushLedger.read({ home })).ids).toEqual([]);

    out = [];
    commands = [];
    expect(await runHandPush({ askLedgers: inMemoryAskLedgers().ledgers, deps: deps(), rest: ["--home", home] })).toBe(
      EXIT_OK,
    );
    expect(out[0]).toBe("hand push: 1 new of 1 outstanding — sending one notification");
    expect(commands.filter((command) => command.file === "osascript").length).toBe(1);
  });

  it("records a machine that has no banners at all, and exits 0 rather than erroring", async () => {
    await runHandPost({ deps: deps({ platform: "linux" }), rest: post({ tail: ["--quiet"] }) });
    out = [];
    expect(
      await runHandPush({
        askLedgers: inMemoryAskLedgers().ledgers,
        deps: deps({ platform: "linux" }),
        rest: ["--home", home],
      }),
    ).toBe(EXIT_OK);
    expect(out[1]).toContain("this is linux");
  });
});
