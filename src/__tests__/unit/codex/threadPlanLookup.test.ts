/**
 * {@link scanThreadPlans} over real Codex stores in a throwaway directory: a thread is placed by its rollout's file
 * NAME (the files here hold bytes that are not JSON, so a reader that opened one would see garbage), one physical
 * store is walked once whatever its spellings, and a thread in two stores or none is said so rather than guessed.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { rolloutThreadId, scanThreadPlans } from "../../../codex/threadPlanLookup.js";
import type { RegisteredPlan } from "../../../plans/types.js";

const T1 = "01a2504d-82aa-7ed1-946a-410e509a74fd";
const T2 = "01a1f77c-2616-7863-beb3-4c12f8a1eb7f";
const T3 = "01a230f6-7099-7223-b1fe-c7a9fa52bc78";
const T4 = "01a3aaaa-0000-7000-8000-000000000004";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "thread-plans-"));
});

afterEach(() => {
  rmSync(root, { force: true, recursive: true });
});

/** A Codex store holding one rollout per thread, under its day directory. */
function storeWith({ name, threads }: { name: string; threads: readonly string[] }): string {
  const day = join(root, name, "sessions", "2026", "12", "05");
  mkdirSync(day, { recursive: true });
  for (const thread of threads) {
    writeFileSync(join(day, `rollout-2026-12-05T10-00-00-${thread}.jsonl`), "not json \u0000");
  }
  return join(root, name);
}

/** A registered plan row. */
function plan({
  alias,
  storeDir,
  provider = "codex",
}: {
  alias: string;
  storeDir: string;
  provider?: "claude" | "codex";
}): RegisteredPlan {
  return { alias, allowance: { kind: "weekly-window" }, provider, storeDir, usageLimitPercent: 100 };
}

describe("rolloutThreadId", () => {
  it("reads the thread id off a rollout's name and nothing off any other name", () => {
    expect(rolloutThreadId({ path: `/s/2026/12/05/rollout-2026-12-05T10-00-00-${T1}.jsonl` })).toBe(T1);
    expect(rolloutThreadId({ path: `/s/2026/12/05/${T1}.jsonl` })).toBeUndefined();
    expect(rolloutThreadId({ path: "/s/2026/12/05/rollout-2026-12-05T10-00-00-short.jsonl" })).toBeUndefined();
  });
});

describe("scanThreadPlans", () => {
  it("places each wanted thread under the one store holding it, and says which were in none or in two", () => {
    const one = storeWith({ name: "codex-one", threads: [T1, T3] });
    const two = storeWith({ name: "codex-two", threads: [T2, T3, T4] });
    const lookup = scanThreadPlans({
      plans: [
        plan({ alias: "codex-1", storeDir: one }),
        plan({ alias: "codex-2", storeDir: two }),
        // The same physical store spelled again: walked once, under the first row.
        plan({ alias: "codex-2-again", storeDir: `${two}/.` }),
        plan({ alias: "plan-1", provider: "claude", storeDir: one }),
      ],
      threadIds: new Set([T1, T2, T3, "01a9ffff-0000-7000-8000-00000000ffff"]),
    });
    expect([...lookup.byThread.entries()]).toEqual([
      [T2, "codex-2"],
      [T1, "codex-1"],
    ]);
    expect(lookup.ambiguous).toEqual([T3]);
    expect(lookup.unresolved).toEqual(["01a9ffff-0000-7000-8000-00000000ffff"]);
    expect(lookup.storesWalked).toBe(2);
    expect(lookup.hiddenPlaces).toBe(0);
  });

  it("walks nothing when no thread is wanted", () => {
    const one = storeWith({ name: "codex-one", threads: [T1] });
    const lookup = scanThreadPlans({ plans: [plan({ alias: "codex-1", storeDir: one })], threadIds: new Set() });
    expect(lookup.storesWalked).toBe(0);
    expect([...lookup.byThread.entries()]).toEqual([]);
  });
});
