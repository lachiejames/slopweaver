/*
 * The per-key register's orchestration (`src/store/keyedRegister.ts`) over the in-memory fake: the old directory is
 * imported once and then never read, a decode failure stays on its own key, every write is one statement never
 * retried, and a store outage never reads the directory. A probe domain stands in for a real one, with its own error
 * union and factory as every domain has.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { unwrap, unwrapErr } from "../../../lib/result.js";
import { inMemoryKeyedRegister, KEYED_FAKE_OUTAGE_REASON, memoryKeyedStore } from "../../keyedRegisterFake.js";
import {
  decodeProbe,
  type Probe,
  type ProbeError,
  ProbeErrors,
  readProbeDirectory,
  writeProbeFile as writeOld,
} from "../../keyedRegisterProbe.js";

const NOW = new Date("2026-12-09T08:00:00.000Z");

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

/** A fresh throwaway home. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-keyed-"));
  homes.push(home);
  return home;
}

/** A probe register over a fresh in-memory store. */
function probeRegister({ seed = [] }: { seed?: readonly { key: string; document: unknown }[] } = {}) {
  return inMemoryKeyedRegister<Probe, ProbeError>({
    decodeStored: decodeProbe,
    errors: ProbeErrors,
    now: () => NOW,
    readImport: readProbeDirectory,
    seed,
  });
}

describe("the keyed register's one-time import", () => {
  it("imports the old directory once; a file changed afterwards changes nothing", async () => {
    const home = freshHome();
    writeOld({ home, name: "a.json", text: JSON.stringify({ name: "first" }) });
    const register = probeRegister();
    const first = unwrap(await register.get({ home, key: "a" }));
    writeOld({ home, name: "a.json", text: JSON.stringify({ name: "second" }) });
    writeOld({ home, name: "b.json", text: JSON.stringify({ name: "late" }) });
    const again = unwrap(await register.get({ home, key: "a" }));
    const late = unwrap(await register.get({ home, key: "b" }));
    expect([first!.document.name, first!.revision, again!.document.name, late]).toEqual([
      "first",
      1,
      "first",
      undefined,
    ]);
    expect(register.store.marker).toEqual({ records: 1 });
  });

  it("keeps a record the decoder rejects on its own key, beside the good ones", async () => {
    const home = freshHome();
    writeOld({ home, name: "a.json", text: JSON.stringify({ name: "fine" }) });
    writeOld({ home, name: "b.json", text: JSON.stringify({ nameless: true }) });
    const page = unwrap(await probeRegister().list({ afterKey: undefined, home, keyPrefix: undefined, limit: 10 }));
    expect(page.map((entry) => [entry.key, entry.decoded.isOk()])).toEqual([
      ["a", true],
      ["b", false],
    ]);
    expect(unwrapErr(page[1]!.decoded).code).toBe("PROBE_INVALID");
  });

  it("refuses the whole import over a file that is not JSON, claiming no marker and writing nothing", async () => {
    const home = freshHome();
    writeOld({ home, name: "a.json", text: JSON.stringify({ name: "fine" }) });
    writeOld({ home, name: "b.json", text: "{" });
    const register = probeRegister();
    const read = unwrapErr(await register.get({ home, key: "a" }));
    expect([read.code, read.message]).toEqual(["PROBE_IMPORT_UNREADABLE", "probe/b.json: is not JSON"]);
    expect([register.store.marker, register.store.rows.size]).toEqual([undefined, 0]);
  });

  it("claims an absent marker for a home with no directory, so one appearing later is never imported", async () => {
    const home = freshHome();
    const register = probeRegister();
    expect(unwrap(await register.get({ home, key: "a" }))).toBe(undefined);
    writeOld({ home, name: "a.json", text: JSON.stringify({ name: "late" }) });
    expect(unwrap(await register.get({ home, key: "a" }))).toBe(undefined);
    expect(register.store.marker).toEqual({ records: 0 });
  });

  it("imports before a write, so creating a key the directory already holds is refused", async () => {
    const home = freshHome();
    writeOld({ home, name: "a.json", text: JSON.stringify({ name: "imported" }) });
    const refused = unwrapErr(await probeRegister().insertIfAbsent({ document: { name: "new" }, home, key: "a" }));
    expect(refused).toEqual(ProbeErrors.alreadyExists({ key: "a" }));
  });

  it("trusts its marker after every imported row is deleted, reading an empty register rather than refusing", async () => {
    const home = freshHome();
    writeOld({ home, name: "a.json", text: JSON.stringify({ name: "claim" }) });
    const register = probeRegister();
    unwrap(await register.compareAndDelete({ expectedRevision: 1, home, key: "a" }));
    expect(unwrap(await register.list({ afterKey: undefined, home, keyPrefix: undefined, limit: 10 }))).toEqual([]);
  });
});

