/**
 * The exported recording and recall lines: the generated column dropped, both instants written as ISO, and
 * every other column carried as the database returned it. Pure.
 */
import { describe, expect, it } from "vitest";

import { exportedMemoryLine, exportedRecallLine } from "../../../knowledge/exportLines.js";
import type { MemoryRecordingRow } from "../../../store/schema/memories.js";
import type { MemoryRecallRow } from "../../../store/schema/memoryRecalls.js";
import { MEMORY_LINE, RECALL_LINE } from "../store/transfer/fixtures.js";

/** The fixture line with its `null` class swapped for a held one, so a class must reach the line byte for byte. */
const withClass = ({ line, dataClass }: { line: string; dataClass: string }): string =>
  line.replace('"dataClass":null', `"dataClass":"${dataClass}"`);

describe("exportedMemoryLine", () => {
  it("drops the generated search column and writes the fixture's line byte for byte", () => {
    const row: MemoryRecordingRow = memoryRow();
    expect(exportedMemoryLine({ row })).toBe(MEMORY_LINE);
  });

  it("writes a held class exactly, where the fixture writes null", () => {
    expect(MEMORY_LINE).toContain('"dataClass":null');
    expect(exportedMemoryLine({ row: { ...memoryRow(), dataClass: "restricted" } })).toBe(
      withClass({ dataClass: "restricted", line: MEMORY_LINE }),
    );
  });
});

/** The recording behind `MEMORY_LINE`, as the database returns it. */
function memoryRow(): MemoryRecordingRow {
  return {
    behaviourChange: "check the sample rate first",
    caveat: null,
    claim: "acme's widget queue drains in order",
    createdAt: new Date("2026-10-01T09:00:01.000Z"),
    dataClass: null,
    domain: "datadog",
    evidence: "0 of 412 traces over 7d",
    id: "l-0000000000000001",
    importKey: null,
    kind: "lesson",
    learner: "fleet",
    outcome: null,
    question: null,
    recordedAt: new Date("2026-10-01T09:00:00.000Z"),
    recordingId: "bbbbbbbb-0000-4000-8000-000000000001",
    repro: null,
    retrievalCue: "a widget queue task",
    run: "ad-hoc",
    searchable: "'acme':1 'widget':2",
    seq: 4,
    supersedes: null,
    surface: "api",
    tier: 2,
    verdict: "confirmed",
  };
}

/** The recall behind `RECALL_LINE`, as the database returns it. */
function recallRow(): MemoryRecallRow {
  return {
    createdAt: new Date("2026-10-02T09:00:01.000Z"),
    dataClass: null,
    evidence: "re-ran the probe, still 0",
    memoryId: "l-0000000000000001",
    outcome: "held",
    recallId: "cccccccc-0000-4000-8000-000000000001",
    recordedAt: new Date("2026-10-02T09:00:00.000Z"),
    recordingId: "bbbbbbbb-0000-4000-8000-000000000001",
    run: "ad-hoc",
    seq: 2,
  };
}

describe("exportedRecallLine", () => {
  it("writes both instants as ISO strings and the fixture's line byte for byte", () => {
    expect(exportedRecallLine({ row: recallRow() })).toBe(RECALL_LINE);
  });

  it("writes a held class exactly, where the fixture writes null", () => {
    expect(RECALL_LINE).toContain('"dataClass":null');
    expect(exportedRecallLine({ row: { ...recallRow(), dataClass: "personal" } })).toBe(
      withClass({ dataClass: "personal", line: RECALL_LINE }),
    );
  });
});
