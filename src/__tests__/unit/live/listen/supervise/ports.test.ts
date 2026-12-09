/**
 * The listener's three ports over the in-memory stores: the arm journal, the last connection reading and the captured
 * tags. Each is proven the same four ways — the retired file imported once, an outage refused with the file left
 * unread, a write never retried, and what the port reports about a line it cannot decode.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { ok, unwrap, unwrapErr } from "../../../../../lib/result.js";
import { type ListenerStateError, ListenerStateErrors } from "../../../../../live/listen/supervise/errors.js";
import {
  listenerConnectionDomainSeams,
  listenerConnectionPortOver,
} from "../../../../../live/listen/supervise/ports.js";
import type { ListenerArmEvent } from "../../../../../live/listen/supervise/rearm.js";
import { stateHomePaths } from "../../../../../stateHome.js";
import { singletonRegister } from "../../../../../store/singletonRegister.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../../ledgerFake.js";
import { memoryListenerPorts, unavailableListenerConnectionPort } from "../../../../listenerPortsFixture.js";
import {
  FIXTURE_OUTAGE_REASON,
  memoryRevisionRows,
  memorySingletonRegisterSeams,
  memorySingletonStore,
} from "../../../../singletonRegisterFixture.js";

const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A throwaway home, removed after the test. */
const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-listener-ports-"));
  fixtureDirs.push(dir);
  return dir;
};

const now = (): Date => new Date("2026-12-09T01:00:00.000Z");

const ARMED: ListenerArmEvent = { armId: "a1", atIso: "2026-08-23T03:00:02.000Z", kind: "armed", pid: 11 };
const DIED: ListenerArmEvent = {
  armId: "a1",
  atIso: "2026-08-23T04:00:00.000Z",
  kind: "died",
  pid: 11,
  reason: "process-dead",
};
const LATE: ListenerArmEvent = { armId: "a2", atIso: "2026-08-23T05:00:00.000Z", kind: "armed", pid: 12 };

/** Write a retired file under the home, creating its directory. */
function seedRetired({ path, text }: { path: string; text: string }): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text, "utf8");
}

describe("the arm journal port", () => {
  it("is empty before anything has been journalled", async () => {
    const { ports } = memoryListenerPorts({ now });
    expect(unwrap(await ports.arms.readAll({ home: home() }))).toEqual({ events: [], unreadable: 0 });
  });

  it("appends events and reads them back in order", async () => {
    const dir = home();
    const { ports } = memoryListenerPorts({ now });
    unwrap(await ports.arms.append({ event: ARMED, home: dir }));
    unwrap(await ports.arms.append({ event: DIED, home: dir }));
    expect(unwrap(await ports.arms.readAll({ home: dir }))).toEqual({ events: [ARMED, DIED], unreadable: 0 });
  });

  it("imports the retired arms.jsonl ONCE, line for line, and never reads it again", async () => {
    const dir = home();
    const path = stateHomePaths({ home: dir }).live.listener.armsJsonl;
    seedRetired({ path, text: `${JSON.stringify(ARMED)}\n${JSON.stringify(DIED)}\n` });
    const { ports, arms } = memoryListenerPorts({ now });

    const first = unwrap(await ports.arms.readAll({ home: dir }));
    writeFileSync(path, `${JSON.stringify(ARMED)}\n${JSON.stringify(DIED)}\n${JSON.stringify(LATE)}\n`, "utf8");
    const second = unwrap(await ports.arms.readAll({ home: dir }));

    expect(first.events).toEqual([ARMED, DIED]);
    expect(second.events).toEqual([ARMED, DIED]);
    expect(arms.store.lines.map((line) => line.importLineNumber)).toEqual([1, 2]);
  });

  it("counts a torn line as unreadable instead of dropping it without a word", async () => {
    const dir = home();
    seedRetired({
      path: stateHomePaths({ home: dir }).live.listener.armsJsonl,
      text: `${JSON.stringify(ARMED)}\n{"armId":\n`,
    });
    const { ports } = memoryListenerPorts({ now });

    expect(unwrap(await ports.arms.readAll({ home: dir }))).toEqual({ events: [ARMED], unreadable: 1 });
  });

  it("answers an outage with the typed refusal and leaves the retired file unread", async () => {
    const dir = home();
    seedRetired({ path: stateHomePaths({ home: dir }).live.listener.armsJsonl, text: `${JSON.stringify(ARMED)}\n` });
    const { ports, arms } = memoryListenerPorts({ now });
    arms.failNext({ code: "storeUnavailable" });

    const refused = unwrapErr(await ports.arms.readAll({ home: dir }));

    expect(refused).toEqual(
      ListenerStateErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON }),
    );
    expect(arms.store.marker).toBe(undefined);
    expect(arms.store.lines).toEqual([]);
  });

  it("refuses the whole import when the retired file will not read", async () => {
    const dir = home();
    const path = stateHomePaths({ home: dir }).live.listener.armsJsonl;
    mkdirSync(path, { recursive: true });
    const { ports } = memoryListenerPorts({ now });

    const refused = unwrapErr(await ports.arms.readAll({ home: dir }));

    expect(refused.code).toBe("LISTENER_STATE_IMPORT_UNREADABLE");
  });

  it("serves the newest raw lines oldest first, torn ones included", async () => {
    const dir = home();
    const { ports } = memoryListenerPorts({ armSeed: ["one", "two", "{torn"], now });

    const raw = unwrap(await ports.arms.readRaw({ home: dir, limit: 2 }));

    expect(raw.map((stored) => stored.line.toString("utf8"))).toEqual(["two", "{torn"]);
  });
});

