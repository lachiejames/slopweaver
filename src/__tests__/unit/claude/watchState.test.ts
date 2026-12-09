/**
 * The watch's state as a store row: imported once from the retired `rotation-state.json`, then the row is the
 * authority, every write is one unretried compare-and-set, and an outage is a refusal that never reads the file.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { EMPTY_CLAUDE_WATCH_STATE } from "../../../claude/watchState.js";
import type { WatchTickPlan } from "../../../claude/watchTick.js";
import {
  planWithoutRecommendation,
  readWatchState,
  watchStateFailureLine,
} from "../../../cli/commands/claude/watchRecord.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { memoryClaudeWatchStatePort, unavailableClaudeWatchStatePort } from "../../claudeWatchStateFixture.js";
import { FIXTURE_OUTAGE_REASON, memorySingletonStore } from "../../singletonRegisterFixture.js";

const HELD = { alias: "plan-two", reason: "spent", untilIso: "2026-12-09T05:00:00.000Z" };
const IDENTITY = { alias: "plan-three", observedAtIso: "2026-12-08T20:00:00.000Z", organizationId: "org-three" };

describe("the claude-watch-state register", () => {
  let home = "";

  /** Write the retired file in the flat shape the watch used to write it. */
  function writeRetired({ text }: { text: string }): void {
    mkdirSync(join(home, "claude-accounts"), { recursive: true });
    writeFileSync(join(home, "claude-accounts", "rotation-state.json"), text);
  }

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "watch-state-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("reads an install with no row and no retired file as the empty state at revision null", async () => {
    const store = memorySingletonStore();
    const read = unwrap(await memoryClaudeWatchStatePort({ store }).read({ home }));
    expect(read).toEqual({ document: EMPTY_CLAUDE_WATCH_STATE, revision: null });
    expect(store.rows.size).toBe(0);
  });

  it("imports the retired file once, then answers from the row even after the file changes", async () => {
    const store = memorySingletonStore();
    const port = memoryClaudeWatchStatePort({ store });
    writeRetired({ text: JSON.stringify({ identities: [IDENTITY], unavailable: [HELD] }) });
    const imported = unwrap(await port.read({ home }));
    expect(imported.revision).toBe(1);
    expect(imported.document.identities).toEqual([IDENTITY]);
    expect(imported.document.rotation.unavailable).toEqual([HELD]);
    writeRetired({ text: JSON.stringify({ identities: [], unavailable: [] }) });
    const again = unwrap(await port.read({ home }));
    expect(again).toEqual(imported);
  });

  it("peeks without importing, so a dry run creates no row", async () => {
    const store = memorySingletonStore();
    writeRetired({ text: JSON.stringify({ identities: [IDENTITY], unavailable: [] }) });
    const peeked = unwrap(await memoryClaudeWatchStatePort({ store }).peek({ home }));
    expect(peeked).toEqual({ document: EMPTY_CLAUDE_WATCH_STATE, revision: null });
    expect(store.rows.size).toBe(0);
  });

  it("refuses a retired file that is not JSON rather than reading it as empty", async () => {
    writeRetired({ text: "{" });
    const refused = unwrapErr(await memoryClaudeWatchStatePort().read({ home }));
    expect(refused.code).toBe("CLAUDE_WATCH_STATE_IMPORT_UNREADABLE");
  });

  it("refuses a retired file with no identities list as malformed", async () => {
    writeRetired({ text: JSON.stringify({ unavailable: [] }) });
    const refused = unwrapErr(await memoryClaudeWatchStatePort().read({ home }));
    expect([refused.code, refused.message]).toEqual([
      "CLAUDE_WATCH_STATE_MALFORMED",
      expect.stringContaining("no identities list"),
    ]);
  });

  it("refuses a stored row that is not a watch state rather than overwriting it", async () => {
    const store = memorySingletonStore();
    store.rows.set(home, { document: { rotation: "nope", identities: [] }, revision: 4 });
    const refused = unwrapErr(await memoryClaudeWatchStatePort({ store }).read({ home }));
    expect(refused.code).toBe("CLAUDE_WATCH_STATE_MALFORMED");
  });

  it("writes by compare-and-set and refuses a stale revision without retrying", async () => {
    const store = memorySingletonStore();
    const port = memoryClaudeWatchStatePort({ store });
    const document = { identities: [IDENTITY], rotation: { unavailable: [HELD] } };
    const first = unwrap(await port.compareAndSet({ document, expectedRevision: null, home }));
    expect(first.revision).toBe(1);
    const second = unwrap(await port.compareAndSet({ document, expectedRevision: 1, home }));
    expect(second.revision).toBe(2);
    const stale = unwrapErr(await port.compareAndSet({ document, expectedRevision: 1, home }));
    expect([stale.code, store.rows.get(home)!.revision]).toEqual(["CLAUDE_WATCH_STATE_REVISION_CONFLICT", 2]);
  });

  it("answers an outage as a refusal and never falls back to the retired file", async () => {
    writeRetired({ text: JSON.stringify({ identities: [IDENTITY], unavailable: [] }) });
    const refused = unwrapErr(await unavailableClaudeWatchStatePort().read({ home }));
    expect([refused.code, refused.message]).toEqual([
      "CLAUDE_WATCH_STATE_STORE_UNAVAILABLE",
      expect.stringContaining(FIXTURE_OUTAGE_REASON),
    ]);
  });
});

