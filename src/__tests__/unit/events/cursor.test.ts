/**
 * A supervisor stream cursor's name rule and stored-row decoder (`src/events/cursor.ts`).
 */
import { describe, expect, it } from "vitest";

import { decodeSupervisorEventCursor, usableCursorName } from "../../../events/cursor.js";
import { SupervisorEventStoreErrors } from "../../../events/errors.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

describe("a cursor name", () => {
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
});

describe("a stored cursor", () => {
  it("decodes a position with its instant", () => {
    expect(
      unwrap(
        decodeSupervisorEventCursor({ key: "supervisor", value: { afterSeq: 4, recordedAtIso: "2026-12-09T00:00:00Z" } }),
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
    expect(unwrapErr(decodeSupervisorEventCursor({ key: "supervisor", value: { afterSeq: -1 } }))).toStrictEqual(refusal);
    expect(unwrapErr(decodeSupervisorEventCursor({ key: "supervisor", value: { afterSeq: 1.5 } }))).toStrictEqual(
      refusal,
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
    ).toStrictEqual(SupervisorEventStoreErrors.cursorInvalid({ detail: "recordedAtIso is not a string", name: "supervisor" }));
  });
});
