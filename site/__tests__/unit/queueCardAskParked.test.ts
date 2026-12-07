/*
 * A run parked on the owner whose seat was closed on an APP seat, from the published board row to the Queue card the
 * owner reads. MEASURED: the board's reason opens on the seat's address — `parked, seat closed (app:<uuid>; <worktree>
 * on <branch>) — waiting on the owner: …` — the ask card drew everything in it bar the question, and the machine-id form
 * refused the card, so the owner's question was withheld from the Queue. The board now publishes the waiting sentence
 * apart, as `waitingReason`, and the card reads that.
 */

import { describe, expect, it } from "vitest";

import { readBoard } from "../../components/live/read";
import type { LiveState } from "../../components/live/useLive";
import { carriesMachineId } from "../../lib/machineIds";
import { type QueueRow, rowsOf } from "../../lib/queueRows";
import { ACME_PLACER } from "../organisationFixture";

const LOADING = { phase: "loading" } as const;

/** A synthetic app seat's reference — the shape the app harness journals, never a real seat. */
const APP_SEAT = "app:a0000000-0000-4000-8000-000000000001";
const QUESTION = "Do the windows you saw match the app's own cards, or was it something else?";
const WAITING = `waiting on the owner: ${QUESTION}`;

/** The ask as `handover list --json` publishes a run parked on the owner with its seat closed. */
const PARKED_ASK = {
  kind: "ask",
  ownerWait: "owner",
  question: QUESTION,
  reason: `parked, seat closed (${APP_SEAT}; /wt/windows on windows) — ${WAITING}`,
  run: "waiting-on-owner",
  section: "WAITING ON OWNER",
  slug: "what-the-windows-were",
  status: "ready",
  waitingReason: WAITING,
};

function ready<T>({ value }: { value: T }): LiveState<T> {
  return {
    fixture: undefined,
    observedAtIso: "2026-12-07T14:00:00.000Z",
    phase: "ready",
    stampedByRoute: false,
    value,
  };
}

function rowsFor({ asks }: { asks: readonly unknown[] }): readonly QueueRow[] {
  return rowsOf({
    acts: LOADING,
    board: ready({ value: readBoard({ rows: asks, unresolved: 0 })! }),
    drafts: LOADING,
    hands: LOADING,
    imports: LOADING,
    landing: LOADING,
    placer: ACME_PLACER,
    posts: LOADING,
    reviewers: LOADING,
    reviews: LOADING,
    standing: LOADING,
  });
}

describe("the ask card of a run parked on an app seat", () => {
  it("the published reason carries a machine id — the input this guards is real", () => {
    expect(carriesMachineId({ text: PARKED_ASK.reason })).toBe(true);
  });

  it("is drawn, its what naming the wait and never the seat", () => {
    const [row] = rowsFor({ asks: [PARKED_ASK] });
    expect(row!.record.form).toEqual({ kind: "drawn" });
    expect(row!.card.what!.whole).toBe("The run is parked: waiting on the owner.");
  });

  it("falls back to the board reason on a board cut before the field — and that card is still refused", () => {
    const { waitingReason: _absent, ...older } = PARKED_ASK;
    const [row] = rowsFor({ asks: [older] });
    expect(row!.record.form.kind).toBe("refused");
  });
});
