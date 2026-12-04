/**
 * The relay's once-per-turn delivery: the shapes that type nothing into the chair, and the claim-type-record sequence
 * over a seam, so no cmux socket is reached.
 * Every write goes to a `mkdtempSync` home this file mints.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { deliverOnce, typeTurnOnce } from "../../../../../cli/commands/talk/relayDeliverOnce.js";
import { unwrap } from "../../../../../lib/result.js";
import type { SupervisorPinDisposition } from "../../../../../sessions/supervisorPinStore.js";
import { QUIET_BEFORE_DELIVERY_MS } from "../../../../../talk/chairWake.js";
import { wakeChair } from "../../../../../talk/chairWakeShell.js";
import type { Delivery } from "../../../../../talk/deliveryOutcome.js";
import { courierTurns } from "../../../../../talk/relayCourierStore.js";
import { claimDelivery, deliveryClaimed } from "../../../../../talk/relayDeliveryClaim.js";
import { formRelayDraft } from "../../../../../talk/relayDraft.js";
import { claimTurn, markDelivered, markRegistered, readTurn, type TurnRecord } from "../../../../../talk/relayStore.js";

const TURN = "a0000017-0000-4000-8000-000000000019";
const STAGED = "2026-10-12T00:30:00.000Z";

/** A strict pin record naming a Claude session in a cmux workspace. */
const CMUX_PIN: SupervisorPinDisposition = {
  kind: "pin",
  record: {
    pinnedAtIso: STAGED,
    session: { host: "claude-code", id: "a0000017-0000-4000-8000-0000000000c1" },
    workspaceId: "ws-chair",
    workspaceRef: "workspace:663",
  },
};

let home = "";

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "relay-deliver-"));
});

afterEach(() => {
  rmSync(home, { force: true, recursive: true });
});

const claimed = (): TurnRecord => {
  const draft = unwrap(
    formRelayDraft({
      about: "",
      heard: "",
      picture: { kind: "none", reason: "screen-not-shared" },
      readsAfter: [],
      say: "move it to dev-alerts",
      turnId: TURN,
      typed: false,
      wordsAlone: false,
    }),
  );
  return unwrap(claimTurn({ draft, home, nowIso: STAGED })).record;
};

/**
 * A cmux typist that never reaches cmux: it records each call and answers that the line was typed, so a relay that
 * should have been held but was typed shows up as a recorded call rather than a silent pass.
 */
const recordingTypist = () => {
  const calls: number[] = [];
  const typist = (): Promise<Delivery> => {
    calls.push(calls.length);
    return Promise.resolve({
      atIso: STAGED,
      detail: "typed into the supervisor's chat (workspace:663)",
      kind: "typed",
      via: "direct",
    });
  };
  return { calls, typist };
};

