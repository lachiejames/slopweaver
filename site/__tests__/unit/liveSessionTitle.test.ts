/*
 * What the Machine tile calls one live process: the working card that opens it, else any seat in the same reading
 * whose transcript it is, as plain text, else not read — a seat idle at that instant is no longer "title not read".
 */
import { describe, expect, it } from "vitest";

import type { Seat } from "../../components/live/readNow";
import { liveSessionTitleOf } from "../../lib/liveSessionTitle";
import type { WorkingSessionCard } from "../../lib/workingSessions";

const TRANSCRIPT = "3f1c9a2e-7b4d-4e8a-9c1f-5d2b7e9a3c60";

/** A seat as `session watch` prints one. */
const seat = (over: Partial<Seat>): Seat => ({
  attentionKind: undefined,
  cwd: "/w/acme-fix",
  host: "claude",
  lastActivityAtIso: undefined,
  lastEventName: "agent.hook.Stop",
  manager: false,
  mapped: true,
  openedAtIso: undefined,
  quietMinutes: 14,
  sessionId: `claude-${TRANSCRIPT}`,
  sessionTitle: undefined,
  signal: "idle",
  title: "Fix the ABC-1 retry loop",
  toolCalls: 3,
  workspaceId: "id-1",
  workspaceRef: "workspace:1",
  ...over,
});

/** A working card over a seat, as the Agents tile builds one. */
const card = ({ transcriptId }: { transcriptId: string }): WorkingSessionCard => ({
  key: "id-1",
  manager: false,
  phase: { kind: "not-read" },
  placement: undefined,
  row: undefined,
  seat: seat({ signal: "working" }),
  title: "Fix the ABC-1 retry loop",
  titleSource: "cmux-title",
  transcriptId,
});

describe("liveSessionTitleOf", () => {
  it("opens the working card whose transcript the process is", () => {
    const working = card({ transcriptId: TRANSCRIPT });
    expect(liveSessionTitleOf({ cards: [working], seats: [], transcriptId: TRANSCRIPT })).toEqual({
      card: working,
      kind: "card",
    });
  });

  it("titles an idle seat's process off the reading, with no card to open", () => {
    expect(liveSessionTitleOf({ cards: [], seats: [seat({})], transcriptId: TRANSCRIPT })).toEqual({
      kind: "seat",
      title: "Fix the ABC-1 retry loop",
    });
  });

  it("prefers the title the session gave itself, and calls the supervisor Supervisor", () => {
    expect([
      liveSessionTitleOf({ cards: [], seats: [seat({ sessionTitle: "Sort the queue" })], transcriptId: TRANSCRIPT }),
      liveSessionTitleOf({ cards: [], seats: [seat({ manager: true })], transcriptId: TRANSCRIPT }),
    ]).toEqual([
      { kind: "seat", title: "Sort the queue" },
      { kind: "seat", title: "Supervisor" },
    ]);
  });

  it("says not read when no seat names the process, or the seat that does carries no usable title", () => {
    expect([
      liveSessionTitleOf({ cards: [], seats: [seat({ sessionId: undefined })], transcriptId: TRANSCRIPT }),
      liveSessionTitleOf({ cards: [], seats: [seat({ title: "acme-fix" })], transcriptId: TRANSCRIPT }),
    ]).toEqual([{ kind: "not-read" }, { kind: "not-read" }]);
  });

  it("titles a desktop-app seat's process by the transcript it bound, and an unbound or Codex one stays not read", () => {
    const app = { sessionId: undefined, workspaceId: "app:a1", workspaceRef: "app:a1" };
    expect([
      liveSessionTitleOf({
        cards: [],
        seats: [seat({ ...app, sessionTitle: "Bind the app seat", transcriptId: TRANSCRIPT })],
        transcriptId: TRANSCRIPT,
      }),
      liveSessionTitleOf({
        cards: [],
        seats: [seat({ ...app, sessionTitle: "Bind the app seat" })],
        transcriptId: TRANSCRIPT,
      }),
      liveSessionTitleOf({
        cards: [],
        seats: [seat({ ...app, host: "codex", sessionTitle: "Bind the app seat", transcriptId: TRANSCRIPT })],
        transcriptId: TRANSCRIPT,
      }),
    ]).toEqual([{ kind: "seat", title: "Bind the app seat" }, { kind: "not-read" }, { kind: "not-read" }]);
  });
});
