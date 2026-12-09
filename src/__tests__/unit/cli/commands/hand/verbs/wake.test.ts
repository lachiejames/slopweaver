/**
 * `hand wake`: quiet while every snooze holds, the note raised and the snooze forgotten once one lapses, and a
 * failed launch kept for the next tick.
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runHandList } from "../../../../../../cli/commands/hand/list.js";
import { runHandPost } from "../../../../../../cli/commands/hand/post.js";
import { runHandSnooze } from "../../../../../../cli/commands/hand/snooze.js";
import { runHandWake } from "../../../../../../cli/commands/hand/wake.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../../../../../cli/exitCodes.js";
import { HandStepErrors } from "../../../../../../hand/errors.js";
import type { NoteCommand } from "../../../../../../hand/note/raise.js";
import type { SnoozeStorePort } from "../../../../../../hand/snoozeStorePort.js";
import { MONITOR_WITNESS } from "../../../../../../hand/step.js";
import { appendHandRow } from "../../../../../../hand/store.js";
import { err, unwrap } from "../../../../../../lib/result.js";
import { stateHomePaths } from "../../../../../../stateHome.js";
import { handRuntimePaths } from "../../../../../../stateRuntime.js";
import { fileHandRegister } from "../../../../../handRegisterFixture.js";
import { memoryHandStatePorts, unavailableHandSingletonPorts } from "../../../../../handSingletonStoresFixture.js";
import { NOW } from "./fixtures.js";
import { freshHand, handHarness } from "./harness.js";

/** The same in-memory stores every `deps()` this file builds is handed, read back here. */
const STORES = memoryHandStatePorts();

let home = "";
let out: string[] = [];
let diagnostics: string[] = [];
let commands: NoteCommand[] = [];
let looked: string[] = [];

const { deps, post, postAs } = handHarness({ state: () => ({ commands, diagnostics, home, looked, out }) });

