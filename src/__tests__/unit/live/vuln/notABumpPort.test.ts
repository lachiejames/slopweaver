/*
 * The not-a-bump rulings' store port over the REAL register orchestration and an in-memory row: no row and no
 * retired file is no rulings, the retired `live/vuln/not-a-bump.json` is imported once and then read by nothing, a
 * record is one lock, one read, a pure upsert and one compare-and-set never retried, and a store outage never falls
 * back to the file.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { acquireOperationLock } from "../../../../admit/operationLock.js";
import { ok, unwrap, unwrapErr } from "../../../../lib/result.js";
import { readNotABumpHomeImport } from "../../../../live/vuln/notABumpHomeImport.js";
import { notABumpDomainSeams, notABumpPortOver } from "../../../../live/vuln/notABumpPort.js";
import {
  type NotABumpError,
  NotABumpErrors,
  type NotABumpRuling,
  VULN_NOT_A_BUMP_STORE_SOURCE,
} from "../../../../live/vuln/notABumpStore.js";
import { stateHomePaths } from "../../../../stateHome.js";
import { singletonRegister } from "../../../../store/singletonRegister.js";
import { FIXTURE_OUTAGE_REASON, memoryRevisionRows, memorySingletonStore } from "../../../singletonRegisterFixture.js";
import { memoryNotABumpPort, unavailableNotABumpPort } from "../../../vulnRegisterFixture.js";

const REPO = "acme/acme-admin";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-notabump-"));
  homes.push(home);
  return home;
}

/** One valid ruling, overridable field by field. */
function ruling(over: Partial<NotABumpRuling> = {}): NotABumpRuling {
  return {
    anchor: "knowledge:p-0000000000009007",
    package: "fastify",
    recordedIso: "2026-10-27T03:00:00.000Z",
    repo: REPO,
    why: "blocked behind the fastify 5 migration",
    ...over,
  };
}