describe("the keyed register's writes", () => {
  it("creates at revision 1, then refuses a second create of the same key as already existing", async () => {
    const home = freshHome();
    const register = probeRegister();
    const created = unwrap(await register.insertIfAbsent({ document: { name: "one" }, home, key: "k" }));
    const again = unwrapErr(await register.insertIfAbsent({ document: { name: "two" }, home, key: "k" }));
    expect([created.revision, created.createdAt, again.code]).toEqual([1, NOW, "PROBE_ALREADY_EXISTS"]);
    expect(unwrap(await register.get({ home, key: "k" }))!.document).toEqual({ name: "one" });
  });

  it("replaces at the revision it read, bumping it, and refuses a stale revision leaving the winner", async () => {
    const home = freshHome();
    const register = probeRegister({ seed: [{ document: { name: "seeded" }, key: "k" }] });
    const won = unwrap(
      await register.compareAndSet({ document: { name: "won" }, expectedRevision: 1, home, key: "k" }),
    );
    const lost = unwrapErr(
      await register.compareAndSet({ document: { name: "lost" }, expectedRevision: 1, home, key: "k" }),
    );
    expect([won.revision, lost]).toEqual([2, ProbeErrors.revisionConflict({ expectedRevision: 1, key: "k" })]);
    expect(unwrap(await register.get({ home, key: "k" }))!.document.name).toBe("won");
  });

  it("returns a conflict once and never retries it", async () => {
    const home = freshHome();
    const register = probeRegister({ seed: [{ document: { name: "seeded" }, key: "k" }] });
    register.failNext({ code: "revisionConflict" });
    const lost = unwrapErr(
      await register.compareAndSet({ document: { name: "x" }, expectedRevision: 1, home, key: "k" }),
    );
    expect([lost.code, register.store.writes, register.store.rows.get("k")!.revision]).toEqual([
      "PROBE_REVISION_CONFLICT",
      1,
      1,
    ]);
  });

  it("deletes at the revision it read, and refuses a stale or missing row as a conflict", async () => {
    const home = freshHome();
    const register = probeRegister({ seed: [{ document: { name: "seeded" }, key: "k" }] });
    const stale = unwrapErr(await register.compareAndDelete({ expectedRevision: 2, home, key: "k" }));
    unwrap(await register.compareAndDelete({ expectedRevision: 1, home, key: "k" }));
    const gone = unwrapErr(await register.compareAndDelete({ expectedRevision: 1, home, key: "k" }));
    expect([stale.code, gone.code, register.store.rows.has("k")]).toEqual([
      "PROBE_REVISION_CONFLICT",
      "PROBE_REVISION_CONFLICT",
      false,
    ]);
  });

  it("moves to the first free key at the revision it read; a stale row or every key taken leaves the row where it was", async () => {
    const home = freshHome();
    const register = probeRegister({
      seed: [
        { document: { name: "late" }, key: "current" },
        { document: { name: "older" }, key: "archive-1" },
      ],
    });
    const stale = unwrapErr(
      await register.compareAndMove({ expectedRevision: 2, fromKey: "current", home, toKeys: ["archive-2"] }),
    );
    const taken = unwrapErr(
      await register.compareAndMove({ expectedRevision: 1, fromKey: "current", home, toKeys: ["archive-1"] }),
    );
    const moved = unwrap(
      await register.compareAndMove({
        expectedRevision: 1,
        fromKey: "current",
        home,
        toKeys: ["archive-1", "archive-2"],
      }),
    );
    expect([stale.code, taken.code, moved]).toEqual(["PROBE_REVISION_CONFLICT", "PROBE_ALREADY_EXISTS", "archive-2"]);
    expect([...register.store.rows.keys()].toSorted()).toEqual(["archive-1", "archive-2"]);
    expect(register.store.rows.get("archive-2")!.document).toEqual({ name: "late" });
  });

  it("refuses an empty key without opening the store", async () => {
    const register = probeRegister();
    const refused = unwrapErr(await register.insertIfAbsent({ document: { name: "x" }, home: freshHome(), key: "" }));
    expect([refused.code, register.store.opened]).toEqual(["PROBE_INVALID", 0]);
  });
});

