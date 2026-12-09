import { describe, expect, it } from "vitest";

import { renderTripwireReplay, replayTripwire, TripwireReplayErrors } from "../../../codex/tripwireReplay.js";
import type { CodexArtifactRecord, CodexAttempt, PassSalvage } from "../../../codex/types.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

/** One attempt of the given kind and elapsed time. */
function attempt({ kind, elapsedMs }: { kind: CodexAttempt["kind"]; elapsedMs: number }): CodexAttempt {
  return {
    elapsedMs,
    finishedAtIso: "2026-12-04T00:00:30.000Z",
    items: { kind: "not-measured", reason: "aborted" },
    kind,
    startedAtIso: "2026-12-04T00:00:00.000Z",
    status: "aborted",
    threadId: null,
    usage: { kind: "not-measured", reason: "aborted" },
  };
}

/** Two reads outside both roots, one failure, and a read inside the repository. */
const SALVAGE: PassSalvage = {
  commands: 3,
  failedCommands: 1,
  fileChanges: 0,
  lastAgentMessage: null,
  recentCommands: ["/bin/zsh -lc 'cat /home/other/notes.md'", "/bin/zsh -lc 'ls /srv/data'", "/bin/zsh -lc 'rg x src'"],
  searches: 0,
};

/** A fully-shaped record; only the roots, the attempts and the outcome are read by the replay. */
function record({
  attempts = [attempt({ elapsedMs: 30_000, kind: "initial" })],
  outcome = { kind: "no-verdict", rawFinalResponse: null, reason: "off-track", salvage: SALVAGE },
  writableRoots = ["/w/scratch"],
}: {
  attempts?: readonly CodexAttempt[];
  outcome?: CodexArtifactRecord["outcome"];
  writableRoots?: readonly string[];
} = {}): CodexArtifactRecord {
  return {
    artifactId: "artifact-1",
    attempts,
    bound: { conclusionWindowMs: 150, totalMs: 1000, warnAfterMs: 850 },
    createdAtIso: "2026-12-04T00:00:30.000Z",
    observedElapsedMs: 30_000,
    outcome,
    repoRoot: "/w/repo",
    requestedApprovalPolicy: "never",
    requestedModel: "m",
    requestedNetworkAccess: true,
    requestedReasoningEffort: "medium",
    requestedSandboxMode: "workspace-write",
    requestedWebSearch: true,
    requestedWritableRoots: writableRoots,
    schemaVersion: 1,
    scope: { mode: "plan", pass: "p1", promptBytes: 1, promptSha256: "abc" },
  };
}