beforeEach(() => {
  ({ commands, diagnostics, home, looked, out } = freshHand());
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** Mute the chair's kind in the mutes register, as `hand mute add` would. */
async function muteChair(): Promise<void> {
  unwrap(
    await STORES.noteMutes.record({
      home,
      key: "chair-off-fable",
      value: { from: { kind: "command" }, monitorId: "chair-off-fable", mutedIso: NOW },
    }),
  );
}

describe("hand wake", () => {
  it("is quiet, exit 3, while every snooze still holds", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] });
    out = [];
    commands = [];
    expect(await runHandWake({ deps: deps({ nowIso: "2026-09-19T06:00:00.000Z" }), rest: ["--home", home] })).toBe(
      EXIT_EXPECTED_EMPTY,
    );
    expect(out).toEqual(["hand wake: no snooze has lapsed (1 still snoozed)"]);
    expect(commands).toEqual([]);
  });

  it("exits 1, never a quiet 3, after meeting a kind-answer press it could not read", async () => {
    const marker = join(unwrap(handRuntimePaths({ home })).dismissDir, "mon-chair-unpinned.mute-kind");
    mkdirSync(join(marker, "inside"), { recursive: true });
    expect(await runHandWake({ deps: deps(), rest: ["--home", home] })).toBe(EXIT_ERROR);
    expect(diagnostics.some((line) => line.includes("the press would not read"))).toBe(true);
    expect(existsSync(marker)).toBe(true);
  });

  it("exits 1, never a quiet 3, while a snooze entry will not read", async () => {
    const retired = stateHomePaths({ home }).handSnoozesDir;
    mkdirSync(retired, { recursive: true });
    writeFileSync(join(retired, "gcloud-signin.json"), "{ torn\n");
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    diagnostics = [];
    expect(await runHandWake({ deps: deps(), rest: ["--home", home] })).toBe(EXIT_ERROR);
    expect(diagnostics.some((line) => line.includes("gcloud-signin.json"))).toBe(true);
  });

  it("wakes nothing and exits 1 while the snooze store will not answer, never reading a snooze as lapsed", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] });
    diagnostics = [];
    commands = [];
    out = [];
    const down = deps({
      nowIso: "2026-09-19T06:01:07.803Z",
      ports: { snoozes: unavailableHandSingletonPorts().snoozes },
    });
    expect(await runHandWake({ deps: down, rest: ["--home", home] })).toBe(EXIT_ERROR);
    expect(commands).toEqual([]);
    expect(out).toEqual([]);
    expect(diagnostics.at(-1)).toContain("for the hand-snoozes register");
  });

  it("raises the note once the snooze lapses, and forgets the snooze", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] });
    const later = deps({ nowIso: "2026-09-19T06:01:07.803Z" });
    out = [];
    commands = [];
    expect(await runHandWake({ deps: later, rest: ["--home", home, "--json"] })).toBe(EXIT_OK);
    expect(JSON.parse(out[0]!)).toEqual({ keptDown: [], sleeping: [], woken: ["gcloud-signin"] });
    expect(commands.map((command) => command.file)).toEqual(["open"]);
    out = [];
    await runHandList({ deps: later, rest: ["--home", home, "--json"] });
    expect(JSON.parse(out[0]!).snoozedUntil).toBeUndefined();
    out = [];
    expect(await runHandWake({ deps: later, rest: ["--home", home] })).toBe(EXIT_EXPECTED_EMPTY);
  });

  it("keeps a lapsed snooze's note down when the owner muted its kind meanwhile, and forgets the snooze", async () => {
    const id = "mon-chair-unpinned";
    const step = {
      id,
      postedBy: "monitor",
      postedIso: NOW,
      unblocks: "the chair",
      url: "http://localhost:3000",
      what: "Seat the chair on Fable — it booted on another model",
      witness: MONITOR_WITNESS,
    };
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step } }));
    await runHandSnooze({ deps: deps(), rest: [id, "--for", "1h", "--home", home] });
    await muteChair();
    const later = deps({ nowIso: "2026-09-19T06:01:07.803Z" });
    out = [];
    commands = [];
    expect(await runHandWake({ deps: later, rest: ["--home", home, "--json"] })).toBe(EXIT_OK);
    expect(JSON.parse(out[0]!)).toEqual({ keptDown: [id], sleeping: [], woken: [] });
    expect(commands).toEqual([]);
    out = [];
    expect(await runHandWake({ deps: later, rest: ["--home", home] })).toBe(EXIT_EXPECTED_EMPTY);
  });

  it("raises nothing and spends no snooze, exiting 1, while the mutes register will not answer", async () => {
    const id = "mon-chair-unpinned";
    const step = {
      id,
      postedBy: "monitor",
      postedIso: NOW,
      unblocks: "the chair",
      url: "http://localhost:3000",
      what: "Seat the chair on Fable — it booted on another model",
      witness: MONITOR_WITNESS,
    };
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step } }));
    await runHandSnooze({ deps: deps(), rest: [id, "--for", "1h", "--home", home] });
    diagnostics = [];
    commands = [];
    const later = deps({
      nowIso: "2026-09-19T06:01:07.803Z",
      ports: { noteMutes: unavailableHandSingletonPorts().noteMutes },
    });
    expect(await runHandWake({ deps: later, rest: ["--home", home, "--json"] })).toBe(EXIT_ERROR);
    expect([commands, diagnostics.some((line) => line.includes("hand-note-mutes"))]).toEqual([[], true]);
    expect(unwrap(await STORES.snoozes.stands({ home, id }))).toBe(true);
  });

  it("exits 1, naming the record, when a kept-down step's spent snooze will not go", async () => {
    const id = "mon-chair-unpinned";
    const step = {
      id,
      postedBy: "monitor",
      postedIso: NOW,
      unblocks: "the chair",
      url: "http://localhost:3000",
      what: "Seat the chair on Fable — it booted on another model",
      witness: MONITOR_WITNESS,
    };
    unwrap(await appendHandRow({ register: fileHandRegister(), home, row: { kind: "posted", step } }));
    await runHandSnooze({ deps: deps(), rest: [id, "--for", "1h", "--home", home] });
    await muteChair();
    // The store reads, so the snooze reads as lapsed, and refuses its forget: another writer moved the row.
    const refusing: SnoozeStorePort = {
      ...STORES.snoozes,
      forget: async () =>
        err(HandStepErrors.handStateRevisionConflict({ expectedRevision: 1, register: "hand-snoozes" })),
    };
    diagnostics = [];
    commands = [];
    const later = deps({ nowIso: "2026-09-19T06:01:07.803Z", ports: { snoozes: refusing } });
    expect(await runHandWake({ deps: later, rest: ["--home", home, "--json"] })).toBe(EXIT_ERROR);
    expect(diagnostics.some((line) => line.includes("hand-snoozes"))).toBe(true);
    expect(commands).toEqual([]);
    expect(unwrap(await STORES.snoozes.stands({ home, id }))).toBe(true);
  });

  it("keeps a lapsed snooze whose launch fails, so the next tick retries it", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] });
    const lapsedIso = "2026-09-19T06:01:07.803Z";
    expect(await runHandWake({ deps: deps({ nowIso: lapsedIso, throws: true }), rest: ["--home", home] })).toBe(
      EXIT_ERROR,
    );
    out = [];
    expect(await runHandWake({ deps: deps({ nowIso: lapsedIso }), rest: ["--home", home, "--json"] })).toBe(EXIT_OK);
    expect(JSON.parse(out[0]!)).toEqual({ keptDown: [], sleeping: [], woken: ["gcloud-signin"] });
  });

  it("raises a lapsed snooze's note while another step's note is up, stacked in front of it", async () => {
    await runHandPost({ deps: deps(), rest: post({ tail: ["--quiet"] }) });
    await runHandSnooze({ deps: deps(), rest: ["gcloud-signin", "--for", "1h", "--home", home] });
    const lapsedIso = "2026-09-19T06:01:07.803Z";
    const later = deps({ nowIso: lapsedIso });
    // Another step's note, just raised and still inside its startup window.
    expect(await runHandPost({ deps: later, rest: postAs({ id: "iso-reply" }) })).toBe(EXIT_OK);
    out = [];
    commands = [];
    expect(await runHandWake({ deps: later, rest: ["--home", home, "--json"] })).toBe(EXIT_OK);
    expect(JSON.parse(out[0]!)).toEqual({ keptDown: [], sleeping: [], woken: ["gcloud-signin"] });
    expect(commands.map((command) => command.file)).toEqual(["open"]);
  });
});