describe("deliverOnce", () => {
  it("types nothing and claims no delivery when the relay is not for the chair", async () => {
    const record = claimed();
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: undefined, deliverToSupervisor: false },
      home,
      lead: "CHANNEL: x",
      record,
      typist,
    });
    expect(after).toBe(record);
    expect(calls).toEqual([]);
    expect(unwrap(readTurn({ home, turnId: TURN })).delivery).toBe(null);
  });

  it("types a relay for a cmux chair at once, through the typist it is given, exactly once", async () => {
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: undefined, deliverToSupervisor: true },
      home,
      lead: "CHANNEL: x",
      readPin: () => CMUX_PIN,
      record: claimed(),
      typist,
    });
    expect(calls).toEqual([0]);
    expect(after.delivery!.kind).toBe("typed");
    expect(unwrap(deliveryClaimed({ home, turnId: TURN }))).toBe(true);
  });

  it("records nobody for a relay with no supervisor record, never opening cmux to look for a flagged chair", async () => {
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: undefined, deliverToSupervisor: true },
      home,
      lead: undefined,
      readPin: () => ({ kind: "absent" }),
      record: claimed(),
      typist,
    });
    expect(calls).toEqual([]);
    expect(after.delivery!.kind).toBe("skipped");
    expect(unwrap(readTurn({ home, turnId: TURN })).delivery).toEqual({
      atIso: after.delivery!.atIso,
      detail:
        "not typed: no supervisor is recorded — the supervisor pin record is absent, so no workspace is the supervisor whatever cmux flags pinned",
      kind: "skipped",
      refusal: "no-pinned-supervisor",
      via: "direct",
    });
  });

  it("records an unreadable supervisor record as unresolved, never as nobody, opening no cmux", async () => {
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: undefined, deliverToSupervisor: true },
      home,
      lead: undefined,
      readPin: () => ({ kind: "unreadable", named: [], why: "torn" }),
      record: claimed(),
      typist,
    });
    expect(calls).toEqual([]);
    expect(unwrap(readTurn({ home, turnId: TURN })).delivery).toEqual({
      atIso: after.delivery!.atIso,
      detail: "not typed: the supervisor pin record will not read (torn), so who the supervisor is is unresolved",
      kind: "skipped",
      refusal: "supervisor-record-unreadable",
      via: "direct",
    });
  });

  it("types nothing again once a delivery is on the record, an interrupted attempt included", async () => {
    const attempting = {
      atIso: STAGED,
      detail: "typing into the supervisor's chat",
      kind: "attempting",
      via: "direct",
    } as const;
    const record = unwrap(markDelivered({ delivery: attempting, home, record: claimed() }));
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: undefined, deliverToSupervisor: true },
      home,
      lead: undefined,
      record,
      typist,
    });
    expect(after).toBe(record);
    expect(calls).toEqual([]);
    expect(unwrap(readTurn({ home, turnId: TURN })).delivery).toEqual(attempting);
  });

  const CONSOLE = { checkoutRoot: "/checkout", defaultPort: 3000, port: 3000 };

  it("holds a spoken console relay for the chair's quiet batch instead of typing it", async () => {
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: CONSOLE, deliverToSupervisor: true },
      home,
      lead: "CHANNEL: x",
      record: claimed(),
      typist,
    });

    expect(calls).toEqual([]);
    expect(after.delivery!.kind).toBe("held");
    expect(unwrap(readTurn({ home, turnId: TURN })).delivery!.kind).toBe("held");
    expect(unwrap(courierTurns({ home, stage: "pending" }))).toEqual([TURN]);
    expect(unwrap(deliveryClaimed({ home, turnId: TURN }))).toBe(false);
  });

  it("on a retry of a held relay only makes sure its request is queued", async () => {
    const held = {
      atIso: STAGED,
      detail: "held for the chair's next quiet batch",
      kind: "held",
      via: "courier",
    } as const;
    const record = unwrap(markDelivered({ delivery: held, home, record: claimed() }));
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: CONSOLE, deliverToSupervisor: true },
      home,
      lead: undefined,
      record,
      typist,
    });

    expect(calls).toEqual([]);
    expect(after.delivery).toEqual(held);
    expect(unwrap(courierTurns({ home, stage: "pending" }))).toEqual([TURN]);
  });

  it("never holds a console relay that already carries another delivery", async () => {
    const attempting = { atIso: STAGED, detail: "typing", kind: "attempting", via: "direct" } as const;
    const record = unwrap(markDelivered({ delivery: attempting, home, record: claimed() }));
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: CONSOLE, deliverToSupervisor: true },
      home,
      lead: undefined,
      record,
      typist,
    });

    expect(after).toBe(record);
    expect(calls).toEqual([]);
    expect(unwrap(courierTurns({ home, stage: "pending" }))).toEqual([]);
  });
});

