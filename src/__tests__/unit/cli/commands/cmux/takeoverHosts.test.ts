/**
 * `cmux takeover --dry-run`'s one line for every pairing of hosts: it names only the acts that pairing really takes,
 * in the order it takes them — the successor's record first, then the predecessor's release — with no unpin or title
 * for an app session, and an app predecessor closed through the desktop app.
 */
import { describe, expect, it } from "vitest";

import { type GatedPredecessor, takeoverDryRunLine } from "../../../../../cli/commands/cmux/takeoverHosts.js";
import type { TakeoverCaller } from "../../../../../supervisor/takeoverSeat.js";
import { workspace } from "../session/closeDoneHarness.js";

const APP_PREDECESSOR_ID = "5f0c2a1e-7d3b-4c8e-9a6f-1b2c3d4e5f60";
const APP_CALLER_ID = "7a1d3e5f-2b4c-4d6e-8f0a-1c3e5a7b9d20";

const CMUX_PREDECESSOR: GatedPredecessor = {
  kind: "cmux",
  run: {
    row: {
      lastEventIso: "2026-11-25T01:00:00.000Z",
      sessionKey: "k-367",
      status: "open",
      workspaceRef: "workspace:367",
    },
    slug: "abc-1-chair",
  },
  workspace: workspace({
    currentDirectory: "/wt/abc-1-chair",
    title: "/slopweaver:supervisor",
    workspaceId: "ws-367",
    workspaceRef: "workspace:367",
  }),
};

const APP_PREDECESSOR: GatedPredecessor = {
  appSessionId: APP_PREDECESSOR_ID,
  kind: "app",
  label: `app:${APP_PREDECESSOR_ID}`,
  run: {
    row: {
      lastEventIso: "2026-11-25T01:00:00.000Z",
      sessionId: APP_PREDECESSOR_ID,
      sessionKey: "k-368",
      status: "open",
    },
    slug: "abc-2-chair",
  },
  target: {
    session: {
      description: undefined,
      directory: "/wt/abc-2-chair",
      groupId: "app",
      handle: `app:${APP_PREDECESSOR_ID}`,
      id: APP_PREDECESSOR_ID,
      latestConversationMessage: undefined,
      latestSubmittedAtIso: undefined,
      latestSubmittedMessage: undefined,
      pinned: false,
      selected: false,
      title: "abc-2-chair",
    },
  },
};

const CMUX_CALLER: TakeoverCaller = { kind: "cmux", workspaceId: "ws-400" };
const APP_CALLER: TakeoverCaller = { appSessionId: APP_CALLER_ID, kind: "app" };

const CMUX_CLOSE =
  "close workspace:367 (forced only when its screen proves it idle, or its one background work is a keep-alive another watch covers)";
const APP_CLOSE = `close app:${APP_PREDECESSOR_ID} through the desktop app, which holds a session it cannot prove finished`;

const GONE_PREDECESSOR: GatedPredecessor = {
  kind: "gone",
  run: {
    label: "workspace:369",
    row: {
      lastEventIso: "2026-11-25T01:00:00.000Z",
      sessionKey: "k-369",
      status: "open",
      workspaceRef: "workspace:369",
    },
    slug: "abc-3-chair",
  },
  target: { kind: "cmux", workspaceId: "ws-369", workspaceRef: "workspace:369" },
};

const CMUX_SEAT = "pin+title this session and replace the supervisor pin record with it";
const APP_SEAT = `replace the supervisor pin record with app:${APP_CALLER_ID}`;

describe("takeoverDryRunLine: the successor is seated first, the predecessor released after", () => {
  it("pins, titles and records this session, then unpins and closes through cmux when both sides are cmux", () => {
    expect(takeoverDryRunLine({ caller: CMUX_CALLER, predecessor: CMUX_PREDECESSOR })).toBe(
      `cmux takeover: --dry-run — would ${CMUX_SEAT}, then unpin workspace:367, ${CMUX_CLOSE}, then close abc-1-chair's board row either way`,
    );
  });

  it("records the app caller instead of pinning or titling it, then unpins a cmux predecessor", () => {
    expect(takeoverDryRunLine({ caller: APP_CALLER, predecessor: CMUX_PREDECESSOR })).toBe(
      `cmux takeover: --dry-run — would ${APP_SEAT}, then unpin workspace:367, ${CMUX_CLOSE}, then close abc-1-chair's board row either way`,
    );
  });

  it("removes no app predecessor's record and unpins nothing of it, and closes it through the app", () => {
    expect(takeoverDryRunLine({ caller: CMUX_CALLER, predecessor: APP_PREDECESSOR })).toBe(
      `cmux takeover: --dry-run — would ${CMUX_SEAT}, then leave app:${APP_PREDECESSOR_ID} no cmux pin to release, ${APP_CLOSE}, then close abc-2-chair's board row either way`,
    );
  });

  it("names no cmux act at all when both sides are app sessions", () => {
    expect(takeoverDryRunLine({ caller: APP_CALLER, predecessor: APP_PREDECESSOR })).toBe(
      `cmux takeover: --dry-run — would ${APP_SEAT}, then leave app:${APP_PREDECESSOR_ID} no cmux pin to release, ${APP_CLOSE}, then close abc-2-chair's board row either way`,
    );
  });

  it("releases nothing of a gone predecessor and ends its ledger row", () => {
    expect(takeoverDryRunLine({ caller: CMUX_CALLER, predecessor: GONE_PREDECESSOR })).toBe(
      `cmux takeover: --dry-run — would ${CMUX_SEAT}, then leave nothing of workspace:369 to release, end workspace:369's ledger row, since its host no longer holds it, then close abc-3-chair's board row either way`,
    );
  });
});
