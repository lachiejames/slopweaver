/**
 * The courier's admission over scripted cmux lookups: a first start refuses on the first failed one, as it always has,
 * and a follower a re-exec started asks again until the recorded supervisor is confirmed in its workspace, ending at once only on a definite refusal.
 * For a chair the desktop app hosts, only a process whose app session claim names the pinned session, and that the
 * app vouches for over a fake transport, is admitted.
 */
import { describe, expect, it } from "vitest";

import {
  admitCourier,
  appChairAdmission,
  type CourierAdmission,
  chairAdmission,
} from "../../../../../cli/commands/talk/courierAdmission.js";
import { err, ok, type Result } from "../../../../../lib/result.js";
import { APP_SESSION_ID_ENV, type AppHarnessResponse } from "../../../../../sessionHarness/appProtocol.js";
import type { AppTransport, AppTransportFailure } from "../../../../../sessionHarness/appSocketTransport.js";
import type { ChairHost } from "../../../../../talk/chairHost.js";

const AT = "2026-10-31T06:30:00.000Z";

describe("admitCourier", () => {
  const unreachable: CourierAdmission = { kind: "undecided", why: "talk courier could not reach cmux: ECONNREFUSED" };
  const unpinned: CourierAdmission = {
    kind: "undecided",
    why: "talk courier types into the pinned chair, and no workspace is pinned",
  };
  const refused: CourierAdmission = {
    kind: "refused",
    why: "talk courier runs only inside the pinned supervisor chair",
  };

  /** Admission over scripted lookups, recording every sleep and every line said. */
  async function admitOver({
    lookups,
    reexecAtIso,
  }: {
    lookups: CourierAdmission[];
    reexecAtIso: string | undefined;
  }): Promise<{
    readonly refusal: string | undefined;
    readonly asked: number;
    readonly sleeps: number[];
    readonly said: string[];
  }> {
    const sleeps: number[] = [];
    const said: string[] = [];
    let asked = 0;
    const refusal = await admitCourier({
      admit: async () => {
        asked += 1;
        return lookups.shift()!;
      },
      error: ({ line }) => {
        said.push(line);
      },
      reexecAtIso,
      sleep: async ({ ms }) => {
        sleeps.push(ms);
      },
    });
    return { asked, refusal, said, sleeps };
  }

  it("refuses a first start on the first failed lookup, as before", async () => {
    const run = await admitOver({ lookups: [unreachable, { kind: "admitted" }], reexecAtIso: undefined });
    expect(run.refusal).toBe("talk courier could not reach cmux: ECONNREFUSED");
    expect(run.asked).toBe(1);
    expect(run.sleeps).toEqual([]);
  });

  it("asks a re-executed follower's cmux again until it answers, saying so once", async () => {
    const run = await admitOver({ lookups: [unreachable, unreachable, { kind: "admitted" }], reexecAtIso: AT });
    expect(run.refusal).toBe(undefined);
    expect(run.asked).toBe(3);
    expect(run.sleeps).toEqual([5_000, 5_000]);
    expect(run.said).toEqual([
      "talk courier could not reach cmux: ECONNREFUSED — re-executed a moment ago, so asking again every 5s until the recorded supervisor is confirmed in its workspace",
    ]);
  });

  it("waits a re-executed follower through a moment with no chair pinned, as the follower it replaced would", async () => {
    const run = await admitOver({ lookups: [unpinned, unpinned, { kind: "admitted" }], reexecAtIso: AT });
    expect(run.refusal).toBe(undefined);
    expect(run.asked).toBe(3);
  });

  it("refuses a first start with no chair pinned on the first lookup, as before", async () => {
    const run = await admitOver({ lookups: [unpinned, { kind: "admitted" }], reexecAtIso: undefined });
    expect(run.refusal).toBe("talk courier types into the pinned chair, and no workspace is pinned");
    expect(run.asked).toBe(1);
  });

  it("never gives a re-executed follower up while cmux is unreachable, as the follower it replaced would not", async () => {
    const outage: CourierAdmission[] = Array.from({ length: 200 }, () => unreachable);
    const run = await admitOver({ lookups: [...outage, { kind: "admitted" }], reexecAtIso: AT });
    expect(run.refusal).toBe(undefined);
    expect(run.asked).toBe(201);
    expect(run.sleeps.length).toBe(200);
    expect(run.said.length).toBe(1);
  });

  it("ends a re-executed follower at once when cmux comes back and names another chair", async () => {
    const run = await admitOver({ lookups: [unreachable, unreachable, refused], reexecAtIso: AT });
    expect(run.refusal).toBe("talk courier runs only inside the pinned supervisor chair");
    expect(run.asked).toBe(3);
  });

  it("never retries a definite refusal, re-executed or not", async () => {
    const run = await admitOver({ lookups: [refused, { kind: "admitted" }], reexecAtIso: AT });
    expect(run.refusal).toBe("talk courier runs only inside the pinned supervisor chair");
    expect(run.asked).toBe(1);
  });
});

