/*
 * A source's deferred evidence runs only after every card action has returned: collection holds it unrun, and a pass
 * that throws, in a read or in an action, runs none of it.
 */
import { describe, expect, it } from "vitest";

import { actThenEvidence, type MonitorRead, observeInOrder } from "../../../monitor/deferredEvidence.js";
import type { MonitorObservation } from "../../../monitor/types.js";

/** A deferring read for `id` that records its read and its deferred effect into `log`. */
function deferring({ id, log }: { id: "fseventsd-bloated"; log: string[] }): MonitorRead {
  return {
    id,
    read: () => {
      log.push(`read ${id}`);
      return {
        afterActions: () => {
          log.push(`evidence ${id}`);
        },
        reading: { monitorId: id, state: "clear" },
      };
    },
  };
}

/** A plain read for `id` that answers a bare clear reading, recording its read into `log`. */
function plain({ id, log }: { id: "secret-absent" | "org-health"; log: string[] }): MonitorRead {
  return {
    id,
    read: async () => {
      log.push(`read ${id}`);
      return { monitorId: id, state: "clear" };
    },
  };
}

describe("observeInOrder", () => {
  it("reads in order, wraps a bare reading, and runs no deferred effect", async () => {
    const log: string[] = [];
    const reads = [plain({ id: "secret-absent", log }), deferring({ id: "fseventsd-bloated", log })];

    const observations = await observeInOrder({ only: undefined, reads });

    expect(observations.map(({ reading }) => reading.monitorId)).toStrictEqual(["secret-absent", "fseventsd-bloated"]);
    expect(observations[0]).toStrictEqual({ reading: { monitorId: "secret-absent", state: "clear" } });
    expect(log).toStrictEqual(["read secret-absent", "read fseventsd-bloated"]);
  });

  it("reads only the monitor --only names", async () => {
    const log: string[] = [];
    const reads = [plain({ id: "secret-absent", log }), deferring({ id: "fseventsd-bloated", log })];

    const observations = await observeInOrder({ only: "fseventsd-bloated", reads });

    expect(observations.map(({ reading }) => reading.monitorId)).toStrictEqual(["fseventsd-bloated"]);
    expect(log).toStrictEqual(["read fseventsd-bloated"]);
  });

  it("runs nothing it collected when a later read throws, and lets the throw go on", async () => {
    const log: string[] = [];
    const throwing: MonitorRead = {
      id: "org-health",
      read: () => {
        throw new Error("org-health read failed");
      },
    };
    const reads = [deferring({ id: "fseventsd-bloated", log }), throwing];

    await expect(observeInOrder({ only: undefined, reads })).rejects.toThrow("org-health read failed");
    expect(log).toStrictEqual(["read fseventsd-bloated"]);
  });
});

describe("actThenEvidence", () => {
  /** One deferring observation recording into `log`. */
  function observation({ log }: { log: string[] }): MonitorObservation {
    return {
      afterActions: () => {
        log.push("evidence");
      },
      reading: { monitorId: "fseventsd-bloated", state: "clear" },
    };
  }

  it("runs every deferred effect only after the actions have returned, and answers what they did", async () => {
    const log: string[] = [];
    const bare: MonitorObservation = { reading: { monitorId: "secret-absent", state: "clear" } };

    const done = await actThenEvidence({
      act: async () => {
        log.push("post");
        await Promise.resolve();
        log.push("settle");
        return "acted";
      },
      observations: [observation({ log }), bare, observation({ log })],
    });

    expect(done).toBe("acted");
    expect(log).toStrictEqual(["post", "settle", "evidence", "evidence"]);
  });

  it("runs no deferred effect when the actions throw, so no evidence starts beside an unwritten card", async () => {
    const log: string[] = [];

    const acting = actThenEvidence({
      act: async () => {
        log.push("post");
        throw new Error("hand register write failed");
      },
      observations: [observation({ log })],
    });

    await expect(acting).rejects.toThrow("hand register write failed");
    expect(log).toStrictEqual(["post"]);
  });
});
