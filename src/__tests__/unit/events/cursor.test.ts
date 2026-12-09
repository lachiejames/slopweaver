/**
 * A supervisor stream cursor's name rule and stored-row decoder (`src/events/cursor.ts`), and the positions the store
 * keeps under those names, read through the real port over the in-memory cursor register
 * (`src/__tests__/supervisorEventFake.ts`).
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { decodeSupervisorEventCursor, usableCursorName } from "../../../events/cursor.js";
import { SupervisorEventStoreErrors } from "../../../events/errors.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";
import { inMemorySupervisorEvents } from "../../supervisorEventFake.js";

// Every fixture directory this file has minted, so `afterEach` can remove them.
const fixtureDirs: string[] = [];

afterEach(() => {
  for (const dir of fixtureDirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

const home = (): string => {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-cursor-"));
  fixtureDirs.push(dir);
  return dir;
};

describe("a cursor name", () => {
  it("takes a plain name as it is", () => {
    expect(unwrap(usableCursorName({ name: "supervisor" }))).toBe("supervisor");
  });

  it("takes lowercase letters, digits and hyphens", () => {
    expect(unwrap(usableCursorName({ name: "supervisor-2" }))).toBe("supervisor-2");
  });

  it("refuses a name that is not one, rather than rewriting it", () => {
    expect(unwrapErr(usableCursorName({ name: "../etc/thing" }))).toStrictEqual(
      SupervisorEventStoreErrors.nameUnusable({ name: "../etc/thing" }),
    );
  });

  it("refuses a name longer than 64", () => {
    expect(unwrapErr(usableCursorName({ name: "a".repeat(65) })).code).toBe("CURSOR_NAME_UNUSABLE");
  });

  it("refuses an empty name", () => {
    expect(unwrapErr(usableCursorName({ name: "" })).code).toBe("CURSOR_NAME_UNUSABLE");
  });

  it("refuses uppercase, so two spellings can never become two cursors for one reader", () => {
    expect(unwrapErr(usableCursorName({ name: "Supervisor" })).code).toBe("CURSOR_NAME_UNUSABLE");
  });

  it("refuses to read or write under an unusable name with its own code", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    expect(unwrapErr(await port.readCursor({ home: dir, name: "../oops" })).code).toBe("CURSOR_NAME_UNUSABLE");
    expect(
      unwrapErr(await port.advanceCursor({ afterSeq: 1, expectedRevision: undefined, home: dir, name: "../oops" }))
        .code,
    ).toBe("CURSOR_NAME_UNUSABLE");
  });
});

describe("reading and writing", () => {
  it("reads undefined before anything has been recorded", async () => {
    const { port } = inMemorySupervisorEvents();
    expect(unwrap(await port.readCursor({ home: home(), name: "supervisor" }))).toBe(undefined);
  });

  it("keeps two names as two independent positions", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    unwrap(await port.advanceCursor({ afterSeq: 9, expectedRevision: undefined, home: dir, name: "supervisor" }));
    unwrap(await port.advanceCursor({ afterSeq: 400, expectedRevision: undefined, home: dir, name: "ad-hoc" }));
    expect(unwrap(await port.readCursor({ home: dir, name: "supervisor" }))).toStrictEqual({
      afterSeq: 9,
      revision: 1,
    });
    expect(unwrap(await port.readCursor({ home: dir, name: "ad-hoc" }))).toStrictEqual({ afterSeq: 400, revision: 1 });
  });

  it("moves a name's previous position rather than keeping a second one", async () => {
    const { port } = inMemorySupervisorEvents();
    const dir = home();
    unwrap(await port.advanceCursor({ afterSeq: 9, expectedRevision: undefined, home: dir, name: "supervisor" }));
    unwrap(await port.advanceCursor({ afterSeq: 99, expectedRevision: 1, home: dir, name: "supervisor" }));
    expect(unwrap(await port.readCursor({ home: dir, name: "supervisor" }))).toStrictEqual({
      afterSeq: 99,
      revision: 2,
    });
  });
});

describe("a stored cursor", () => {
  it("decodes a position with its instant", () => {
    expect(
      unwrap(
        decodeSupervisorEventCursor({
          key: "supervisor",
          value: { afterSeq: 4, recordedAtIso: "2026-12-09T00:00:00Z" },
        }),
      ),
    ).toStrictEqual({ afterSeq: 4, recordedAtIso: "2026-12-09T00:00:00Z" });
  });

  it("decodes an imported position that carried no instant", () => {
    expect(unwrap(decodeSupervisorEventCursor({ key: "supervisor", value: { afterSeq: 0 } }))).toStrictEqual({
      afterSeq: 0,
    });
  });

  it("refuses a negative or fractional position rather than rewinding to the start", () => {
    const refusal = SupervisorEventStoreErrors.cursorInvalid({
      detail: "afterSeq is not a non-negative whole number",
      name: "supervisor",
    });
    expect(unwrapErr(decodeSupervisorEventCursor({ key: "supervisor", value: { afterSeq: -1 } }))).toStrictEqual(
      refusal,
    );
    expect(unwrapErr(decodeSupervisorEventCursor({ key: "supervisor", value: { afterSeq: 1.5 } }))).toStrictEqual(
      refusal,
    );
  });

  it("refuses a position that is not a number", () => {
    expect(unwrapErr(decodeSupervisorEventCursor({ key: "supervisor", value: { afterSeq: "512" } }))).toStrictEqual(
      SupervisorEventStoreErrors.cursorInvalid({
        detail: "afterSeq is not a non-negative whole number",
        name: "supervisor",
      }),
    );
  });

  it("refuses a document that is not an object", () => {
    expect(unwrapErr(decodeSupervisorEventCursor({ key: "supervisor", value: [1] }))).toStrictEqual(
      SupervisorEventStoreErrors.cursorInvalid({ detail: "the stored cursor is not an object", name: "supervisor" }),
    );
  });

  it("refuses an instant that is not a string", () => {
    expect(
      unwrapErr(decodeSupervisorEventCursor({ key: "supervisor", value: { afterSeq: 1, recordedAtIso: 7 } })),
    ).toStrictEqual(
      SupervisorEventStoreErrors.cursorInvalid({ detail: "recordedAtIso is not a string", name: "supervisor" }),
    );
  });

  it("refuses an explicit null instant as a wrong-shaped record, since a writer omits one it does not have", () => {
    expect(
      unwrapErr(decodeSupervisorEventCursor({ key: "supervisor", value: { afterSeq: 12, recordedAtIso: null } })),
    ).toStrictEqual(
      SupervisorEventStoreErrors.cursorInvalid({ detail: "recordedAtIso is not a string", name: "supervisor" }),
    );
  });
});