describe("replayTripwire", () => {
  it("aborts a recorded pass that failed once and swept two outside paths inside the first minute", () => {
    const replay = unwrap(replayTripwire({ evidenceRoots: [], record: record() }));
    expect(replay.assessment.verdict).toBe("abort");
    expect(replay.sweeps).toEqual(["/home/other/notes.md", "/srv/data"]);
    expect(replay.recordedOutcome).toBe("no-verdict (off-track)");
    expect(replay.elapsedMs).toBe(30_000);
  });

  it("only suspects the same commands once the initial attempt ran past the early window", () => {
    const replay = unwrap(
      replayTripwire({
        evidenceRoots: [],
        record: record({ attempts: [attempt({ elapsedMs: 90_000, kind: "initial" })] }),
      }),
    );
    expect(replay.assessment.verdict).toBe("suspect");
  });

  it("judges a single initial attempt on its own clock", () => {
    const replay = unwrap(replayTripwire({ evidenceRoots: [], record: record() }));
    expect(replay.judgedAttempt).toBe("initial");
    expect(replay.elapsedMs).toBe(30_000);
  });

  it("judges a policy retry on the retry's clock, never the refused initial attempt's", () => {
    const attempts = [
      attempt({ elapsedMs: 5_000, kind: "initial" }),
      attempt({ elapsedMs: 90_000, kind: "policy-retry" }),
    ];
    const replay = unwrap(replayTripwire({ evidenceRoots: [], record: record({ attempts }) }));
    expect(replay.judgedAttempt).toBe("policy-retry");
    expect(replay.elapsedMs).toBe(90_000);
    expect(replay.assessment.verdict).toBe("suspect");
  });

  it("refuses a record with a wrap-up turn, whose salvage folds in commands the live tripwire never judged", () => {
    const attempts = [
      attempt({ elapsedMs: 30_000, kind: "initial" }),
      attempt({ elapsedMs: 120_000, kind: "conclusion" }),
    ];
    expect(unwrapErr(replayTripwire({ evidenceRoots: [], record: record({ attempts }) }))).toEqual(
      TripwireReplayErrors.conclusionFolded({ artifactId: "artifact-1" }),
    );
  });

  it("refuses a record that kept no salvage", () => {
    const outcome = { kind: "no-verdict", rawFinalResponse: null, reason: "off-track", salvage: null } as const;
    expect(unwrapErr(replayTripwire({ evidenceRoots: [], record: record({ outcome }) }))).toEqual(
      TripwireReplayErrors.noSalvage({ artifactId: "artifact-1" }),
    );
  });

  it("refuses a record that names no writable scratch directory", () => {
    expect(unwrapErr(replayTripwire({ evidenceRoots: [], record: record({ writableRoots: [] }) }))).toEqual(
      TripwireReplayErrors.noWorkspace({ artifactId: "artifact-1" }),
    );
  });

  it("refuses a record with no attempts", () => {
    expect(unwrapErr(replayTripwire({ evidenceRoots: [], record: record({ attempts: [] }) }))).toEqual(
      TripwireReplayErrors.unexpectedAttempts({ artifactId: "artifact-1", kinds: [] }),
    );
  });

  it("refuses the r3 counterexample d1112929: a policy retry recorded before the initial attempt", () => {
    const attempts = [
      attempt({ elapsedMs: 90_000, kind: "policy-retry" }),
      attempt({ elapsedMs: 30_000, kind: "initial" }),
    ];
    expect(unwrapErr(replayTripwire({ evidenceRoots: [], record: record({ attempts }) }))).toEqual(
      TripwireReplayErrors.unexpectedAttempts({ artifactId: "artifact-1", kinds: ["policy-retry", "initial"] }),
    );
  });

  it("refuses a policy retry with no initial attempt before it", () => {
    const attempts = [attempt({ elapsedMs: 90_000, kind: "policy-retry" })];
    expect(unwrapErr(replayTripwire({ evidenceRoots: [], record: record({ attempts }) }))).toEqual(
      TripwireReplayErrors.unexpectedAttempts({ artifactId: "artifact-1", kinds: ["policy-retry"] }),
    );
  });

  it("refuses a repeated initial attempt", () => {
    const attempts = [attempt({ elapsedMs: 30_000, kind: "initial" }), attempt({ elapsedMs: 40_000, kind: "initial" })];
    expect(unwrapErr(replayTripwire({ evidenceRoots: [], record: record({ attempts }) }))).toEqual(
      TripwireReplayErrors.unexpectedAttempts({ artifactId: "artifact-1", kinds: ["initial", "initial"] }),
    );
  });

  it("refuses an extra attempt after the policy retry", () => {
    const attempts = [
      attempt({ elapsedMs: 5_000, kind: "initial" }),
      attempt({ elapsedMs: 90_000, kind: "policy-retry" }),
      attempt({ elapsedMs: 95_000, kind: "policy-retry" }),
    ];
    expect(unwrapErr(replayTripwire({ evidenceRoots: [], record: record({ attempts }) }))).toEqual(
      TripwireReplayErrors.unexpectedAttempts({
        artifactId: "artifact-1",
        kinds: ["initial", "policy-retry", "policy-retry"],
      }),
    );
  });
});

describe("renderTripwireReplay", () => {
  it("prints the verdict first, then the sweeps, the reasons and the stated limit, and no root path", () => {
    const lines = renderTripwireReplay({ replay: unwrap(replayTripwire({ evidenceRoots: [], record: record() })) });
    expect(lines).toEqual([
      "codex replay-tripwire artifact-1: abort under this checkout's tripwire",
      "  recorded outcome: no-verdict (off-track)",
      "  sweeps outside the workspace and the repo: /home/other/notes.md, /srv/data",
      "  reason: 1 of 3 commands failed in the first 30s",
      "  reason: 2 command(s) searched outside the workspace and the repo: /home/other/notes.md, /srv/data",
      "  reason: it missed and then began searching the machine — the document names something that is not there",
      "  limit: the early-window rule is judged from the initial attempt's total elapsed time (30000ms) and failure " +
        "count (1 of 3), because a record does not say which command failed or when; 3 kept command line(s) were " +
        "replayed; a record with a wrap-up turn is refused, because its salvage folds in commands the live tripwire " +
        "never judged",
    ]);
  });

  it("prints none when no command swept outside both roots", () => {
    const salvage: PassSalvage = { ...SALVAGE, recentCommands: ["/bin/zsh -lc 'rg x src'"] };
    const outcome = { kind: "no-verdict", rawFinalResponse: null, reason: "off-track", salvage } as const;
    const lines = renderTripwireReplay({
      replay: unwrap(replayTripwire({ evidenceRoots: [], record: record({ outcome }) })),
    });
    expect(lines[2]).toBe("  sweeps outside the workspace and the repo: none");
  });
});
