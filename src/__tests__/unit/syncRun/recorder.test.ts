import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { writeCorpusRecords } from "../../../corpus/corpusWriter.js";
import type { CorpusRecord } from "../../../corpus/types.js";
import { err, ok, unwrap } from "../../../lib/result.js";
import { SyncRunStoreErrors } from "../../../syncRun/errors.js";
import type { SyncRunEvent } from "../../../syncRun/event.js";
import { withSyncRunObserver } from "../../../syncRun/observerScope.js";
import { createSyncRunRecorder, type SyncRunAppend, storeAppend } from "../../../syncRun/recorder.js";
import { inMemorySyncRuns } from "../../syncRunFake.js";

const window = { since: "2026-10-01", until: "2026-10-04" };

const rec = (over: Partial<CorpusRecord> = {}): CorpusRecord => ({
  attrs: { channel: "#incidents" },
  container: "slack/C1",
  kind: "message",
  refs: [],
  source: "slack",
  sourceId: "C1:1",
  text: "hi",
  tsIso: "2026-10-02T00:00:00Z",
  url: "u",
  ...over,
});

/** A recorder over an in-memory appender, with a clock the test advances. */
function harness({ failAppends = false }: { failAppends?: boolean } = {}): {
  rows: { source: string; event: SyncRunEvent }[];
  warnings: string[];
  clock: { ms: number };
  recorder: ReturnType<typeof createSyncRunRecorder>;
} {
  const rows: { source: string; event: SyncRunEvent }[] = [];
  const warnings: string[] = [];
  const clock = { ms: Date.parse("2026-10-03T00:00:00.000Z") };
  const append: SyncRunAppend = ({ runStream, event }) => {
    if (failAppends && event.type !== "started") {
      return Promise.resolve(err(SyncRunStoreErrors.storeUnavailable({ doing: "append", reason: "store down" })));
    }
    rows.push({ event, source: runStream.split("/")[0]! });
    return Promise.resolve(ok(undefined));
  };
  const recorder = createSyncRunRecorder({
    append,
    jobs: [
      { source: "slack", window },
      { source: "slack", window: { since: "1999-01-01", until: "1999-01-02" } },
      { source: "linear", window },
    ],
    nowIso: () => new Date(clock.ms).toISOString(),
    pid: 4242,
    runId: "abcd1234",
    warn: ({ msg }) => warnings.push(msg),
  });
  return { clock, recorder, rows, warnings };
}

