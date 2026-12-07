/**
 * Unit: whether a test instance's transcript writes have landed, read from a real call store on a throwaway home.
 * MEASURED on two proof runs: an instance closed straight after the hang-up lost its queued `closed` line, and cleanup
 * failed `transcript … has no end`; the hang-up now holds the instance open until this answers true.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { transcriptsFlushed } from "../../../../../cli/commands/desktop/e2eCallFlush.js";

const OPEN =
  '{"atIso":"2026-12-07T13:49:02.246Z","kind":"open","model":"m","sessionId":"s","voice":"sol",' +
  '"writeId":"5d7fa5d1-0f93-4394-8c22-11d877db8097"}';
const CLOSED =
  '{"atIso":"2026-12-07T13:50:03.000Z","kind":"closed","why":null,"writeId":"2f73d08c-adc8-4255-9f96-0513f91163d0"}';
const OLD = "11111111-1111-4111-8111-111111111111";
const NEW = "22222222-2222-4222-8222-222222222222";

let home: string;

const write = ({ callId, lines }: { callId: string; lines: readonly string[] }): void => {
  writeFileSync(join(home, "talk", "calls", `${callId}.jsonl`), `${lines.join("\n")}\n`);
};

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "flush-"));
  mkdirSync(join(home, "talk", "calls"), { recursive: true });
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

describe("transcriptsFlushed", () => {
  it("waits on a call the store gained that has no end yet, and not on one that was there before", () => {
    write({ callId: OLD, lines: [OPEN] });
    write({ callId: NEW, lines: [OPEN] });
    expect([
      transcriptsFlushed({ before: new Set([OLD]), home, tracked: [] }),
      transcriptsFlushed({ before: new Set([OLD, NEW]), home, tracked: [] }),
    ]).toEqual([false, true]);
  });

  it("is flushed once the new call's closed line lands", () => {
    write({ callId: NEW, lines: [OPEN, CLOSED] });
    expect(transcriptsFlushed({ before: new Set(), home, tracked: [NEW] })).toBe(true);
  });

  it("waits on a tracked call whose file the store holds without an end", () => {
    write({ callId: NEW, lines: [OPEN] });
    expect(transcriptsFlushed({ before: new Set([NEW]), home, tracked: [NEW] })).toBe(false);
  });
});
