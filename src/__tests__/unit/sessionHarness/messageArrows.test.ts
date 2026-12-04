/**
 * The second lifetime tripwire's verdict, row by row of its table: which arrows send and which hold, on both hosts,
 * with the pin present, absent and unreadable.
 */
import { describe, expect, it } from "vitest";
import {
  type MessageCaller,
  type MessageTarget,
  messageArrowVerdict,
  targetHost,
} from "../../../sessionHarness/messageArrows.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";

const CMUX_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: {
    pinnedAtIso: "2026-12-02T00:00:00.000Z",
    session: { host: "claude-code", id: "sess-chair" },
    workspaceId: "ws-chair",
    workspaceRef: "workspace:1",
  },
};

const APP_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: {
    appSessionId: "app-chair",
    pinnedAtIso: "2026-12-02T00:00:00.000Z",
    session: { host: "claude-code", id: "sess-chair" },
  },
};

const SEAT: MessageTarget = { handle: "workspace:7", id: "ws-seat", pinned: false, title: "acme-run" };
const APP_SEAT: MessageTarget = { handle: "app:app-seat", id: "app-seat", pinned: false, title: "acme-run" };
const CMUX_CHAIR: MessageTarget = { handle: "workspace:1", id: "ws-chair", pinned: false, title: undefined };
const APP_CHAIR: MessageTarget = { handle: "app:app-chair", id: "app-chair", pinned: false, title: undefined };

const CHAIR_SESSION = { host: "claude-code", id: "sess-chair" } as const;
const CHAIR_CALLER: MessageCaller = { host: "cmux", id: "ws-chair", kind: "session", vendor: CHAIR_SESSION };
const APP_CHAIR_CALLER: MessageCaller = { host: "app", id: "app-chair", kind: "session", vendor: CHAIR_SESSION };
/** A fresh session in the recorded workspace: the record's location, another session's identity. */
const FRESH_IN_CHAIR_WORKSPACE: MessageCaller = {
  host: "cmux",
  id: "ws-chair",
  kind: "session",
  vendor: { host: "claude-code", id: "sess-fresh" },
};
const NOT_THE_RECORDED_SESSION =
  "it runs where the pin record locates the supervisor but is not the session the record names — the supervisor " +
  "re-records with `slopweaver cmux pin` from there";
const SEAT_CALLER: MessageCaller = { host: "cmux", id: "ws-other", kind: "session" };

const ALLOWED =
  "only the supervisor messages a session; a session reports to the supervisor with SendMessage, and the supervisor relays";

