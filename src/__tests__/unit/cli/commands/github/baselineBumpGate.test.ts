/*
 * The ratchet-bump hold both landing verbs print (`src/cli/commands/github/baselineBumpGate.ts`): nothing when
 * the witness read is clear, otherwise one subject line per detail and the no-override line — and, on a clear
 * read, every BROKEN review it set aside, never silently.
 */
import { describe, expect, it } from "vitest";

import { baselineBumpRefusal, bumpSetAsideNotice } from "../../../../../cli/commands/github/baselineBumpGate.js";
import type { PullRequestHead } from "../../../../../codex/landingGate.js";

const HEAD: PullRequestHead = {
  baseSha: "ba5e0000",
  branch: "feature",
  headSha: "cafe1234",
  repository: "acme/widget",
};

describe("baselineBumpRefusal", () => {
  it("refuses nothing when every bump manifest is witnessed, and hands the reader the head as given", async () => {
    const asked: PullRequestHead[] = [];
    const outcome = await baselineBumpRefusal({
      cwd: "/w/repo",
      head: HEAD,
      home: "/w/home",
      landingBranch: undefined,
      read: ({ head }) => {
        asked.push(head);
        return { kind: "clear", setAside: [] };
      },
    });

    expect(outcome).toEqual({ refusal: [], setAside: [] });
    expect(asked).toEqual([HEAD]);
  });

  it("carries every BROKEN review a clear read set aside", async () => {
    const outcome = await baselineBumpRefusal({
      cwd: "/w/repo",
      head: HEAD,
      home: "/w/home",
      landingBranch: undefined,
      read: () => ({ kind: "clear", setAside: ["a.json (CURRENT BROKEN p1) set aside: covered by b.json (CLEAN p2)"] }),
    });

    expect(outcome).toEqual({
      refusal: [],
      setAside: ["a.json (CURRENT BROKEN p1) set aside: covered by b.json (CLEAN p2)"],
    });
    expect(bumpSetAsideNotice({ line: outcome.setAside[0]! })).toBe(
      "note: baseline-bump-unwitnessed: a.json (CURRENT BROKEN p1) set aside: covered by b.json (CLEAN p2)",
    );
  });

  it("prints each detail under the subject, then the line saying there is no override", async () => {
    const outcome = await baselineBumpRefusal({
      cwd: "/w/repo",
      head: HEAD,
      home: "/w/home",
      landingBranch: undefined,
      read: () =>
        Promise.resolve({ details: ["a.json has no Codex witness", "b.json has no Codex witness"], kind: "refused" }),
    });

    expect(outcome).toEqual({
      refusal: [
        "baseline-bump-unwitnessed: a.json has no Codex witness",
        "baseline-bump-unwitnessed: b.json has no Codex witness",
        "baseline-bump-unwitnessed has no acknowledgement and no escape hatch: --acknowledge and --acknowledge-all " +
          "do not reach it. Take the Codex witness review each line names on the pull request's head, then land again.",
      ],
      setAside: [],
    });
  });
});
