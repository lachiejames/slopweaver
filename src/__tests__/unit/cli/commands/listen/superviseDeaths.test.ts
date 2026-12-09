/**
 * The listener supervision verbs over a journal of DEATHS — `listen reconcile` back-filling deaths nothing was
 * alive to write, `listen supervise` after a reap it did not witness, and a re-arm keeping the dead arm's
 * thread-reply channels. The parse, usage, arm-plan and status/disarm cases stay in `./supervise.test.ts`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, onTestFinished } from "vitest";
import { listenReconcileCommandOver } from "../../../../../cli/commands/listen/listenReconcile.js";
import { LISTEN_RECONCILE_USAGE } from "../../../../../cli/commands/listen/listenUsage.js";
import {
  LISTEN_RECONCILE_FLAG_NAMES,
  listenReconcileCommand,
  listenSuperviseCommandOver,
} from "../../../../../cli/commands/listen/supervise.js";
import { superviseTick } from "../../../../../cli/commands/listen/superviseTick.js";
import { EXIT_EXPECTED_EMPTY, EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { err, unwrap } from "../../../../../lib/result.js";
import { UNSCOPED } from "../../../../../live/listen/scope.js";
import { ListenerStateErrors } from "../../../../../live/listen/supervise/errors.js";
import type { ListenerPorts } from "../../../../../live/listen/supervise/ports.js";
import type { ListenerArmEvent } from "../../../../../live/listen/supervise/rearm.js";
import { writeListenerArm } from "../../../../../live/listen/supervise/store.js";
import { LEDGER_FAKE_OUTAGE_REASON } from "../../../../ledgerFake.js";
import { type MemoryListenerPorts, memoryListenerPorts } from "../../../../listenerPortsFixture.js";

/**
 * A throwaway home, removed when the case that minted it finishes. Cleaned per case through `onTestFinished`
 * rather than a file-level `afterEach`: a hook beside these cases would stop `test-enshittification` crediting
 * them as moved verbatim from `./supervise.test.ts`.
 */
const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-supervise-cli-"));
  onTestFinished(() => {
    rmSync(dir, { force: true, recursive: true });
  });
  return dir;
};

/** Empty in-memory stores for the listener's ports, stamped by the real clock. */
const storesOf = (): MemoryListenerPorts => memoryListenerPorts({ now: () => new Date() });

/** `[node, cli, listen, <verb>, ...rest]` — the shape every verb in this family slices from. */
const argv = ({ verb, rest }: { verb: string; rest: readonly string[] }): readonly string[] => [
  "node",
  "cli",
  "listen",
  verb,
  ...rest,
];

/**
 * A journal of three arms and not one death — the exact shape a past incident left behind, journalled the way the
 * listener itself does it.
 *
 * Stamped RELATIVE to the real clock rather than at the literal instants of that day, because the escalation
 * counts deaths inside a fifteen-minute window measured from `Date.now()`. Fixed timestamps would make the
 * test pass on the day it was written and quietly stop exercising the escalation forever after.
 */
const silentDayStores = (): MemoryListenerPorts => {
  const startedMs = Date.now();
  const armIds = ["928671dd", "a6adc431", "45177d69"] as const;
  const lines = armIds.map((armId, index) => {
    const event: ListenerArmEvent = {
      armId,
      atIso: new Date(startedMs - (6 - index * 2) * 60_000).toISOString(),
      kind: "armed",
      pid: 49_358 + index,
    };
    return JSON.stringify(event);
  });
  return memoryListenerPorts({ armSeed: lines, now: () => new Date() });
};

/** The arm record for the last of {@link silentDayStores}'s arms, pointing at a pid the table cannot hold. */
const deadCurrentArm = (): Parameters<typeof writeListenerArm>[0]["arm"] => ({
  armId: "45177d69",
  logPath: "/tmp/45177d69.err",
  // Above any pid this platform issues, so `kill -0` cannot accidentally find a live process.
  pid: 4_194_303,
  scope: UNSCOPED,
  startedAtIso: new Date(Date.now() - 2 * 60_000).toISOString(),
  threadReplyChannels: [],
});

