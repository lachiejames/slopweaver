/**
 * `handover start` tells the seat to state whose work its row is when the row does not say what its work is for: it
 * states no workspace, or it was placed by the console the owner was looking at rather than by what the words are for.
 */
import { describe, expect, it } from "vitest";

import { startOpenedLines } from "../../../cli/commands/handover/startRecap.js";
import { parseHandoverDoc } from "../../../handover/doc.js";
import { workspaceJudgementLine } from "../../../handover/workspaceJudgement.js";

const LINE =
  "  NEXT: this row does not say what its work is for — read what it is for, then state it before proceeding: " +
  '`slopweaver handover set-workspace talk-abc --workspace team|self --because "<why>"`';

/** One doc with the given front-matter lines below its slug and status. */
function docWith({ lines }: { lines: readonly string[] }) {
  return parseHandoverDoc({
    path: "/h/talk-abc.md",
    text: ["---", "slug: talk-abc", "status: ready", ...lines, "---", ""].join("\n"),
  });
}

describe("workspaceJudgementLine", () => {
  it("asks for a statement when the row states no workspace", () => {
    expect(workspaceJudgementLine({ doc: docWith({ lines: [] }) })).toBe(LINE);
  });

  it("asks for one when the row was placed by the console it was said on, in either workspace", () => {
    const placedBy = ({ workspace }: { workspace: "team" | "self" }) =>
      workspaceJudgementLine({
        doc: docWith({
          lines: [
            `workspace: ${workspace}`,
            `workspaceBecause: "the owner said it on the ${workspace} console, over no card"`,
          ],
        }),
      });
    expect([placedBy({ workspace: "self" }), placedBy({ workspace: "team" })]).toEqual([LINE, LINE]);
  });

  it("says nothing when the row states a workspace for its own reason", () => {
    const doc = docWith({
      lines: ["workspace: team", 'workspaceBecause: "a reply owed to someone who wrote to the owner"'],
    });
    expect([doc.workspaceBecause, workspaceJudgementLine({ doc })]).toEqual([
      "a reply owed to someone who wrote to the owner",
      undefined,
    ]);
  });

  it("says nothing when the row states a workspace and gives no reason, which is the writer's own call", () => {
    expect(workspaceJudgementLine({ doc: docWith({ lines: ["workspace: self"] }) })).toBe(undefined);
  });

  it("reads only the exact old reason, never one that merely mentions a console", () => {
    const doc = docWith({
      lines: [
        "workspace: self",
        'workspaceBecause: "the owner said it on the self console, over no card, about the fleet"',
      ],
    });
    expect(workspaceJudgementLine({ doc })).toBe(undefined);
  });
});

describe("handover start's recap", () => {
  it("ends on the statement line after the NEXT line, and after a held question too", () => {
    const doc = docWith({ lines: [] });
    const opened = ({ inheritedQuestion }: { inheritedQuestion: string | undefined }) =>
      startOpenedLines({ branch: "work", doc, inheritedQuestion, journalPath: "/runs/talk-abc.jsonl", results: [] }).at(
        -1,
      );
    expect([opened({ inheritedQuestion: undefined }), opened({ inheritedQuestion: "which one?" })]).toEqual([
      LINE,
      LINE,
    ]);
  });

  it("carries no statement line for a row that already says whose work it is", () => {
    const doc = docWith({ lines: ["workspace: self", 'workspaceBecause: "the fleet\'s own landing tooling"'] });
    const lines = startOpenedLines({
      branch: "work",
      doc,
      inheritedQuestion: undefined,
      journalPath: "/runs/talk-abc.jsonl",
      results: [],
    });
    expect(lines.filter((line) => line.includes("set-workspace"))).toEqual([]);
  });
});