describe("deliverOnce to a chair the desktop app hosts", () => {
  const APP_ID = "a0000107-0000-4000-8000-0000000000a1";
  const APP_PIN: SupervisorPinDisposition = {
    kind: "pin",
    record: { appSessionId: APP_ID, pinnedAtIso: STAGED, session: { host: "claude-code", id: "c-1" } },
  };
  const LOCK = { pid: 101, startOf: () => ({ running: true, start: "t101" }) };

  /** A `--typed` relay the voice registered — one a cmux chair would have typed at once. */
  const typedRegistered = (): TurnRecord => {
    const draft = unwrap(
      formRelayDraft({
        about: "",
        heard: "merge ABC-1 tonight",
        picture: { kind: "none", reason: "not-attached" },
        readsAfter: [],
        say: "",
        turnId: TURN,
        typed: true,
        wordsAlone: false,
      }),
    );
    const staged = unwrap(claimTurn({ draft, home, nowIso: STAGED })).record;
    return unwrap(markRegistered({ home, nowIso: STAGED, record: staged }));
  };

  /** A courier typist that records every line and answers that it reached the chair. */
  const courierTypist = () => {
    const typed: string[] = [];
    const deliver = async ({ line }: { line: string }): Promise<Delivery> => {
      typed.push(line);
      return {
        atIso: STAGED,
        detail: `typed into the supervisor's chat (app:${APP_ID})`,
        kind: "typed",
        via: "courier",
      };
    };
    return { deliver, typed };
  };

  it("holds a --typed relay for the chair's own courier, claiming no delivery and queuing one request", async () => {
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: undefined, deliverToSupervisor: true },
      home,
      lead: "CHANNEL: x",
      readPin: () => APP_PIN,
      record: typedRegistered(),
      typist,
    });

    expect(calls).toEqual([]);
    expect(after.delivery!.kind).toBe("held");
    expect(after.delivery!.via).toBe("courier");
    expect(unwrap(courierTurns({ home, stage: "pending" }))).toEqual([TURN]);
    expect(unwrap(deliveryClaimed({ home, turnId: TURN }))).toBe(false);
  });

  it("holds an untyped relay from no console for the chair's own courier, typing nothing", async () => {
    const { calls, typist } = recordingTypist();
    const after = await deliverOnce({
      args: { consoleOrigin: undefined, deliverToSupervisor: true },
      home,
      lead: "CHANNEL: x",
      readPin: () => APP_PIN,
      record: claimed(),
      typist,
    });

    expect(calls).toEqual([]);
    expect(after.delivery!.kind).toBe("held");
    expect(after.delivery!.via).toBe("courier");
    expect(unwrap(courierTurns({ home, stage: "pending" }))).toEqual([TURN]);
    expect(unwrap(deliveryClaimed({ home, turnId: TURN }))).toBe(false);
  });

  it("on a retry leaves the held relay and its one request exactly as they stood", async () => {
    const args = { consoleOrigin: undefined, deliverToSupervisor: true };
    const { calls, typist } = recordingTypist();
    const first = await deliverOnce({
      args,
      home,
      lead: undefined,
      readPin: () => APP_PIN,
      record: typedRegistered(),
      typist,
    });
    const again = await deliverOnce({ args, home, lead: undefined, readPin: () => APP_PIN, record: first, typist });

    expect(calls).toEqual([]);
    expect(again.delivery).toEqual(first.delivery);
    expect(unwrap(courierTurns({ home, stage: "pending" }))).toEqual([TURN]);
    expect(unwrap(deliveryClaimed({ home, turnId: TURN }))).toBe(false);
  });

  it("is carried once by the courier's next quiet batch, and never again", async () => {
    mkdirSync(join(home, "talk", "calls"), { recursive: true });
    const relayTypist = recordingTypist();
    const held = await deliverOnce({
      args: { consoleOrigin: undefined, deliverToSupervisor: true },
      home,
      lead: undefined,
      readPin: () => APP_PIN,
      record: typedRegistered(),
      typist: relayTypist.typist,
    });
    expect(relayTypist.calls).toEqual([]);
    const due = new Date(Date.parse(held.delivery!.atIso) + QUIET_BEFORE_DELIVERY_MS).toISOString();
    const { deliver, typed } = courierTypist();

    const first = unwrap(await wakeChair({ deliver, dryRun: false, home, lock: LOCK, nowIso: () => due }));
    const second = unwrap(await wakeChair({ deliver, dryRun: false, home, lock: LOCK, nowIso: () => due }));

    expect(first.outcome.kind).toBe("woke");
    expect(second.outcome.kind).toBe("nothing-unread");
    expect(typed.length).toBe(1);
    expect(typed[0]).toContain(held.slug);
    expect(unwrap(readTurn({ home, turnId: TURN })).delivery!.kind).toBe("typed");
    expect(unwrap(courierTurns({ home, stage: "pending" }))).toEqual([]);
    expect(unwrap(deliveryClaimed({ home, turnId: TURN }))).toBe(false);
  });
});

describe("typeTurnOnce", () => {
  const QUEUED: Delivery = {
    atIso: STAGED,
    detail: "typed into the supervisor's chat (workspace:663), queued behind its running turn",
    kind: "queued",
    via: "courier",
  };

  /** A seam that never reaches cmux: it records each call and answers with one delivery. */
  const answering = ({ delivery }: { delivery: Delivery }) => {
    const calls: number[] = [];
    const deliver = (): Promise<Delivery> => {
      calls.push(calls.length);
      return Promise.resolve(delivery);
    };
    return { calls, deliver };
  };

  it("claims the turn, types once and records the outcome under the process that typed it", async () => {
    const seam = answering({ delivery: QUEUED });
    const after = await typeTurnOnce({
      deliver: seam.deliver,
      disposition: CMUX_PIN,
      home,
      record: claimed(),
      via: "courier",
    });
    expect(seam.calls).toEqual([0]);
    expect(after.delivery).toEqual(QUEUED);
    expect(unwrap(readTurn({ home, turnId: TURN })).delivery).toEqual(QUEUED);
  });

  it("types nothing when another run already holds the turn's delivery claim", async () => {
    const record = claimed();
    unwrap(claimDelivery({ home, turnId: TURN }));
    const seam = answering({ delivery: QUEUED });
    const after = await typeTurnOnce({ deliver: seam.deliver, disposition: CMUX_PIN, home, record, via: "courier" });
    expect(seam.calls).toEqual([]);
    expect(after).toBe(record);
  });
});