describe("messageArrowVerdict", () => {
  it.each<{ name: string; caller: MessageCaller; target: MessageTarget; pin: SupervisorPinDisposition }>([
    { caller: CHAIR_CALLER, name: "the cmux chair to a cmux seat", pin: CMUX_PIN, target: SEAT },
    { caller: CHAIR_CALLER, name: "the cmux chair to an app seat", pin: CMUX_PIN, target: APP_SEAT },
    { caller: APP_CHAIR_CALLER, name: "the app chair to a cmux seat", pin: APP_PIN, target: SEAT },
    { caller: SEAT_CALLER, name: "a session to its own box", pin: CMUX_PIN, target: { ...SEAT, id: "ws-other" } },
    { caller: CHAIR_CALLER, name: "the chair to its own box", pin: CMUX_PIN, target: CMUX_CHAIR },
    { caller: APP_CHAIR_CALLER, name: "the app chair's own courier to its own box", pin: APP_PIN, target: APP_CHAIR },
    { caller: { kind: "none" }, name: "the owner's terminal to a seat", pin: CMUX_PIN, target: SEAT },
  ])("sends $name", ({ caller, target, pin }) => {
    expect(messageArrowVerdict({ caller, pin, target })).toEqual({ kind: "sent" });
  });

  it.each<{
    name: string;
    caller: MessageCaller;
    target: MessageTarget;
    pin: SupervisorPinDisposition;
    detail: string;
  }>([
    {
      caller: SEAT_CALLER,
      detail: `held a message from cmux workspace ws-other to workspace:7: a session never messages another session — ${ALLOWED}`,
      name: "a session to another session",
      pin: CMUX_PIN,
      target: SEAT,
    },
    {
      caller: SEAT_CALLER,
      detail:
        "held a message from cmux workspace ws-other to workspace:1: it is the pinned supervisor, the box the owner " +
        `types into, and text typed there reads as the owner's own — ${ALLOWED}`,
      name: "a session into the cmux chair the pin names",
      pin: CMUX_PIN,
      target: CMUX_CHAIR,
    },
    {
      caller: { kind: "none" },
      detail:
        "held a message from a process in no session to app:app-chair: it is the pinned supervisor, the box the owner " +
        `types into, and text typed there reads as the owner's own — ${ALLOWED}`,
      name: "the owner's terminal into the app chair",
      pin: APP_PIN,
      target: APP_CHAIR,
    },
    {
      caller: { host: "app", id: "app-seat", kind: "session" },
      detail:
        "held a message from app:app-seat to app:app-chair: it is the pinned supervisor, the box the owner " +
        `types into, and text typed there reads as the owner's own — ${ALLOWED}`,
      name: "a worker into the app chair",
      pin: APP_PIN,
      target: APP_CHAIR,
    },
    {
      caller: SEAT_CALLER,
      detail:
        "held a message from cmux workspace ws-other to app:app-chair: it is the pinned supervisor, the box the owner " +
        `types into, and text typed there reads as the owner's own — ${ALLOWED}`,
      name: "a cmux worker into the app chair",
      pin: APP_PIN,
      target: APP_CHAIR,
    },
    {
      caller: CHAIR_CALLER,
      detail:
        "held a message from cmux workspace ws-chair to workspace:9: it is the pinned supervisor, the box the owner " +
        `types into, and text typed there reads as the owner's own — ${ALLOWED}`,
      name: "anyone into a workspace cmux pins and titles as the supervisor, though the record lost it",
      pin: { kind: "absent" },
      target: { handle: "workspace:9", id: "ws-9", pinned: true, title: "/slopweaver:supervisor" },
    },
    {
      caller: { kind: "unproven", why: "the app refused the claim" },
      detail: `held a message from an unverified session to workspace:7: the sending session did not verify (the app refused the claim) — ${ALLOWED}`,
      name: "an unverified claim to a seat",
      pin: CMUX_PIN,
      target: SEAT,
    },
    {
      caller: CHAIR_CALLER,
      detail: `held a message from cmux workspace ws-chair to workspace:7: a session never messages another session — ${ALLOWED}`,
      name: "a session to a seat when no chair is pinned",
      pin: { kind: "absent" },
      target: SEAT,
    },
    {
      caller: { host: "app", id: "ws-chair", kind: "session" },
      detail: `held a message from app:ws-chair to workspace:7: a session never messages another session — ${ALLOWED}`,
      name: "an app session whose id matches the cmux pin's workspace, since the host differs",
      pin: CMUX_PIN,
      target: SEAT,
    },
    {
      caller: FRESH_IN_CHAIR_WORKSPACE,
      detail: `held a message from cmux workspace ws-chair to workspace:7: ${NOT_THE_RECORDED_SESSION} — ${ALLOWED}`,
      name: "a fresh session in the recorded workspace to a seat, since the record names another session",
      pin: CMUX_PIN,
      target: SEAT,
    },
    {
      caller: { host: "cmux", id: "ws-chair", kind: "session" },
      detail: `held a message from cmux workspace ws-chair to workspace:7: ${NOT_THE_RECORDED_SESSION} — ${ALLOWED}`,
      name: "a session in the recorded workspace this process cannot name",
      pin: CMUX_PIN,
      target: SEAT,
    },
    {
      caller: { ...APP_CHAIR_CALLER, vendor: { host: "codex", id: "sess-chair" } },
      detail: `held a message from app:app-chair to workspace:7: ${NOT_THE_RECORDED_SESSION} — ${ALLOWED}`,
      name: "the recorded app session running the same id under another host",
      pin: APP_PIN,
      target: SEAT,
    },
    {
      caller: CHAIR_CALLER,
      detail:
        "held a message from cmux workspace ws-chair to workspace:7: the pin is torn, so neither end's role can be said " +
        `— ${ALLOWED}`,
      name: "anything while the pin will not read",
      pin: { kind: "unreadable", named: [], why: "the pin is torn" },
      target: SEAT,
    },
  ])("holds $name", ({ caller, target, pin, detail }) => {
    expect(messageArrowVerdict({ caller, pin, target })).toEqual({ detail, kind: "held" });
  });
});

describe("targetHost", () => {
  it("reads an app handle as the app and anything else as cmux", () => {
    expect([targetHost({ handle: "app:s-1" }), targetHost({ handle: "workspace:3" })]).toEqual(["app", "cmux"]);
  });
});