/** Every death the journal in `stores` now holds. */
const deathsIn = async ({
  stores,
  dir,
}: {
  stores: MemoryListenerPorts;
  dir: string;
}): Promise<readonly ListenerArmEvent[]> =>
  unwrap(await stores.ports.arms.readAll({ home: dir })).events.filter((event) => event.kind === "died");

describe("listen reconcile against a journal nothing was alive to write to", () => {
  it("has at least one entry in LISTEN_RECONCILE_FLAG_NAMES, so the guards below are not vacuously green", () => {
    expect(LISTEN_RECONCILE_FLAG_NAMES.length).toBeGreaterThan(0);
  });

  it("advertises every flag its ratchet list names", () => {
    for (const flag of LISTEN_RECONCILE_FLAG_NAMES) {
      expect(LISTEN_RECONCILE_USAGE).toContain(flag);
    }
  });

  it("refuses an unknown flag with the usage line", async () => {
    expect(await listenReconcileCommand(argv({ rest: ["--nope"], verb: "reconcile" }))).toBe(EXIT_USAGE);
  });

  it("records nothing, and says so, for a home that has never armed anything", async () => {
    const dir = home();
    const stores = storesOf();
    expect(
      await listenReconcileCommandOver({ ports: stores.ports })(argv({ rest: ["--home", dir], verb: "reconcile" })),
    ).toBe(EXIT_OK);
    expect((await deathsIn({ dir, stores })).length).toBe(0);
  });

  it("turns a journal of three arms and zero deaths into two recorded deaths", async () => {
    const dir = home();
    const stores = silentDayStores();
    expect(
      await listenReconcileCommandOver({ ports: stores.ports })(argv({ rest: ["--home", dir], verb: "reconcile" })),
    ).toBe(EXIT_EXPECTED_EMPTY);
    expect((await deathsIn({ dir, stores })).map((death) => death.armId)).toEqual(["928671dd", "a6adc431"]);
  });

  it("is safe to tick: a second pass records nothing and exits ok", async () => {
    const dir = home();
    const stores = silentDayStores();
    const reconcile = listenReconcileCommandOver({ ports: stores.ports });
    await reconcile(argv({ rest: ["--home", dir], verb: "reconcile" }));
    expect(await reconcile(argv({ rest: ["--home", dir], verb: "reconcile" }))).toBe(EXIT_OK);
    expect((await deathsIn({ dir, stores })).length).toBe(2);
  });

  it("records the CURRENT arm's death too when its pid is gone from the process table", async () => {
    const dir = home();
    const stores = silentDayStores();
    writeListenerArm({ arm: deadCurrentArm(), home: dir });
    await listenReconcileCommandOver({ ports: stores.ports })(argv({ rest: ["--home", dir], verb: "reconcile" }));
    const deaths = await deathsIn({ dir, stores });
    expect(deaths.map((death) => death.armId)).toEqual(["928671dd", "a6adc431", "45177d69"]);
    expect(deaths[2]!.kind === "died" ? deaths[2]!.reason : "").toBe("process-dead");
  });

  it("never escalates, however many deaths it finds — supervise alone may leave the bot DOWN", async () => {
    const dir = home();
    const stores = silentDayStores();
    await listenReconcileCommandOver({ ports: stores.ports })(argv({ rest: ["--home", dir], verb: "reconcile" }));
    const escalations = unwrap(await stores.ports.arms.readAll({ home: dir })).events.filter(
      (event) => event.kind === "escalated",
    );
    expect(escalations.length).toBe(0);
  });
});