/** Write raw text where an earlier build read the rulings. */
function retire({ home, text }: { home: string; text: string }): string {
  const path = stateHomePaths({ home }).live.vuln.notABumpJson;
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

describe("the not-a-bump rulings' store port", () => {
  it("reads no row and no retired file as no rulings, creating no row", async () => {
    const home = freshHome();
    const store = memorySingletonStore();

    expect(unwrap(await memoryNotABumpPort({ store }).read({ home }))).toEqual([]);
    expect(store.rows.size).toBe(0);
  });

  it("records the first ruling at revision 1 and reads it back", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryNotABumpPort({ store });

    expect(unwrap(await port.record({ home, ruling: ruling() }))).toEqual([ruling()]);
    expect([unwrap(await port.read({ home })), store.rows.get(home)!.revision]).toEqual([[ruling()], 1]);
  });

  it("upserts by repository and package, the newer word replacing the older, one revision per record", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryNotABumpPort({ store });
    unwrap(await port.record({ home, ruling: ruling() }));
    unwrap(await port.record({ home, ruling: ruling({ package: "@fastify/*" }) }));
    const newer = ruling({ recordedIso: "2026-10-28T00:00:00.000Z", why: "still on fastify 4" });

    expect(unwrap(await port.record({ home, ruling: newer }))).toEqual([ruling({ package: "@fastify/*" }), newer]);
    expect(store.rows.get(home)!.revision).toBe(3);
  });

  it("imports the retired file once, then reads the row and never the file again", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryNotABumpPort({ store });
    retire({ home, text: JSON.stringify({ entries: [ruling()] }) });
    const imported = unwrap(await port.read({ home }));
    retire({ home, text: JSON.stringify({ entries: [ruling({ package: "@fastify/*" })] }) });
    const again = unwrap(await port.read({ home }));

    expect([imported, again, store.rows.get(home)!.revision]).toEqual([[ruling()], [ruling()], 1]);
  });

  it("records over an imported file, keeping its rulings and leaving the file as it was", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const text = JSON.stringify({ entries: [ruling()] });
    const path = retire({ home, text });
    const recorded = unwrap(
      await memoryNotABumpPort({ store }).record({ home, ruling: ruling({ repo: "acme/other" }) }),
    );

    expect([recorded, store.rows.get(home)!.revision, readFileSync(path, "utf8")]).toEqual([
      [ruling(), ruling({ repo: "acme/other" })],
      2,
      text,
    ]);
  });

  it("refuses a retired file that is not a ruling document rather than reading it as empty", async () => {
    const home = freshHome();
    const path = retire({ home, text: "{not json" });
    const error = unwrapErr(await memoryNotABumpPort().read({ home }));

    expect(error).toMatchObject({ code: "NOT_A_BUMP_UNREADABLE", source: path });
  });

  it("refuses to record over a retired file it cannot read, writing no row and leaving the file", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const path = retire({ home, text: "{not json" });
    const error = unwrapErr(await memoryNotABumpPort({ store }).record({ home, ruling: ruling() }));

    expect([error.code, store.rows.size, readFileSync(path, "utf8")]).toEqual([
      "NOT_A_BUMP_UNREADABLE",
      0,
      "{not json",
    ]);
  });

  it("refuses a stored row that is not a ruling document, citing the row", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    store.rows.set(home, { document: { entries: [{ package: "fastify" }] }, revision: 2 });
    const error = unwrapErr(await memoryNotABumpPort({ store }).read({ home }));

    expect(error).toMatchObject({ code: "NOT_A_BUMP_UNREADABLE", source: VULN_NOT_A_BUMP_STORE_SOURCE });
  });

  it("refuses an invalid ruling before opening the store", async () => {
    const store = memorySingletonStore();
    const error = unwrapErr(
      await memoryNotABumpPort({ store }).record({ home: freshHome(), ruling: ruling({ package: "fastify*" }) }),
    );

    expect([error.code, store.opened]).toEqual(["NOT_A_BUMP_WRITE_FAILED", 0]);
  });

  it("refuses while another recorder holds the lock, opening no store", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const held = acquireOperationLock({ home, key: "not-a-bump", nowIso: "2026-10-27T03:00:00.000Z" });
    const error = unwrapErr(await memoryNotABumpPort({ store }).record({ home, ruling: ruling() }));
    held._unsafeUnwrap().release();

    expect([error.code, store.opened]).toEqual(["NOT_A_BUMP_WRITE_FAILED", 0]);
    expect(error.message).toContain("another recorder holds the lock");
  });

  it("refuses a record whose row moved after its read, once, leaving the winner in place", async () => {
    const home = freshHome();
    const store = memorySingletonStore();
    const port = memoryNotABumpPort({ store });
    unwrap(await port.record({ home, ruling: ruling() }));
    let updates = 0;
    // Another vintage writes between this recorder's read and its compare-and-set: the read sees revision 1, the
    // update pins to it, and the row is already at 2.
    const racing = notABumpPortOver({
      register: singletonRegister({
        seams: {
          ...notABumpDomainSeams(),
          connect: ({ home: at }) => {
            const rows = memoryRevisionRows<NotABumpError>({ home: at, store });
            return Promise.resolve(
              ok({
                ...rows,
                update: (request) => {
                  updates += 1;
                  store.rows.set(at, { document: { entries: [ruling({ why: "the winner" })] }, revision: 2 });
                  return rows.update(request);
                },
              }),
            );
          },
        },
      }),
    });
    const error = unwrapErr(await racing.record({ home, ruling: ruling({ package: "@fastify/*" }) }));

    expect([error, updates, store.rows.get(home)!.revision, unwrap(await port.read({ home }))]).toEqual([
      NotABumpErrors.revisionConflict({ expectedRevision: 1 }),
      1,
      2,
      [ruling({ why: "the winner" })],
    ]);
  });

  it("refuses a read during a store outage with the outage, never the retired file it could have read", async () => {
    const home = freshHome();
    retire({ home, text: JSON.stringify({ entries: [ruling({ package: "@fastify/*" })] }) });
    const error = unwrapErr(await unavailableNotABumpPort().read({ home }));

    expect(error.code).toBe("NOT_A_BUMP_STORE_UNAVAILABLE");
    expect(error.message).toContain(FIXTURE_OUTAGE_REASON);
  });

  it("refuses a record during a store outage", async () => {
    const error = unwrapErr(await unavailableNotABumpPort().record({ home: freshHome(), ruling: ruling() }));

    expect(error.code).toBe("NOT_A_BUMP_STORE_UNAVAILABLE");
  });
});

describe("readNotABumpHomeImport", () => {
  it("answers no file as nothing to import", () => {
    expect(readNotABumpHomeImport({ home: freshHome() })).toEqual(ok(undefined));
  });

  it("decodes the retired file it finds", () => {
    const home = freshHome();
    retire({ home, text: JSON.stringify({ entries: [ruling()] }) });

    expect(unwrap(readNotABumpHomeImport({ home }))).toEqual({ entries: [ruling()] });
  });
});
