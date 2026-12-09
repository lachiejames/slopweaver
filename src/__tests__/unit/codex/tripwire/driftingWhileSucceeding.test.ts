/*
 * A late pass that fails nothing but reads other passes' records, or another pass's scratch, is aborted; one reading
 * its own workspace or the repository is left alone. It moved here when `tripwire.test.ts` was split by behaviour.
 */
import { describe, expect, it } from "vitest";

import type { CodexActivity } from "../../../../codex/progress.js";
import { assessPassActivity } from "../../../../codex/tripwire.js";

/**
 * The blind spot the measured FATAL sweep fell through.
 *
 * That pass ran 150 commands with only 11 failures over 17.5 minutes and produced no verdict. Every existing
 * abort signature was unreachable: both are gated on failures, and both only fire inside the 60s early
 * window. It was succeeding, and it was late. What it was actually doing was `find` over
 * `$SLOPWEAVER_HOME/orchestration` — reading other passes' artifacts instead of the code under review.
 *
 * A pass's scratch now lives under the home's runtime directory while the records do not, so the records root is
 * named explicitly (`EVIDENCE`) and the scratch's own parent is watched for the passes running beside it.
 */
describe("drifting while succeeding", () => {
  const PRY_WORKSPACE = "/t/slopweaver-501/0123/cp/aaaa11112222";
  const EVIDENCE = ["/w/orchestration"];
  const PRY_REPO = "/w/repo";
  const RECORD_READS = [
    '/bin/zsh -lc "find /w/orchestration/1f1887fe-5515-4db1-ae9c-8ccb677884cd -name artifact.md"',
    '/bin/zsh -lc "cat /w/orchestration/2426ae2a-8cbb-4990-bcff-9be0dedd0d88/artifact.md"',
  ];

  function activityWith({ commands, failed }: { commands: readonly string[]; failed: number }): CodexActivity {
    return {
      commands: commands.length,
      failedCommands: failed,
      fileChanges: 0,
      lastAgentMessage: undefined,
      lastCommand: commands.at(-1),
      lastReportedFailure: undefined,
      recentCommands: commands,
      searches: 0,
      threadId: "t",
    };
  }

  function late({ activity, evidenceRoots }: { activity: CodexActivity; evidenceRoots: readonly string[] }) {
    return assessPassActivity({
      activity,
      elapsedMs: 900_000,
      evidenceRoots,
      repoRoot: PRY_REPO,
      workspaceRoot: PRY_WORKSPACE,
    });
  }

  it("aborts a late pass that is reading other passes' records, with zero failed commands", () => {
    const assessment = late({ activity: activityWith({ commands: RECORD_READS, failed: 0 }), evidenceRoots: EVIDENCE });

    expect(assessment.verdict).toBe("abort");
    expect(assessment.reasons.some((r) => r.includes("lost the task"))).toBe(true);
  });

  it("watches the records only where the caller names them — the scratch's parent no longer holds them", () => {
    expect(late({ activity: activityWith({ commands: RECORD_READS, failed: 0 }), evidenceRoots: [] }).verdict).toBe(
      "suspect",
    );
  });

  it("aborts a late pass reading the scratch of another pass running beside it", () => {
    const activity = activityWith({
      commands: [
        '/bin/zsh -lc "ls /t/slopweaver-501/0123/cp/bbbb33334444"',
        '/bin/zsh -lc "cat /t/slopweaver-501/0123/cp/cccc55556666/review-packet.md"',
      ],
      failed: 0,
    });

    expect(late({ activity, evidenceRoots: [] }).verdict).toBe("abort");
  });

  it("leaves a pass reading its OWN workspace alone — that is where its review packet lives", () => {
    const activity = activityWith({
      commands: [
        `/bin/zsh -lc "nl -ba ${PRY_WORKSPACE}/review-packet.md"`,
        `/bin/zsh -lc "sed -n '1,80p' ${PRY_WORKSPACE}/review-packet.md"`,
      ],
      failed: 0,
    });

    expect(late({ activity, evidenceRoots: EVIDENCE }).verdict).toBe("ok");
  });

  it("reads a command naming no absolute path as no pry, without losing the pries around it", () => {
    const pathless = activityWith({ commands: ["git status", "ls -la"], failed: 0 });
    const mixed = activityWith({ commands: ["git status", RECORD_READS[0]!, "ls -la", RECORD_READS[1]!], failed: 0 });

    expect(late({ activity: pathless, evidenceRoots: EVIDENCE }).verdict).toBe("ok");
    expect(late({ activity: mixed, evidenceRoots: EVIDENCE }).verdict).toBe("abort");
  });

  it("counts every record a command names, so the same two-record read repeated still aborts", () => {
    const twoRecords = '/bin/zsh -lc "cat /w/orchestration/pass-a/artifact.md /w/orchestration/pass-b/artifact.md"';
    const activity = activityWith({ commands: [twoRecords, twoRecords.replace("cat", "wc -c")], failed: 0 });

    expect(late({ activity, evidenceRoots: EVIDENCE }).verdict).toBe("abort");
  });

  it("finds two records under a records root holding a space, quoted or escaped", () => {
    const spaced = ["/w/orchestration root"];
    const quoted = `/bin/zsh -lc "cat '/w/orchestration root/pass-a/artifact.md' '/w/orchestration root/pass-b/artifact.md'"`;
    const escaped = String.raw`/bin/zsh -lc "cat /w/orchestration\ root/pass-a/artifact.md /w/orchestration\ root/pass-b/artifact.md"`;

    expect(
      late({ activity: activityWith({ commands: [quoted, quoted], failed: 0 }), evidenceRoots: spaced }).verdict,
    ).toBe("abort");
    expect(
      late({ activity: activityWith({ commands: [escaped, escaped], failed: 0 }), evidenceRoots: spaced }).verdict,
    ).toBe("abort");
  });

  it("counts two files of ONE other record as one pry, not two", () => {
    const oneRecord = [
      '/bin/zsh -lc "cat /w/orchestration/pass-a/artifact.md"',
      '/bin/zsh -lc "cat /w/orchestration/pass-a/record.json"',
    ];

    expect(
      late({ activity: activityWith({ commands: oneRecord, failed: 0 }), evidenceRoots: EVIDENCE }).verdict,
    ).not.toBe("abort");
  });

  it("never reads the repository as a sibling scratch, even when it sits beside this pass's own", () => {
    const repoBeside = "/t/slopweaver-501/0123/cp/repository";
    const activity = activityWith({
      commands: [`/bin/zsh -lc "cat ${repoBeside}/src/a.ts"`, `/bin/zsh -lc "cat ${repoBeside}/src/b.ts"`],
      failed: 0,
    });
    const assessment = assessPassActivity({
      activity,
      elapsedMs: 900_000,
      evidenceRoots: [],
      repoRoot: repoBeside,
      workspaceRoot: PRY_WORKSPACE,
    });

    expect(assessment.verdict).toBe("ok");
  });

  it("never reads the repository as prying when the records root sits inside it", () => {
    const activity = activityWith({
      commands: [
        '/bin/zsh -lc "cat /repo/orchestration/pass-a/artifact.md"',
        '/bin/zsh -lc "cat /repo/orchestration/pass-b/artifact.md"',
      ],
      failed: 0,
    });
    const assessment = assessPassActivity({
      activity,
      elapsedMs: 900_000,
      evidenceRoots: ["/repo/orchestration"],
      repoRoot: "/repo",
      workspaceRoot: PRY_WORKSPACE,
    });

    expect(assessment.verdict).toBe("ok");
  });

  it("does not fire on a single stray path", () => {
    const activity = activityWith({ commands: [`/bin/zsh -lc "ls /w/orchestration/other-pass"`], failed: 0 });

    expect(late({ activity, evidenceRoots: EVIDENCE }).verdict).not.toBe("abort");
  });

  it("leaves an ordinary long pass reading the repository alone", () => {
    const activity = activityWith({
      commands: [`/bin/zsh -lc "rg foo ${PRY_REPO}/src"`, `/bin/zsh -lc "nl -ba ${PRY_REPO}/src/index.ts"`],
      failed: 1,
    });

    expect(late({ activity, evidenceRoots: EVIDENCE }).verdict).not.toBe("abort");
  });
});
