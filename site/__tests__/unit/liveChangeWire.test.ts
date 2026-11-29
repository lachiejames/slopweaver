/**
 * The change stream's wire: every message the page acts on is read strictly, and one it cannot vouch for is dropped
 * whole rather than half-acted on.
 */
import { describe, expect, it } from "vitest";

import { liveChangeEventOf, liveChangeFrame, readyOfView } from "../../lib/liveChangeWire";

const TRIGGERS_MISSING = {
  code: "TRIGGERS_MISSING",
  message: "the store lacks 21 notify trigger(s); run `slopweaver store push`",
} as const;

describe("liveChangeEventOf", () => {
  it("reads which signals are up", () => {
    expect(liveChangeEventOf({ value: { files: true, kind: "ready", store: false } })).toEqual({
      files: true,
      kind: "ready",
      store: false,
    });
  });

  it("refuses a ready message missing a signal", () => {
    expect(liveChangeEventOf({ value: { files: true, kind: "ready" } })).toBeUndefined();
  });

  it("reads why the store listener is down, code and words", () => {
    expect(
      liveChangeEventOf({
        value: { files: true, kind: "ready", store: false, storeFailure: TRIGGERS_MISSING },
      }),
    ).toEqual({ files: true, kind: "ready", store: false, storeFailure: TRIGGERS_MISSING });
  });

  it("drops a ready message whole when its store reason cannot be vouched for", () => {
    const unvouched: readonly unknown[] = [
      { code: "TRIGGERS_GONE", message: "x" },
      { code: "TRIGGERS_MISSING", message: "" },
      { code: "TRIGGERS_MISSING", message: 21 },
      { code: "TRIGGERS_MISSING" },
      { ...TRIGGERS_MISSING, host: "db.example.internal" },
      "TRIGGERS_MISSING",
      null,
      { code: "LISTEN_FAILED", message: "postgres://acme:FIXTURE-PASSWORD@db.example.internal/acme" },
      { code: "LISTEN_FAILED", message: "the store stopped answering" },
    ];
    const read = unvouched.map((storeFailure) =>
      liveChangeEventOf({ value: { files: true, kind: "ready", store: false, storeFailure } }),
    );
    expect(read).toEqual(Array.from({ length: 9 }, () => undefined));
    expect(read.length).toBe(9);
  });

  it("drops a ready message that says the store is up and gives a reason it is down", () => {
    expect(
      liveChangeEventOf({ value: { files: true, kind: "ready", store: true, storeFailure: TRIGGERS_MISSING } }),
    ).toBeUndefined();
  });

  it("reads the registers that changed, once each, in declared order", () => {
    expect(liveChangeEventOf({ value: { kind: "changed", slugs: ["workstreams", "board", "board"] } })).toEqual({
      kind: "changed",
      slugs: ["board", "workstreams"],
    });
  });

  it("drops a changed message whole when one register is unknown", () => {
    expect(liveChangeEventOf({ value: { kind: "changed", slugs: ["board", "bored"] } })).toBeUndefined();
  });

  it("drops a changed message naming nothing", () => {
    expect(liveChangeEventOf({ value: { kind: "changed", slugs: [] } })).toBeUndefined();
  });

  it("reads a heartbeat only with a real instant", () => {
    expect(liveChangeEventOf({ value: { atIso: "2026-11-18T06:30:00.000Z", kind: "heartbeat" } })).toEqual({
      atIso: "2026-11-18T06:30:00.000Z",
      kind: "heartbeat",
    });
    expect(liveChangeEventOf({ value: { atIso: "soon", kind: "heartbeat" } })).toBeUndefined();
  });

  it("drops anything that is not one of the three shapes", () => {
    expect(liveChangeEventOf({ value: "hello" })).toBeUndefined();
    expect(liveChangeEventOf({ value: ["changed"] })).toBeUndefined();
    expect(liveChangeEventOf({ value: { kind: "restart" } })).toBeUndefined();
  });
});

describe("liveChangeFrame", () => {
  it("names the event by its kind and carries its JSON", () => {
    expect(liveChangeFrame({ event: { kind: "changed", slugs: ["hands"] } })).toBe(
      'event: changed\ndata: {"kind":"changed","slugs":["hands"]}\n\n',
    );
  });

  it("reads back what it frames", () => {
    const frame = liveChangeFrame({ event: { files: false, kind: "ready", store: true } });
    const data = frame.split("\n")[1].slice("data: ".length);
    expect(liveChangeEventOf({ value: JSON.parse(data) })).toEqual({
      files: false,
      kind: "ready",
      store: true,
    });
  });

  it("reads back a store reason it frames", () => {
    const frame = liveChangeFrame({
      event: readyOfView({ files: true, store: false, storeFailure: TRIGGERS_MISSING }),
    });
    const data = frame.split("\n")[1].slice("data: ".length);
    expect(liveChangeEventOf({ value: JSON.parse(data) })).toEqual({
      files: true,
      kind: "ready",
      store: false,
      storeFailure: TRIGGERS_MISSING,
    });
  });
});

describe("readyOfView", () => {
  it("carries the store reason only while the store is down", () => {
    expect(readyOfView({ files: true, store: false, storeFailure: TRIGGERS_MISSING })).toEqual({
      files: true,
      kind: "ready",
      store: false,
      storeFailure: TRIGGERS_MISSING,
    });
    expect(readyOfView({ files: true, store: true, storeFailure: TRIGGERS_MISSING })).toEqual({
      files: true,
      kind: "ready",
      store: true,
    });
  });

  it("omits the field rather than sending it empty", () => {
    expect(Object.keys(readyOfView({ files: false, store: false, storeFailure: undefined }))).toEqual([
      "files",
      "kind",
      "store",
    ]);
  });
});
