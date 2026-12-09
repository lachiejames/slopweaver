/*
 * A register whose import always answers a document, over the REAL orchestration and an in-memory row: the read lands
 * on the imported row, a change that writes nothing opens one connection, a change that writes opens two (one read,
 * one compare-and-set), and a register that answers no row is the domain's refusal, never a default.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";

import { isRecord } from "../../../lib/parsers.js";
import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";
import { changeImportedSingleton, readImportedSingleton } from "../../../store/importedSingleton.js";
import { type SingletonRegisterOperations, singletonRegister } from "../../../store/singletonRegister.js";
import {
  type MemorySingletonStore,
  memorySingletonRegisterSeams,
  memorySingletonStore,
} from "../../singletonRegisterFixture.js";

const homes: string[] = [];

afterEach(() => {
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-imported-"));
  homes.push(home);
  return home;
}

const errors = {
  revisionConflict: ({ expectedRevision }: { expectedRevision: number }): string =>
    `conflict at ${String(expectedRevision)}`,
  storeUnavailable: ({ doing, reason }: { doing: string; reason: string }): string => `could not ${doing}: ${reason}`,
};

function registerOver({ imports }: { imports: { n: number } | undefined }): {
  register: SingletonRegisterOperations<{ n: number }, string>;
  store: MemorySingletonStore;
} {
  const store = memorySingletonStore();
  const register = singletonRegister<{ n: number }, string>({
    seams: memorySingletonRegisterSeams({
      decodeStored: ({ value }) => {
        const n = isRecord(value) ? value["n"] : undefined;
        return typeof n === "number" ? ok({ n }) : err("not a counter");
      },
      errors,
      readImport: () => ok(imports),
      store,
    }),
  });
  return { register, store };
}

describe("the imported singleton", () => {
  it("reads the imported row at revision 1", async () => {
    const home = freshHome();
    const { register } = registerOver({ imports: { n: 0 } });
    expect(unwrap(await readImportedSingleton({ errors, home, register }))).toEqual({
      document: { n: 0 },
      revision: 1,
    });
  });

  it("refuses a register that answers no row, rather than defaulting one", async () => {
    const { register } = registerOver({ imports: undefined });
    expect(unwrapErr(await readImportedSingleton({ errors, home: freshHome(), register }))).toBe(
      "could not read the register: it answered no row, though its import always supplies one",
    );
  });

  it("writes nothing, on one connection, when the change decides nothing", async () => {
    const home = freshHome();
    const { register, store } = registerOver({ imports: { n: 0 } });
    const answer = unwrap(
      await changeImportedSingleton({ change: () => ({ answer: "kept", next: undefined }), errors, home, register }),
    );
    expect([answer, store.opened, store.rows.get(home)!.revision]).toEqual(["kept", 1, 1]);
  });

  it("writes the change by one read and one compare-and-set", async () => {
    const home = freshHome();
    const { register, store } = registerOver({ imports: { n: 0 } });
    const answer = unwrap(
      await changeImportedSingleton({
        change: ({ document }) => ({ answer: document.n, next: { n: document.n + 1 } }),
        errors,
        home,
        register,
      }),
    );
    expect([answer, store.opened, store.rows.get(home)]).toEqual([0, 2, { document: { n: 1 }, revision: 2 }]);
  });
});