describe("chairAdmission", () => {
  const APP_ID = "a0000107-0000-4000-8000-0000000000a1";
  const OTHER_APP_ID = "a0000107-0000-4000-8000-0000000000b2";
  const CLAUDE_ID = "a0000107-0000-4000-8000-0000000000c1";
  const APP_CHAIR: ChairHost = { appSessionId: APP_ID, handle: `app:${APP_ID}`, kind: "app" };
  const CHAIR = `the pinned supervisor chair (app:${APP_ID})`;

  /** The app session as the app's control plane answers for it. */
  const snapshot = ({ id }: { id: string }) =>
    ({
      directory: "/work/acme",
      handle: `app:${id}`,
      ledgerKey: "abc-1",
      openedAtIso: AT,
      sessionId: id,
      state: "idle",
      title: "supervisor",
      vendor: "claude",
    }) as const;

  /** A transport answering one scripted outcome and recording what it was asked. */
  const scripted = ({ answer }: { answer: Result<AppHarnessResponse, AppTransportFailure> }) => {
    const asked: string[] = [];
    const transport: AppTransport = async ({ request }) => {
      asked.push(request.kind);
      return answer;
    };
    return { asked, transport };
  };

  const VOUCHED = scripted({ answer: ok({ kind: "session-origin", session: snapshot({ id: APP_ID }) }) });

  /** A cmux lookup that records whether it ran and admits. */
  const cmuxLookup = () => {
    const ran: number[] = [];
    const cmux = async (): Promise<CourierAdmission> => {
      ran.push(1);
      return { kind: "admitted" };
    };
    return { cmux, ran };
  };

  it("admits the app chair's own process once the app vouches for it, asking cmux nothing", async () => {
    const { asked, transport } = scripted({
      answer: ok({ kind: "session-origin", session: snapshot({ id: APP_ID }) }),
    });
    const { cmux, ran } = cmuxLookup();
    const env = { [APP_SESSION_ID_ENV]: APP_ID, CLAUDE_CODE_SESSION_ID: CLAUDE_ID };
    expect(await chairAdmission({ cmux, env, host: APP_CHAIR, transport })).toEqual({ kind: "admitted" });
    expect(asked).toEqual(["session.origin"]);
    expect(ran).toEqual([]);
  });

  it("refuses another app session before the app is asked", async () => {
    const { asked, transport } = scripted({
      answer: ok({ kind: "session-origin", session: snapshot({ id: APP_ID }) }),
    });
    const env = { [APP_SESSION_ID_ENV]: OTHER_APP_ID, CLAUDE_CODE_SESSION_ID: CLAUDE_ID };
    expect(await appChairAdmission({ appSessionId: APP_ID, env, transport })).toEqual({
      kind: "refused",
      why: `talk courier runs only inside ${CHAIR}, and this is app:${OTHER_APP_ID}`,
    });
    expect(asked).toEqual([]);
  });

  it("refuses a claim naming the chair that the app will not vouch for", async () => {
    const { transport } = scripted({ answer: err({ code: "ORIGIN_REFUSED", kind: "refused", message: "no match" }) });
    const env = { [APP_SESSION_ID_ENV]: APP_ID, CLAUDE_CODE_SESSION_ID: CLAUDE_ID };
    expect(await appChairAdmission({ appSessionId: APP_ID, env, transport })).toEqual({
      kind: "refused",
      why: `talk courier runs only inside ${CHAIR}, and the desktop app would not vouch for this process: no match`,
    });
  });

  it("is undecided, never admitted, while the app does not answer", async () => {
    const { transport } = scripted({
      answer: err({ causeCode: "ECONNREFUSED", kind: "unreachable", message: "not serving" }),
    });
    const env = { [APP_SESSION_ID_ENV]: APP_ID, CLAUDE_CODE_SESSION_ID: CLAUDE_ID };
    expect(await appChairAdmission({ appSessionId: APP_ID, env, transport })).toEqual({
      kind: "undecided",
      why: `talk courier could not ask the desktop app to vouch for ${CHAIR}: not serving`,
    });
  });

  it("refuses a cmux process when the pin names an app chair, its workspace id proving nothing", async () => {
    const { cmux, ran } = cmuxLookup();
    const admission = await chairAdmission({
      cmux,
      env: { CMUX_WORKSPACE_ID: "ws-chair" },
      host: APP_CHAIR,
      transport: VOUCHED.transport,
    });
    expect(admission).toEqual({
      kind: "refused",
      why: `talk courier runs only inside ${CHAIR}, and this process is not inside a desktop app session`,
    });
    expect(ran).toEqual([]);
  });

  it("refuses an unvouchable claim — an app id with no vendor session to prove it by", async () => {
    const admission = await appChairAdmission({
      appSessionId: APP_ID,
      env: { [APP_SESSION_ID_ENV]: APP_ID },
      transport: VOUCHED.transport,
    });
    expect(admission.kind).toBe("refused");
  });

  it.each<{ name: string; host: ChairHost }>([
    {
      host: {
        kind: "cmux",
        session: { host: "claude-code", id: CLAUDE_ID },
        workspaceId: "ws-chair",
        workspaceRef: "workspace:1",
      },
      name: "a cmux record",
    },
    { host: { kind: "nobody" }, name: "no record" },
    { host: { kind: "unreadable", why: "torn" }, name: "a record that will not read" },
  ])("leaves $name to the cmux lookup, asking the app nothing", async ({ host }) => {
    const { asked, transport } = scripted({
      answer: ok({ kind: "session-origin", session: snapshot({ id: APP_ID }) }),
    });
    const { cmux, ran } = cmuxLookup();
    expect(await chairAdmission({ cmux, env: {}, host, transport })).toEqual({ kind: "admitted" });
    expect(ran).toEqual([1]);
    expect(asked).toEqual([]);
  });
});