describe("readWatchState — the tick's one read", () => {
  let home = "";

  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "watch-state-read-"));
  });

  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("hands a degraded tick the empty state with no revision, beside the failure", async () => {
    const read = await readWatchState({ dryRun: false, home, port: unavailableClaudeWatchStatePort() });
    expect([read.previous, read.revision, read.failure!.code]).toEqual([
      EMPTY_CLAUDE_WATCH_STATE,
      undefined,
      "CLAUDE_WATCH_STATE_STORE_UNAVAILABLE",
    ]);
    expect(watchStateFailureLine({ failure: read.failure! })).toContain("wrote no watch state");
  });

  it("peeks on a dry run, so the retired file is not imported", async () => {
    const store = memorySingletonStore();
    mkdirSync(join(home, "claude-accounts"), { recursive: true });
    writeFileSync(
      join(home, "claude-accounts", "rotation-state.json"),
      JSON.stringify({ identities: [IDENTITY], unavailable: [] }),
    );
    const read = await readWatchState({ dryRun: true, home, port: memoryClaudeWatchStatePort({ store }) });
    expect([read.revision, store.rows.size]).toEqual([null, 0]);
  });

  it("imports on a real tick and pins the write to the imported revision", async () => {
    const store = memorySingletonStore();
    mkdirSync(join(home, "claude-accounts"), { recursive: true });
    writeFileSync(
      join(home, "claude-accounts", "rotation-state.json"),
      JSON.stringify({ identities: [IDENTITY], unavailable: [] }),
    );
    const read = await readWatchState({ dryRun: false, home, port: memoryClaudeWatchStatePort({ store }) });
    expect([read.revision, read.previous.identities, read.failure]).toEqual([1, [IDENTITY], undefined]);
  });
});

describe("planWithoutRecommendation — what a degraded tick reports", () => {
  const PLAN: WatchTickPlan = {
    activeFrom: "identified",
    held: [],
    outcome: { act: "hold", why: "plan-one is at 91% of its week" },
    rotateTo: "plan-two",
    rotationScope: "default-slot",
    touch: [],
    touchSkipped: [],
    why: "RECOMMENDING plan-two as the plan to boot against — plan-one is at 91% of its week",
  };

  it("drops the recommendation and says it was withheld, keeping the outcome's reason", () => {
    const shown = planWithoutRecommendation({ plan: PLAN });
    expect([shown.rotateTo, shown.why]).toEqual([
      undefined,
      "a rotation recommendation is withheld, because this tick recorded no watch state — plan-one is at 91% of its week",
    ]);
    expect(shown.why).not.toContain("RECOMMENDING");
  });

  it("hands a plan that recommends nothing back unchanged", () => {
    const { rotateTo: _none, ...quiet } = PLAN;
    const plain: WatchTickPlan = { ...quiet, why: "plan-one is healthy" };
    expect(planWithoutRecommendation({ plan: plain })).toBe(plain);
  });
});
