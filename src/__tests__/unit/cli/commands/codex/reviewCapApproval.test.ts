/**
 * The review cap's extension read over a real state home and a real checkout: no register approves nothing and
 * says nothing, a row the pinned supervisor granted for this exact diff is returned, and a row whose grantor cannot
 * be shown to hold the pin approves nothing and says why. The gate's own verdicts over these reads are
 * `reviewCapGate.test.ts`.
 */

import { afterEach, describe, expect, it } from "vitest";

import { readApproval } from "../../../../../cli/commands/codex/reviewCapApproval.js";
import { resolveGitCommonDir, resolveRepoRoot } from "../../../../../codex/gitDiff.js";
import { appendPassExtension } from "../../../../../codex/passExtensionStore.js";
import { unwrap } from "../../../../../lib/result.js";
import { writeSupervisorPin } from "../../../../../sessions/supervisorPinStore.js";
import { REAL_GIT_TIMEOUT_MS } from "../../../../tempGitRepo.js";
import { diffAtMinute, removeScratch, scratch, scratchRepo } from "./fallbackBranchFixture.js";

afterEach(() => {
  removeScratch();
});

const EXTENSION_ID = "bbbbbbbb-0000-0000-0000-000000000002";
const CHAIR_ID = "11111111-0000-3333-4444-555555555555";

/** A home, a checkout, and one extension row for `feature` approving the diff at minute 30 in that checkout. */
function extendedHome(): { home: string; repoRoot: string } {
  const home = scratch({ label: "home" });
  const repoRoot = unwrap(resolveRepoRoot({ cwd: scratchRepo() }));
  const appended = appendPassExtension({
    home,
    row: {
      after: undefined,
      atIso: "2026-11-27T01:00:00.000Z",
      branch: "feature",
      diffSha256: diffAtMinute({ minute: 30 }),
      gitCommonDir: unwrap(resolveGitCommonDir({ cwd: repoRoot })),
      grantedBy: { host: "claude-code", id: CHAIR_ID },
      id: EXTENSION_ID,
      lane: "general",
      reason: "the fix moved the parser",
      repoRoot: "/nowhere",
      run: "acme-parser",
      schemaVersion: 1,
    },
  });
  expect(appended.isOk()).toBe(true);
  return { home, repoRoot };
}

describe("readApproval", { timeout: REAL_GIT_TIMEOUT_MS }, () => {
  it("approves nothing and notes nothing when no register exists", () => {
    const home = scratch({ label: "home" });
    const repoRoot = unwrap(resolveRepoRoot({ cwd: scratchRepo() }));
    const approval = readApproval({
      branch: "feature",
      diffSha256: diffAtMinute({ minute: 30 }),
      home,
      lane: "general",
      repoRoot,
    });
    expect(approval).toEqual({ note: undefined, row: undefined });
  });

  it("returns the row the pinned supervisor granted for this exact diff", () => {
    const { home, repoRoot } = extendedHome();
    writeSupervisorPin({
      home,
      record: {
        pinnedAtIso: "2026-11-27T00:00:00.000Z",
        session: { host: "claude-code", id: CHAIR_ID },
        workspaceId: "806BA6F7-0000-4A34-97FF-B35915EE6FB7",
        workspaceRef: "workspace:374",
      },
    });
    const approval = readApproval({
      branch: "feature",
      diffSha256: diffAtMinute({ minute: 30 }),
      home,
      lane: "general",
      repoRoot,
    });
    expect(approval.note).toBe(undefined);
    expect(approval.row!.id).toBe(EXTENSION_ID);
  });

  it("approves nothing with no supervisor pin recorded, and says so", () => {
    const { home, repoRoot } = extendedHome();
    const approval = readApproval({
      branch: "feature",
      diffSha256: diffAtMinute({ minute: 30 }),
      home,
      lane: "general",
      repoRoot,
    });
    expect(approval).toEqual({
      note: "no supervisor pin is recorded, so no extension's grantor can be shown to hold it",
      row: undefined,
    });
  });
});
