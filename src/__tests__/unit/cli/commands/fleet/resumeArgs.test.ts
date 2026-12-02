/**
 * What `fleet resume` decides from its arguments alone: a whole pass, one seat, a dry run of either, or a usage refusal.
 */
import { describe, expect, it } from "vitest";

import { resumeInvocation } from "../../../../../cli/commands/fleet/resumeArgs.js";

describe("resumeInvocation", () => {
  it("runs the whole pass when nothing is named", () => {
    expect(resumeInvocation({ dryRun: false, episode: undefined, positionals: [] })).toEqual({
      dryRun: false,
      kind: "run",
      seat: undefined,
    });
  });

  it("keeps the desktop's episode on a whole pass", () => {
    expect(resumeInvocation({ dryRun: false, episode: "ep-1", positionals: [] })).toEqual({
      dryRun: false,
      kind: "run",
      seat: undefined,
    });
  });

  it("names one seat, for real or as a dry run", () => {
    expect([
      resumeInvocation({ dryRun: false, episode: undefined, positionals: ["supervisor"] }),
      resumeInvocation({ dryRun: true, episode: undefined, positionals: ["workspace:7"] }),
    ]).toEqual([
      { dryRun: false, kind: "run", seat: "supervisor" },
      { dryRun: true, kind: "run", seat: "workspace:7" },
    ]);
  });

  it("refuses two seats", () => {
    expect(resumeInvocation({ dryRun: false, episode: undefined, positionals: ["a", "b"] })).toEqual({
      kind: "usage",
      problem: "takes at most one seat (got a b)",
    });
  });

  it("refuses an empty seat name", () => {
    expect(resumeInvocation({ dryRun: false, episode: undefined, positionals: [" "] })).toEqual({
      kind: "usage",
      problem: "a seat name cannot be empty",
    });
  });

  it("refuses --episode beside a seat or a dry run", () => {
    expect([
      resumeInvocation({ dryRun: false, episode: "ep-1", positionals: ["supervisor"] }),
      resumeInvocation({ dryRun: true, episode: "ep-1", positionals: [] }),
    ]).toEqual([
      { kind: "usage", problem: "--episode is the desktop's whole-fleet pass, so it cannot name one seat" },
      { kind: "usage", problem: "--episode is the desktop's whole-fleet pass, so it cannot be a dry run" },
    ]);
  });
});