describe("the connection reading port", () => {
  const OBSERVED = { armId: "613dcc8e", connections: 10, observedAtIso: "2026-09-09T17:55:53.000Z", pid: 15770 };

  it("is absent before any listener has ever connected", async () => {
    const { ports } = memoryListenerPorts({ now });
    expect(unwrap(await ports.connections.read({ home: home() }))).toBe(undefined);
  });

  it("keeps only the LAST reading — an older count says nothing about now", async () => {
    const dir = home();
    const { ports } = memoryListenerPorts({ now });
    unwrap(await ports.connections.replace({ home: dir, observation: OBSERVED }));
    unwrap(
      await ports.connections.replace({
        home: dir,
        observation: { connections: 1, observedAtIso: "2026-09-09T18:08:06.000Z", pid: 37660 },
      }),
    );

    expect(unwrap(await ports.connections.read({ home: dir }))).toEqual({
      connections: 1,
      observedAtIso: "2026-09-09T18:08:06.000Z",
      pid: 37660,
    });
  });

  it("imports the retired connections.json once and ignores a later edit of it", async () => {
    const dir = home();
    const path = stateHomePaths({ home: dir }).live.listener.connectionsJson;
    seedRetired({ path, text: JSON.stringify(OBSERVED) });
    const { ports } = memoryListenerPorts({ now });

    const first = unwrap(await ports.connections.read({ home: dir }));
    writeFileSync(path, JSON.stringify({ ...OBSERVED, connections: 2 }), "utf8");
    const second = unwrap(await ports.connections.read({ home: dir }));

    expect(first).toEqual(OBSERVED);
    expect(second).toEqual(OBSERVED);
  });

  it("refuses a corrupt retired file as an unreadable import, never as never-observed", async () => {
    const dir = home();
    seedRetired({ path: stateHomePaths({ home: dir }).live.listener.connectionsJson, text: `{"connections":` });
    const { ports } = memoryListenerPorts({ now });

    expect(unwrapErr(await ports.connections.read({ home: dir })).code).toBe("LISTENER_STATE_IMPORT_UNREADABLE");
  });

  it("answers an outage with the typed refusal and never reads the retired file", async () => {
    const dir = home();
    seedRetired({ path: stateHomePaths({ home: dir }).live.listener.connectionsJson, text: JSON.stringify(OBSERVED) });

    const refused = unwrapErr(await unavailableListenerConnectionPort().read({ home: dir }));

    expect(refused).toEqual(
      ListenerStateErrors.storeUnavailable({ doing: "be opened", reason: FIXTURE_OUTAGE_REASON }),
    );
  });

  it("returns a lost race once, as the revision conflict, and does not write again", async () => {
    const store = memorySingletonStore();
    let updates = 0;
    const racing = listenerConnectionPortOver({
      register: singletonRegister({
        seams: {
          ...memorySingletonRegisterSeams({ ...listenerConnectionDomainSeams(), store }),
          connect: ({ home: connected }) => {
            const rows = memoryRevisionRows<ListenerStateError>({ home: connected, store });
            return Promise.resolve(
              ok({
                ...rows,
                update: () => {
                  updates += 1;
                  return Promise.resolve(ok(undefined));
                },
              }),
            );
          },
        },
      }),
    });
    const dir = home();
    const { ports } = memoryListenerPorts({ now });
    unwrap(await ports.connections.replace({ home: dir, observation: OBSERVED }));
    store.rows.set(dir, { document: OBSERVED, revision: 1 });

    const refused = unwrapErr(await racing.replace({ home: dir, observation: { ...OBSERVED, connections: 3 } }));

    expect(refused).toEqual(ListenerStateErrors.revisionConflict({ expectedRevision: 1 }));
    expect(updates).toBe(1);
  });
});

