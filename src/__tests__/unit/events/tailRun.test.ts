/**
 * `events tail` run end to end over the in-memory supervisor stream (`runEventsTail`): where a named cursor lands
 * after a drain, a `--limit` drain and a gap, and what an outage exits.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runEventsTail } from "../../../cli/commands/events/tail.js";
import { EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_OK } from "../../../cli/exitCodes.js";
import type { ListenerStreamEvent, RecipeStreamEvent } from "../../../events/event.js";
import { unwrap } from "../../../lib/result.js";
import { inMemorySupervisorEvents } from "../../supervisorEventFake.js";

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-tail-run-"));
  fixtureDirs.push(dir);
  return dir;
};

const recipe = ({ runId }: { runId: string }): RecipeStreamEvent => ({
  atIso: "2026-08-23T03:01:00.000Z",
  kind: "completed",
  runId,
  slotHash: "slot-7",
  source: "recipe-scheduler",
  why: "a recipe slot completed",
});

const death: ListenerStreamEvent = {
  armId: "a1b2c3d4",
  atIso: "2026-08-23T03:00:00.000Z",
  kind: "died",
  pid: 4242,
  source: "listener",
  why: "the Slack listener DIED",
};

describe("events tail", () => {
  it("drains a quiet stream, exits 0 and leaves the cursor after the last line", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    unwrap(await port.append({ event: recipe({ runId: "one" }), home: dir }));
    unwrap(await port.append({ event: recipe({ runId: "two" }), home: dir }));
    expect(await runEventsTail({ events: port, rest: ["--home", dir, "--cursor", "sweep"] })).toBe(EXIT_OK);
    expect(unwrap(await port.readCursor({ home: dir, name: "sweep" }))).toStrictEqual({ afterSeq: 2, revision: 1 });
    expect(await runEventsTail({ events: port, rest: ["--home", dir, "--cursor", "sweep"] })).toBe(EXIT_OK);
    expect(unwrap(await port.readCursor({ home: dir, name: "sweep" }))).toStrictEqual({ afterSeq: 2, revision: 2 });
  });

  it("exits 3 on an alert", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    unwrap(await port.append({ event: death, home: dir }));
    expect(await runEventsTail({ events: port, rest: ["--home", dir] })).toBe(EXIT_EXPECTED_EMPTY);
  });

  it("advances a --limit drain only past what it consumed", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    for (const runId of ["one", "two", "three"]) {
      unwrap(await port.append({ event: recipe({ runId }), home: dir }));
    }
    expect(await runEventsTail({ events: port, rest: ["--home", dir, "--cursor", "sweep", "--limit", "2"] })).toBe(
      EXIT_OK,
    );
    expect(unwrap(await port.readCursor({ home: dir, name: "sweep" }))).toStrictEqual({ afterSeq: 2, revision: 1 });
  });

  it("exits 3 on a gap and restarts the cursor from the beginning", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    unwrap(await port.append({ event: recipe({ runId: "one" }), home: dir }));
    expect(await runEventsTail({ events: port, rest: ["--home", dir, "--cursor", "sweep", "--since", "40"] })).toBe(
      EXIT_EXPECTED_EMPTY,
    );
    expect(unwrap(await port.readCursor({ home: dir, name: "sweep" }))).toStrictEqual({ afterSeq: 1, revision: 1 });
  });

  it("exits 1 when the store cannot be reached, recording no cursor", async () => {
    const { port, ledger, cursors } = inMemorySupervisorEvents();
    ledger.failNext({ code: "storeUnavailable" });
    expect(await runEventsTail({ events: port, rest: ["--home", home(), "--cursor", "sweep"] })).toBe(EXIT_ERROR);
    expect(cursors.store.rows.size).toBe(0);
  });
});