describe("createSyncRunRecorder", () => {
  it("writes one started row per planned source, keeping the first window of a source planned twice", async () => {
    const { recorder, rows } = harness();
    await recorder.finish({ outcomes: [] });

    expect(rows.map((row) => [row.source, row.event.type])).toEqual([
      ["slack", "started"],
      ["linear", "started"],
      ["slack", "finished"],
      ["linear", "finished"],
    ]);
    expect(rows[0]!.event).toEqual({
      atIso: "2026-10-03T00:00:00.000Z",
      pid: 4242,
      runId: "abcd1234",
      since: "2026-10-01",
      source: "slack",
      type: "started",
      until: "2026-10-04",
      v: 1,
    });
  });

  it("counts a record re-offered to a later commit once, so a closing write cannot double what a container held", async () => {
    const { recorder, rows } = harness();
    const first = rec({ sourceId: "C1:1" });
    const second = rec({ sourceId: "C1:2" });

    recorder.observer.commit({ offered: [first, second], written: [first, second] });
    recorder.observer.commit({ offered: [first, second], written: [] });
    await recorder.finish({ outcomes: [] });

    const committed = rows.filter((row) => row.event.type === "committed").map((row) => row.event);
    expect(committed).toEqual([
      {
        atIso: "2026-10-03T00:00:00.000Z",
        container: "slack/C1",
        kinds: { message: { offered: 2, written: 2 } },
        label: "#incidents",
        runId: "abcd1234",
        type: "committed",
        v: 1,
      },
    ]);
  });

  it("writes a heartbeat on a phase change or after five seconds, and drops one in between", async () => {
    const { recorder, rows, clock } = harness();
    const beat = ({ phase, done }: { phase: string; done: number }): void => {
      recorder.observer.progress({ event: { done, lane: "heartbeat", phase, source: "slack", total: 9 } });
    };

    beat({ done: 1, phase: "channel" });
    clock.ms += 1000;
    beat({ done: 2, phase: "channel" });
    clock.ms += 1000;
    beat({ done: 1, phase: "thread" });
    clock.ms += 5000;
    beat({ done: 4, phase: "thread" });
    await recorder.finish({ outcomes: [] });

    const progress = rows.filter((row) => row.event.type === "progress").map((row) => row.event);
    expect(progress.map((event) => (event.type === "progress" ? `${event.phase}:${String(event.done)}` : ""))).toEqual([
      "channel:1",
      "thread:1",
      "thread:4",
    ]);
  });

  it("ignores a content preview, which carries message text the ledger has no reason to hold", async () => {
    const { recorder, rows } = harness();

    recorder.observer.progress({ event: { lane: "content_preview", phase: "channel", source: "slack" } });
    await recorder.finish({ outcomes: [] });

    expect(rows.filter((row) => row.event.type === "progress")).toEqual([]);
  });

  it("closes a source the run reported nothing for as a failure that says so", async () => {
    const { recorder, rows } = harness();

    await recorder.finish({
      outcomes: [{ deduped: 1, errors: [], excluded: 0, gaps: 0, ok: true, source: "slack", warnings: 0, written: 3 }],
    });

    const finished = rows.filter((row) => row.event.type === "finished");
    expect(finished.map((row) => [row.source, row.event.type === "finished" ? row.event.ok : null])).toEqual([
      ["slack", true],
      ["linear", false],
    ]);
    expect(finished[1]!.event).toMatchObject({ errors: ["the refresh ended without a result for this source"] });
  });

  it("counts a failed ledger write on its source's finished row and narrates it, never throwing into the sync", async () => {
    const { recorder, warnings } = harness({ failAppends: true });
    const refused = SyncRunStoreErrors.storeUnavailable({ doing: "append", reason: "store down" }).message;

    recorder.observer.commit({ offered: [rec()], written: [rec()] });
    await recorder.finish({ outcomes: [] });

    // The commit row, then both finished rows: three failures, the commit one counted on slack's closing row.
    expect(warnings).toEqual([
      `sync-run ledger: ${refused}`,
      `sync-run ledger: ${refused}`,
      `sync-run ledger: ${refused}`,
    ]);
  });

  it("writes the closing row with every earlier failure counted, the rows in the order they happened", async () => {
    const stored = inMemorySyncRuns();
    const home = mkdtempSync(join(tmpdir(), "slop-syncrun-order-"));
    try {
      const recorder = createSyncRunRecorder({
        append: storeAppend({ home, syncRuns: stored.port }),
        jobs: [{ source: "slack", window }],
        nowIso: () => "2026-10-03T00:00:00.000Z",
        pid: 4242,
        runId: "abcd1234",
        warn: () => undefined,
      });
      stored.ledger.failNext({ code: "storeUnavailable" });
      recorder.observer.commit({ offered: [rec()], written: [rec()] });
      recorder.observer.commit({ offered: [rec({ container: "slack/C2", sourceId: "C2:1" })], written: [] });
      await recorder.finish({ outcomes: [] });

      const [run] = unwrap(await stored.port.recentRuns({ home, limit: 1, source: "slack" }));
      // The outage met the queue's first row, the `started` one; every later row still landed, in order.
      expect(run!.events.map((event) => event.type)).toEqual(["committed", "committed", "finished"]);
      expect(run!.events[2]).toMatchObject({ ledgerFailures: 1 });
    } finally {
      rmSync(home, { force: true, recursive: true });
    }
  });
});

describe("the observer scope reaches the bronze committer", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "slop-syncrun-"));
  });
  afterEach(() => {
    rmSync(home, { force: true, recursive: true });
  });

  it("reports each commit's offered and appended records to the run's observer", () => {
    const seen: { offered: number; written: number }[] = [];
    const observer = {
      commit: ({ offered, written }: { offered: readonly CorpusRecord[]; written: readonly CorpusRecord[] }) => {
        seen.push({ offered: offered.length, written: written.length });
      },
      progress: () => {},
    };

    withSyncRunObserver({
      body: () => {
        unwrap(writeCorpusRecords({ home, records: [rec(), rec({ sourceId: "C1:2" })], window }));
        unwrap(writeCorpusRecords({ home, records: [rec()], window }));
      },
      observer,
    });
    unwrap(writeCorpusRecords({ home, records: [rec({ sourceId: "C1:3" })], window }));

    expect(seen).toEqual([
      { offered: 2, written: 2 },
      { offered: 1, written: 0 },
    ]);
  });
});
