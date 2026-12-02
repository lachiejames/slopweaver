/**
 * One line into a chair the desktop app hosts, over a fake harness: it resolves the chair's own handle and delivers
 * `later`, never `turn` or `now`; behind the message-arrow guard only the chair's own courier gets through, and every
 * failure is a recorded delivery, never a throw.
 */
import { describe, expect, it } from "vitest";

import { err, ok } from "../../../lib/result.js";
import { SessionHarnessErrors } from "../../../sessionHarness/errors.js";
import { messageArrowGuardedHarness } from "../../../sessionHarness/messageArrowGuard.js";
import type { MessageCaller } from "../../../sessionHarness/messageArrows.js";
import type {
  HarnessMessageDisposition,
  HarnessSession,
  SessionDelivery,
  SessionHarness,
} from "../../../sessionHarness/sessionHarness.js";
import type { SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { APP_CHAIR_DELIVERY, deliverLineToAppChair } from "../../../talk/appChairDelivery.js";

const APP_ID = "a0000107-0000-4000-8000-0000000000a1";
const HANDLE = `app:${APP_ID}`;
const AT = "2026-12-02T01:00:00.000Z";
const LINE = "the owner spoke — read ABC-1 on the board";

const CHAIR: HarnessSession = {
  description: undefined,
  directory: "/work/acme",
  groupId: "app",
  handle: HANDLE,
  id: APP_ID,
  latestConversationMessage: undefined,
  latestSubmittedAtIso: undefined,
  latestSubmittedMessage: undefined,
  pinned: false,
  selected: false,
  title: "supervisor",
};

const APP_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: { appSessionId: APP_ID, pinnedAtIso: AT, session: { host: "claude-code", id: "c-1" } },
};

/** A harness that resolves the chair and records every message that reached it. */
function recordingHarness({ disposition = "submitted" }: { disposition?: HarnessMessageDisposition } = {}): {
  readonly harness: SessionHarness;
  readonly resolved: string[];
  readonly reached: { delivery: SessionDelivery; handle: string; text: string }[];
} {
  const resolved: string[] = [];
  const reached: { delivery: SessionDelivery; handle: string; text: string }[] = [];
  const unsupported = () => Promise.resolve(ok(undefined));
  const harness: SessionHarness = {
    close: () => Promise.resolve(ok({ forced: false, kind: "closed" as const })),
    interrupt: unsupported,
    list: () => Promise.resolve(ok([CHAIR])),
    message: ({ delivery, target, text }) => {
      reached.push({ delivery, handle: target.session.handle, text });
      return Promise.resolve(ok({ disposition, interrupted: false }));
    },
    park: ({ target }) => Promise.resolve(ok({ forced: false, kind: "parked" as const, session: target.session })),
    pressStop: unsupported,
    resolve: ({ handle }) => {
      resolved.push(handle);
      return Promise.resolve(ok({ session: CHAIR }));
    },
  };
  return { harness, reached, resolved };
}

/** The same harness behind the message-arrow guard, sending as one caller under the app pin. */
function guardedAs({ caller, harness }: { caller: MessageCaller; harness: SessionHarness }): SessionHarness {
  return messageArrowGuardedHarness({ deps: { caller: async () => caller, pin: () => APP_PIN }, harness });
}

describe("deliverLineToAppChair", () => {
  it("delivers later, never turn or now", () => {
    expect(APP_CHAIR_DELIVERY).toBe("later");
  });

  it("resolves the chair's own handle and delivers the line once, later, recording it typed", async () => {
    const { harness, reached, resolved } = recordingHarness();
    const delivery = await deliverLineToAppChair({
      handle: HANDLE,
      harness,
      line: LINE,
      nowIso: () => AT,
      via: "courier",
    });
    expect(resolved).toEqual([HANDLE]);
    expect(reached).toEqual([{ delivery: "later", handle: HANDLE, text: LINE }]);
    expect(delivery).toEqual({
      atIso: AT,
      detail: `typed into the supervisor's chat (${HANDLE}) as a turn from the owner`,
      kind: "typed",
      via: "courier",
    });
  });

  it("records a line the app queued behind the chair's running turn as queued", async () => {
    const { harness } = recordingHarness({ disposition: "queued" });
    const delivery = await deliverLineToAppChair({
      handle: HANDLE,
      harness,
      line: LINE,
      nowIso: () => AT,
      via: "courier",
    });
    expect(delivery.kind).toBe("queued");
  });

  it("lets the chair's own courier through the guard", async () => {
    const { harness, reached } = recordingHarness();
    const guarded = guardedAs({ caller: { host: "app", id: APP_ID, kind: "session" }, harness });
    const delivery = await deliverLineToAppChair({
      handle: HANDLE,
      harness: guarded,
      line: LINE,
      nowIso: () => AT,
      via: "courier",
    });
    expect(delivery.kind).toBe("typed");
    expect(reached).toEqual([{ delivery: "later", handle: HANDLE, text: LINE }]);
  });

  it.each<{ name: string; caller: MessageCaller }>([
    { caller: { kind: "none" }, name: "a console in no session" },
    { caller: { host: "app", id: "a0000107-0000-4000-8000-0000000000b2", kind: "session" }, name: "an app worker" },
    { caller: { host: "cmux", id: "ws-7", kind: "session" }, name: "a cmux worker" },
  ])("holds $name before anything reaches the chair, recording it skipped", async ({ caller }) => {
    const { harness, reached } = recordingHarness();
    const delivery = await deliverLineToAppChair({
      handle: HANDLE,
      harness: guardedAs({ caller, harness }),
      line: LINE,
      nowIso: () => AT,
      via: "direct",
    });
    expect(reached).toEqual([]);
    expect(delivery).toMatchObject({ atIso: AT, kind: "skipped", refusal: "message-arrow-held", via: "direct" });
  });

  it("records a chair the app no longer hosts as skipped, sending nothing", async () => {
    const { harness, reached } = recordingHarness();
    const gone: SessionHarness = {
      ...harness,
      resolve: ({ handle }) =>
        Promise.resolve(err(SessionHarnessErrors.sessionNotFound({ handle, message: "no such session" }))),
    };
    const delivery = await deliverLineToAppChair({
      handle: HANDLE,
      harness: gone,
      line: LINE,
      nowIso: () => AT,
      via: "courier",
    });
    expect(reached).toEqual([]);
    expect(delivery).toEqual({
      atIso: AT,
      detail: `not typed: the chair ${HANDLE} is not reachable: no such session`,
      kind: "skipped",
      refusal: "session-not-found",
      via: "courier",
    });
  });

  it("records a message whose answer never came as unconfirmed", async () => {
    const { harness } = recordingHarness();
    const silent: SessionHarness = {
      ...harness,
      message: () =>
        Promise.resolve(
          err(
            SessionHarnessErrors.unavailable({
              causeCode: "TIMEOUT",
              message: "no answer in 10s",
              operation: "message",
            }),
          ),
        ),
    };
    const delivery = await deliverLineToAppChair({
      handle: HANDLE,
      harness: silent,
      line: LINE,
      nowIso: () => AT,
      via: "courier",
    });
    expect(delivery.kind).toBe("unconfirmed");
  });
});
