/**
 * The merge hold's step in `github merge`, over the REAL hold ports on in-memory stores — no mocks. A real landing
 * refuses on another pull request's hold and notes a stale one; a dry run is told, never stopped, and writes
 * nothing; and a hold that could not be read refuses in EVERY mode, because it cannot be shown not to stand.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { refusedByHold } from "../../../../../cli/commands/github/mergeHoldStep.js";
import { unwrap } from "../../../../../lib/result.js";
import { DEFAULT_HOLD_STALE_MINUTES, type MergeHold } from "../../../../../outbound/github/mergeHold.js";
import { MergeHoldStoreErrors } from "../../../../../outbound/github/mergeHoldErrors.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { type MemoryMergeHoldDeps, memoryMergeHoldDeps, unavailableMergeHoldPort } from "../../../../mergeHoldFake.js";
import { FIXTURE_OUTAGE_REASON } from "../../../../singletonRegisterFixture.js";

const NOW = "2026-08-28T01:05:00.000Z";

/** A hold another session placed on `owner/name` five minutes before `NOW`, for the pull request `HOLD.pr` names. */
const HOLD: MergeHold = {
  atIso: "2026-08-28T01:00:00.000Z",
  holder: "a-session",
  pr: 32,
  repo: "owner/name",
  staleMinutes: DEFAULT_HOLD_STALE_MINUTES,
  staleWarnedAtIso: undefined,
  why: "rebase hell",
};

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "slop-merge-hold-step-"));
});
afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

/** The hold's edges over a starting register and clock. */
function harness({ holds, nowIso }: { holds: readonly MergeHold[]; nowIso: string }): MemoryMergeHoldDeps {
  return memoryMergeHoldDeps({ holds, home, nowIso, sessionId: "this-session" });
}

/** Run the step for `#number` on `owner/name`, its output sent where the harness records it. */
function step({
  h,
  dryRun,
  number,
}: {
  h: MemoryMergeHoldDeps;
  dryRun: boolean;
  number: number;
}): Promise<boolean> {
  return refusedByHold({
    args: { dryRun, number, repo: "owner/name" },
    deps: { hold: h.deps, out: h.deps.out },
    home,
  });
}

describe("refusedByHold", () => {
  it("passes silently when no hold stands", async () => {
    const h = harness({ holds: [], nowIso: NOW });
    expect(await step({ dryRun: false, h, number: 21 })).toBe(false);
    expect(h.lines).toEqual([]);
  });

  it("refuses a landing of another pull request while a hold stands, prefixing every line", async () => {
    const h = harness({ holds: [HOLD], nowIso: NOW });
    expect(await step({ dryRun: false, h, number: 21 })).toBe(true);
    expect(h.lines).toEqual([
      "refused: a merge hold stands on owner/name: owner/name#32 owns the merge queue, and this invocation is for #21 — placed by a-session at 2026-08-28T01:00:00.000Z (5m ago).",
      "refused: why: rebase hell",
      "refused: wait for owner/name#32 to land, or clear the hold with `slopweaver github release --pr 32 --repo owner/name`.",
      "refused: the hold refuses slopweaver's own landing verbs — `github merge` and `github enqueue`. `gh pr merge`, GitHub's own 'Merge when ready' button and an administrator override still bypass it entirely.",
    ]);
  });

  it("tells a dry run about the same hold as a note, and does not refuse it", async () => {
    const h = harness({ holds: [HOLD], nowIso: NOW });
    expect(await step({ dryRun: true, h, number: 21 })).toBe(false);
    expect(h.lines[0]).toBe(
      "note: landing preflight only — a merge hold stands on owner/name: owner/name#32 owns the merge queue, and this invocation is for #21 — placed by a-session at 2026-08-28T01:00:00.000Z (5m ago).",
    );
    expect(h.lines.length).toBe(4);
  });

  it("lets the held pull request itself through, unprefixed", async () => {
    const h = harness({ holds: [HOLD], nowIso: NOW });
    expect(await step({ dryRun: false, h, number: 32 })).toBe(false);
    expect(h.lines).toEqual([
      "merge hold: this IS the held pull request owner/name#32 — placed by a-session at 2026-08-28T01:00:00.000Z (5m ago). It does not block you.",
    ]);
  });

  it("notes a stale hold on a real landing, but a dry run writes and publishes nothing", async () => {
    const staleNow = "2026-08-29T01:00:00.000Z";
    const real = harness({ holds: [HOLD], nowIso: staleNow });
    await step({ dryRun: false, h: real, number: 21 });
    const written = unwrap(await real.deps.holds.read({ home }));
    expect([written.revision, written.holds[0]!.staleWarnedAtIso]).toEqual([2, staleNow]);

    const dry = harness({ holds: [HOLD], nowIso: staleNow });
    await step({ dryRun: true, h: dry, number: 21 });
    expect(unwrap(await dry.deps.holds.read({ home })).revision).toBe(1);
    expect(dry.events.ledger.store.lines).toEqual([]);
  });

  it("refuses a real landing AND a dry run when the store is down, never reading the retired file", async () => {
    const path = stateHomePaths({ home }).live.github.mergeHoldJson;
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify({ holds: [], version: 1 }));
    const refusal = `refused: ${
      MergeHoldStoreErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }).message
    }`;

    for (const dryRun of [false, true]) {
      const h = harness({ holds: [], nowIso: NOW });
      const down = { ...h, deps: { ...h.deps, holds: unavailableMergeHoldPort() } };
      expect(await step({ dryRun, h: down, number: 21 })).toBe(true);
      expect(h.lines).toEqual([refusal]);
    }
  });

  it("refuses when the stored hold document will not decode, rather than reading nothing held", async () => {
    const h = harness({ holds: [], nowIso: NOW });
    h.holds.store.rows.set(home, { document: { holds: [{ repo: "owner/name" }], version: 1 }, revision: 1 });

    expect(await step({ dryRun: false, h, number: 21 })).toBe(true);
    expect(h.lines).toEqual([
      `refused: ${
        MergeHoldStoreErrors.invalid({
          detail: "it carries an entry no hold verb can decode (1 of 1)",
          source: "store:github-merge-holds",
        }).message
      }`,
    ]);
  });
});