describe("the capture port", () => {
  it("records each captured tag as one line, in order", async () => {
    const dir = home();
    const { ports, captures } = memoryListenerPorts({ now });
    unwrap(await ports.captures.append({ home: dir, line: '{"kind":"slack-address","n":1}' }));
    unwrap(await ports.captures.append({ home: dir, line: '{"kind":"slack-address","n":2}' }));

    expect(captures.store.lines.map((stored) => stored.line.toString("utf8"))).toEqual([
      '{"kind":"slack-address","n":1}',
      '{"kind":"slack-address","n":2}',
    ]);
  });

  it("imports the retired queue.jsonl once, so the history stays beside new captures", async () => {
    const dir = home();
    seedRetired({ path: stateHomePaths({ home: dir }).live.listener.queueJsonl, text: '{"old":1}\n' });
    const { ports, captures } = memoryListenerPorts({ now });

    unwrap(await ports.captures.append({ home: dir, line: '{"new":2}' }));

    expect(captures.store.lines.map((stored) => stored.line.toString("utf8"))).toEqual(['{"old":1}', '{"new":2}']);
  });

  it("answers an outage with the capture-specific refusal and does not touch the retired queue", async () => {
    const dir = home();
    seedRetired({ path: stateHomePaths({ home: dir }).live.listener.queueJsonl, text: '{"old":1}\n' });
    const { ports, captures } = memoryListenerPorts({ now });
    captures.failNext({ code: "storeUnavailable" });

    const refused = unwrapErr(await ports.captures.append({ home: dir, line: '{"new":2}' }));

    expect(refused).toEqual(
      ListenerStateErrors.captureStoreUnavailable({
        reason: `the store could not be opened: ${LEDGER_FAKE_OUTAGE_REASON}`,
      }),
    );
    expect(captures.store.lines).toEqual([]);
  });

  it("refuses a line that is not one physical line", async () => {
    const { ports } = memoryListenerPorts({ now });

    const refused = unwrapErr(await ports.captures.append({ home: home(), line: "a\nb" }));

    expect(refused).toEqual(
      ListenerStateErrors.invalid({
        field: "captured tag line",
        found: "a ledger line carries no newline: it is one physical line",
      }),
    );
  });
});
