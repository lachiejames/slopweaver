/*
 * The owner's Later presses over the REAL register orchestration and an in-memory row: an absent directory imports an
 * empty row at revision 1, a press appearing after that is never read, a present directory imports every press (an
 * unreadable stamp still a press), a reconcile records presses on open steps and prunes only a whole register's
 * departed ones, writes nothing when nothing changed, returns a conflict once, and an outage is a typed refusal.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { laterPressDomainSeams, laterPressPortOver, laterReconcileOf } from "../../../hand/laterPressStore.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { stateHomePaths } from "../../../stateHome.js";
import { singletonRegister } from "../../../store/singletonRegister.js";
import { memoryLaterPressPort, unavailableHandSingletonPorts } from "../../handSingletonStoresFixture.js";
import { memorySingletonStore, racingSingletonRegisterSeams } from "../../singletonRegisterFixture.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-laterstore-"));
  homes.push(home);
  return home;
}

function retire({ home, id, body }: { home: string; id: string; body: string }): void {
  const dir = stateHomePaths({ home }).handLaterPressesDir;
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, id), body);
}

const NOW = "2026-12-09T09:00:00.000Z";

describe("the Later press store's port", () => {
  it("imports an absent directory as an empty row at revision 1", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const read = unwrap(await memoryLaterPressPort({ store }).read({ home }));
    expect([[...read], store.rows.get(home)]).toEqual([[], { document: { entries: {} }, revision: 1 }]);
  });

  it("never reads a press that appears after the empty row", async () => {
    const home = freshHome();
    const port = memoryLaterPressPort();
    unwrap(await port.read({ home }));
    retire({ body: `${NOW}\n`, home, id: "sign-in" });
    expect(unwrap(await port.stands({ home, id: "sign-in" }))).toBe(false);
  });

  it("imports every press, an unreadable stamp still a press", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    retire({ body: `${NOW}\n`, home, id: "sign-in" });
    retire({ body: "not an instant", home, id: "approve" });
    const read = unwrap(await memoryLaterPressPort({ store }).read({ home }));
    expect([[...read].toSorted(), store.rows.get(home)!.document]).toEqual([
      ["approve", "sign-in"],
      { entries: { approve: null, "sign-in": NOW } },
    ]);
  });

  it("records presses on open steps only, and prunes only when the register read whole", () => {
    const document = { entries: { gone: "2026-12-08T09:00:00.000Z", kept: "2026-12-08T09:00:00.000Z" } };
    const open = new Set(["kept", "new"]);
    const held = laterReconcileOf({ document, nowIso: NOW, open, pressed: ["new", "settled"], prune: false });
    const pruned = laterReconcileOf({ document, nowIso: NOW, open, pressed: ["new"], prune: true });
    expect([held, pruned]).toEqual([
      {
        answer: { pruned: [], recorded: ["new"] },
        next: { entries: { gone: "2026-12-08T09:00:00.000Z", kept: "2026-12-08T09:00:00.000Z", new: NOW } },
      },
      {
        answer: { pruned: ["gone"], recorded: ["new"] },
        next: { entries: { kept: "2026-12-08T09:00:00.000Z", new: NOW } },
      },
    ]);
  });

  it("writes nothing when a reconcile changes nothing", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const outcome = unwrap(
      await memoryLaterPressPort({ store }).reconcile({
        home,
        nowIso: NOW,
        open: new Set(),
        pressed: ["gone"],
        prune: true,
      }),
    );
    expect([outcome, store.rows.get(home)!.revision, store.opened]).toEqual([{ pruned: [], recorded: [] }, 1, 1]);
  });

  it("forgets one step's press, and an absent one without writing", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryLaterPressPort({ store });
    unwrap(await port.reconcile({ home, nowIso: NOW, open: new Set(["sign-in"]), pressed: ["sign-in"], prune: false }));
    const forgot = [
      unwrap(await port.forget({ home, id: "sign-in" })),
      unwrap(await port.forget({ home, id: "sign-in" })),
    ];
    expect([forgot, store.rows.get(home)!.revision]).toEqual([[true, false], 3]);
  });

  it("returns a conflict after one read and one compare-and-set, never retrying", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { entries: {} }, revision: 1 });
    const interloper = { entries: { other: NOW } };
    const port = laterPressPortOver({
      register: singletonRegister({
        seams: racingSingletonRegisterSeams({ ...laterPressDomainSeams(), interloper, store }),
      }),
    });
    const written = await port.reconcile({ home, nowIso: NOW, open: new Set(["a"]), pressed: ["a"], prune: false });
    expect([unwrapErr(written).code, store.opened, store.rows.get(home)]).toEqual([
      "HAND_STATE_REVISION_CONFLICT",
      2,
      { document: interloper, revision: 2 },
    ]);
  });

  it("refuses a stored press that is neither an instant nor null", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { entries: { a: 3 } }, revision: 1 });
    expect(unwrapErr(await memoryLaterPressPort({ store }).read({ home })).code).toBe("HAND_STATE_INVALID");
  });

  it("refuses during an outage, never reading a step as not pressed", async () => {
    const home = freshHome();
    retire({ body: `${NOW}\n`, home, id: "sign-in" });
    const port = unavailableHandSingletonPorts().laterPresses;
    expect([
      unwrapErr(await port.read({ home })).code,
      unwrapErr(await port.stands({ home, id: "sign-in" })).code,
      unwrapErr(await port.reconcile({ home, nowIso: NOW, open: new Set(), pressed: [], prune: true })).code,
    ]).toEqual(["HAND_STATE_STORE_UNAVAILABLE", "HAND_STATE_STORE_UNAVAILABLE", "HAND_STATE_STORE_UNAVAILABLE"]);
  });
});