describe("the keyed register's reads", () => {
  it("pages in byte order, narrowed by prefix and resumed after a key", async () => {
    const register = probeRegister({
      seed: ["ask-b/2", "ask-a/1", "ask-b/1", "Zed", "ask-b/10"].map((key) => ({ document: { name: key }, key })),
    });
    const home = freshHome();
    const first = unwrap(await register.list({ afterKey: undefined, home, keyPrefix: "ask-b/", limit: 2 }));
    const rest = unwrap(await register.list({ afterKey: first.at(-1)!.key, home, keyPrefix: "ask-b/", limit: 2 }));
    const all = unwrap(await register.list({ afterKey: undefined, home, keyPrefix: undefined, limit: 10 }));
    expect([first.map((entry) => entry.key), rest.map((entry) => entry.key)]).toEqual([
      ["ask-b/1", "ask-b/10"],
      ["ask-b/2"],
    ]);
    expect(all.map((entry) => entry.key)).toEqual(["Zed", "ask-a/1", "ask-b/1", "ask-b/10", "ask-b/2"]);
  });

  it("finds rows by a document field, and an unset field by null", async () => {
    const register = probeRegister({
      seed: [
        { document: { name: "open", retiredAtIso: null }, key: "b1" },
        { document: { name: "retired", retiredAtIso: "2026-12-01T00:00:00.000Z" }, key: "b2" },
        { document: { name: "worker", sessionId: "s-1" }, key: "w1" },
      ],
    });
    const home = freshHome();
    const bySession = unwrap(await register.findByDocumentField({ field: "sessionId", home, value: "s-1" }));
    const open = unwrap(await register.findByDocumentField({ field: "retiredAtIso", home, value: null }));
    expect(bySession.map((row) => row.key)).toEqual(["w1"]);
    expect(open.map((row) => row.key)).toEqual(["b1", "w1"]);
  });

  it("refuses a lookup whose matching row will not decode", async () => {
    const register = probeRegister({ seed: [{ document: { sessionId: "s-1" }, key: "w1" }] });
    const refused = unwrapErr(
      await register.findByDocumentField({ field: "sessionId", home: freshHome(), value: "s-1" }),
    );
    expect(refused).toEqual(ProbeErrors.invalid({ detail: "carries no name", key: "w1" }));
  });
});

describe("a store outage", () => {
  it("is the domain's refusal, and the old directory is never read", async () => {
    const home = freshHome();
    writeOld({ home, name: "a.json", text: JSON.stringify({ name: "on disk" }) });
    const register = probeRegister();
    register.failNext({ code: "storeUnavailable" });
    const refused = unwrapErr(await register.get({ home, key: "a" }));
    expect([refused.code, refused.message]).toEqual([
      "PROBE_STORE_UNAVAILABLE",
      `the store could not be opened: ${KEYED_FAKE_OUTAGE_REASON}`,
    ]);
    expect([register.store.marker, register.store.rows.size, register.store.opened]).toEqual([undefined, 0, 0]);
  });

  it("refuses a write the same way, writing nothing", async () => {
    const register = probeRegister();
    register.failNext({ code: "storeUnavailable" });
    const refused = unwrapErr(await register.insertIfAbsent({ document: { name: "x" }, home: freshHome(), key: "k" }));
    expect([refused.code, register.store.writes]).toEqual(["PROBE_STORE_UNAVAILABLE", 0]);
  });
});

describe("memoryKeyedStore", () => {
  it("starts empty, with no marker", () => {
    expect(memoryKeyedStore()).toEqual({ marker: undefined, opened: 0, rows: new Map(), writes: 0 });
  });
});
