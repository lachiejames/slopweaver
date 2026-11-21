/*
 * Whose work a relayed steer is: the card the owner spoke over when it is placed, and nothing when they spoke over no
 * card, or the card is itself a finding or one the page cannot see — so a relay row is placed whenever the card says,
 * never by the console the owner was looking at, and never wears a guess.
 */
import { describe, expect, it } from "vitest";

import { type PlacedQueueRow, relayWorkspace } from "../../lib/relayWorkspace";

const ACME_ROW: PlacedQueueRow = {
  key: "ask:iso-evidence-for-the-access-review",
  placement: {
    by: [{ source: "stated", value: "team", workspace: "team" }],
    kind: "placed",
    workspace: "team",
  },
};

const FOLDED_ROW: PlacedQueueRow = {
  aliases: ["act:first-press"],
  key: "act:latest-press",
  placement: {
    by: [{ source: "repository", value: "lachiejames/slopweaver", workspace: "self" }],
    kind: "placed",
    workspace: "self",
  },
};

const UNPLACED_ROW: PlacedQueueRow = {
  key: "ask:a-row-naming-nothing",
  placement: { kind: "unplaced", why: "names no pull request, Slack destination or workspace" },
};

const ROWS = [ACME_ROW, FOLDED_ROW, UNPLACED_ROW];

describe("relayWorkspace", () => {
  it("states the card's own workspace when it is placed", () => {
    expect(relayWorkspace({ about: ACME_ROW.key, rows: ROWS })).toEqual({
      because: "the owner's words answer ask:iso-evidence-for-the-access-review, which is placed in team",
      workspace: "team",
    });
  });

  it("finds the card by an alias the row answers to", () => {
    expect(relayWorkspace({ about: "act:first-press", rows: ROWS })).toEqual({
      because: "the owner's words answer act:first-press, which is placed in self",
      workspace: "self",
    });
  });

  it("states nothing over a card that is a finding, so the row stays one rather than wearing a guess", () => {
    expect(relayWorkspace({ about: UNPLACED_ROW.key, rows: ROWS })).toBe(undefined);
  });

  it("states nothing over no card, with a placed card on the Queue and with none", () => {
    expect([relayWorkspace({ about: "", rows: ROWS }), relayWorkspace({ about: "", rows: [] })]).toEqual([
      undefined,
      undefined,
    ]);
  });

  it("states one workspace when every row answering to the key agrees, and nothing when two disagree", () => {
    const slopweaverCopy: PlacedQueueRow = { ...FOLDED_ROW, aliases: [ACME_ROW.key], key: "ask:joined-later" };
    const unplacedCopy: PlacedQueueRow = { ...UNPLACED_ROW, key: ACME_ROW.key };
    expect([
      relayWorkspace({ about: ACME_ROW.key, rows: [ACME_ROW, ACME_ROW] })!.workspace,
      relayWorkspace({ about: ACME_ROW.key, rows: [ACME_ROW, slopweaverCopy] }),
      relayWorkspace({ about: ACME_ROW.key, rows: [slopweaverCopy, ACME_ROW] }),
      relayWorkspace({ about: ACME_ROW.key, rows: [ACME_ROW, unplacedCopy] }),
    ]).toEqual(["team", undefined, undefined, undefined]);
  });

  it("states nothing over a card the page's Queue does not hold, which may be loading or in the other workspace", () => {
    expect([
      relayWorkspace({ about: ACME_ROW.key, rows: [] }),
      relayWorkspace({ about: "recipe:nightly-sync", rows: ROWS }),
    ]).toEqual([undefined, undefined]);
  });
});