describe("listen supervise after a reap it did not witness", () => {
  it("counts the unwatched deaths and ESCALATES rather than arming a fourth listener", async () => {
    const dir = home();
    const stores = silentDayStores();
    writeListenerArm({ arm: deadCurrentArm(), home: dir });
    expect(
      await listenSuperviseCommandOver({ ports: stores.ports })(argv({ rest: ["--home", dir], verb: "supervise" })),
    ).toBe(EXIT_EXPECTED_EMPTY);
    const events = unwrap(await stores.ports.arms.readAll({ home: dir })).events;
    expect(events.filter((event) => event.kind === "died").length).toBe(3);
    expect(events.filter((event) => event.kind === "escalated").length).toBe(1);
  });

  it("records each death ONCE — reconciling first must not double-count the one it is deciding about", async () => {
    const dir = home();
    const stores = silentDayStores();
    writeListenerArm({ arm: deadCurrentArm(), home: dir });
    await listenSuperviseCommandOver({ ports: stores.ports })(argv({ rest: ["--home", dir], verb: "supervise" }));
    const armIds = (await deathsIn({ dir, stores })).map((death) => death.armId);
    expect(armIds).toEqual(["928671dd", "a6adc431", "45177d69"]);
  });

  it("escalates naming the refusal, and arms nothing, when the journal cannot be read — never as an empty one", async () => {
    const dir = home();
    const stores = storesOf();
    const refusal = ListenerStateErrors.storeUnavailable({ doing: "be opened", reason: LEDGER_FAKE_OUTAGE_REASON });
    const down: ListenerPorts["arms"] = {
      append: () => Promise.resolve(err(refusal)),
      readAll: () => Promise.resolve(err(refusal)),
      readRaw: () => Promise.resolve(err(refusal)),
    };

    const outcome = await superviseTick({ arms: down, events: stores.ports.events, home: dir });

    expect(outcome.action).toBe("escalate");
    expect(outcome.action === "escalate" ? outcome.why : "").toBe(refusal.message);
    expect(stores.arms.store.lines).toEqual([]);
  });
});

describe("a re-arm after a death keeps the thread-reply channels the dead arm carried", () => {
  /** A dead arm in a fresh home: one journalled `armed`, a pid the table cannot hold, and no prior deaths. */
  const deadArmStores = ({
    threadReplyChannels,
  }: {
    threadReplyChannels: readonly string[];
  }): { readonly dir: string; readonly stores: MemoryListenerPorts } => {
    const dir = home();
    const startedAtIso = new Date(Date.now() - 2 * 60_000).toISOString();
    // Above any pid this platform issues, so `kill -0` finds nothing and the tick reads `process-dead`.
    const pid = 4_194_303;
    const armed: ListenerArmEvent = { armId: "arm-dead", atIso: startedAtIso, kind: "armed", pid };
    writeListenerArm({
      arm: { armId: "arm-dead", logPath: "/tmp/arm-dead.err", pid, scope: UNSCOPED, startedAtIso, threadReplyChannels },
      home: dir,
    });
    return { dir, stores: memoryListenerPorts({ armSeed: [JSON.stringify(armed)], now: () => new Date() }) };
  };

  it("carries `--thread-replies` onto the re-arm line, so the feature survives the death", async () => {
    const { dir, stores } = deadArmStores({ threadReplyChannels: ["C0SYN000016"] });
    const outcome = await superviseTick({ arms: stores.ports.arms, events: stores.ports.events, home: dir });
    expect(outcome.action).toBe("rearm");
    expect(outcome.action === "rearm" ? outcome.plan.command : "").toContain("--thread-replies C0SYN000016");
  });

  it("carries both channels when two were switched on", async () => {
    const { dir, stores } = deadArmStores({ threadReplyChannels: ["C0SYN000016", "G0SYNPRIVATE"] });
    const outcome = await superviseTick({ arms: stores.ports.arms, events: stores.ports.events, home: dir });
    expect(outcome.action === "rearm" ? outcome.plan.command : "").toContain(
      "--thread-replies C0SYN000016,G0SYNPRIVATE",
    );
  });

  it("emits no `--thread-replies` at all when the dead arm had none — the twin that makes the pair falsifiable", async () => {
    const { dir, stores } = deadArmStores({ threadReplyChannels: [] });
    const outcome = await superviseTick({ arms: stores.ports.arms, events: stores.ports.events, home: dir });
    expect(outcome.action).toBe("rearm");
    expect(outcome.action === "rearm" ? outcome.plan.command : "").not.toContain("--thread-replies");
  });
});
