/**
 * The one sentence keeping a seat started on a console relay's row out of the talk turns and attachments folders:
 * which rows carry it, and where `handover start` prints it.
 */
import { describe, expect, it } from "vitest";

import { startOpenedLines } from "../../../cli/commands/handover/startRecap.js";
import { parseHandoverDoc } from "../../../handover/doc.js";
import { isRelayRowAnchor, RELAY_SEAT_FENCE, withRelaySeatFence } from "../../../handover/relaySeatFence.js";

const RELAY_ANCHOR = "talk:0f1e2d3c-0000-4968-8776-655443322110";

describe("isRelayRowAnchor", () => {
  it("reads a relay's anchor, and one spelled with edge blanks or capitals, as a relay row's", () => {
    expect([
      isRelayRowAnchor({ anchor: RELAY_ANCHOR }),
      isRelayRowAnchor({ anchor: `  ${RELAY_ANCHOR.toUpperCase()} ` }),
    ]).toEqual([true, true]);
  });

  // A safety sentence errs toward being printed: a malformed turn id is still a relay row's anchor.
  it("reads a `talk:` anchor whose turn id is malformed as a relay row's too", () => {
    expect(isRelayRowAnchor({ anchor: "talk:not-a-uuid" })).toBe(true);
  });

  it("reads no anchor, a call's anchor and a Slack link as anything but a relay row's", () => {
    expect([
      isRelayRowAnchor({ anchor: undefined }),
      isRelayRowAnchor({ anchor: "talk-call:0f1e2d3c-0000-4968-8776-655443322110" }),
      isRelayRowAnchor({ anchor: "https://acme.slack.com/archives/C0FIXTURE/p1700000000000000" }),
    ]).toEqual([false, false, false]);
  });
});

describe("RELAY_SEAT_FENCE", () => {
  it("names both folders and the supervisor's brief, one fact per sentence", () => {
    expect(RELAY_SEAT_FENCE).toBe(
      "This row was relayed from the console. A seat started on it opens nothing under $SLOPWEAVER_HOME/talk/turns " +
        "or $SLOPWEAVER_HOME/talk/attachments, even where its doc names a path there. It opens no other relay row's " +
        "doc either. The supervisor's brief carries what the work needs.",
    );
  });

  it("carries no backtick, because the pickup line it leads is typed into a live surface", () => {
    expect(RELAY_SEAT_FENCE.includes("`")).toBe(false);
  });
});

describe("withRelaySeatFence", () => {
  it("leads a relay row's instruction with the sentence, once", () => {
    expect(withRelaySeatFence({ anchor: RELAY_ANCHOR, text: "Read the doc." })).toBe(
      `${RELAY_SEAT_FENCE} Read the doc.`,
    );
  });

  it("leaves any other row's instruction byte for byte as it was", () => {
    expect([
      withRelaySeatFence({ anchor: undefined, text: "Read the doc." }),
      withRelaySeatFence({ anchor: "https://acme.slack.com/archives/C0FIXTURE/p1", text: "Read the doc." }),
    ]).toEqual(["Read the doc.", "Read the doc."]);
  });
});

/** A ready ask row on disk, anchored where the caller says. */
function rowWith({ anchor }: { anchor: string | undefined }): ReturnType<typeof parseHandoverDoc> {
  const anchorLine = anchor === undefined ? [] : [`anchor: ${anchor}`];
  return parseHandoverDoc({
    path: "/h/a-row.md",
    text: ["---", "slug: a-row", "kind: ask", "status: ready", ...anchorLine, "---", ""].join("\n"),
  });
}

describe("startOpenedLines on a relay row", () => {
  it("prints the sentence directly under the doc's path", () => {
    const lines = startOpenedLines({
      branch: "work",
      doc: rowWith({ anchor: RELAY_ANCHOR }),
      inheritedQuestion: undefined,
      journalPath: "/runs/a-row.jsonl",
      results: [],
    });
    expect(lines.slice(2, 4)).toEqual(["  doc:     /h/a-row.md", `  ${RELAY_SEAT_FENCE}`]);
  });

  it("prints it too when the run opens waiting on the owner", () => {
    const lines = startOpenedLines({
      branch: "work",
      doc: rowWith({ anchor: RELAY_ANCHOR }),
      inheritedQuestion: "Which base?",
      journalPath: "/runs/a-row.jsonl",
      results: [],
    });
    expect(lines.slice(2, 4)).toEqual(["  doc:     /h/a-row.md", `  ${RELAY_SEAT_FENCE}`]);
  });

  it("prints nothing new for a row anchored anywhere else", () => {
    const lines = startOpenedLines({
      branch: "work",
      doc: rowWith({ anchor: undefined }),
      inheritedQuestion: undefined,
      journalPath: "/runs/a-row.jsonl",
      results: [],
    });
    expect(lines.slice(2, 4)).toEqual(["  doc:     /h/a-row.md", "  0 probe(s) to satisfy:"]);
  });
});
