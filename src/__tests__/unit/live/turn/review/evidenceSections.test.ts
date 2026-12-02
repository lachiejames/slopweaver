/**
 * Sections 5–9 of the reviewer's packet, composed on their own: the sanctioned plan, the citations, the directive
 * count and the named voice principles each render from the inputs, and an empty input reads as checked.
 */
import { describe, expect, it } from "vitest";

import { packetEvidenceSections } from "../../../../../live/turn/reviewEvidenceSections.js";
import { ANSWER, DECISION } from "./harness.js";

describe("packetEvidenceSections", () => {
  it("names each sanctioned read, each citation, the directive count and each voice principle", () => {
    const lines = packetEvidenceSections({
      answer: ANSWER,
      briefPath: "/acme/brief.json",
      decision: DECISION,
      ownerDirectiveCount: 2,
      voicePrinciples: ["lead with the number"],
    });
    expect(lines[2]).toBe("- `fleet-status` (required): to read the live pool");
    expect(lines).toContain("- [1] https://example.slack.com/archives/C1/p1785000000000100");
    expect(lines).toContain(
      "2 loaded. Read `/acme/brief.json` at `routingInput.ownerDirectives` and apply any whose described situation matches; never quote one.",
    );
    expect(lines).toContain("1. lead with the number");
  });

  it("reads an empty plan, an empty directive set and no voice principles as checked rather than missing", () => {
    const lines = packetEvidenceSections({
      answer: ANSWER,
      briefPath: "/acme/brief.json",
      decision: { ...DECISION, needs: [] },
      ownerDirectiveCount: 0,
      voicePrinciples: [],
    });
    expect(lines[2]).toBe(
      "- none — the decision named no live reads; the answer must rest on context and judgement alone",
    );
    expect(lines).toContain("None loaded — there is no owner correction to apply to these records.");
    expect(lines).toContain("- none loaded — only the standing public voice rules apply.");
  });
});
