/*
 * How a console child that closed without succeeding is named. A signal death once read "exited null" when a console rebuild killed
 * `talk offer` mid-composition, which told nobody that it was killed, or by what.
 */
import { describe, expect, it } from "vitest";

import { closedReason, spawnTimeoutReason } from "../../lib/spawnVerb";

const TITLE = "slopweaver talk offer --voice <voice> --json";

const WAITING =
  "slopweaver: [stale-build] this build is stale; this console read waits up to 18s for a rebuild to land.";

describe("spawnTimeoutReason", () => {
  it("says a child killed at its bound did not answer in time", () => {
    expect(spawnTimeoutReason({ err: "progress\n", timeoutMs: 20_000, title: TITLE })).toBe(
      `${TITLE} did not answer within 20s`,
    );
  });

  // The defect: a child killed waiting on a rebuild read as any other timeout, and the page blamed the store.
  it("names the rebuild a child was still waiting on when it was killed", () => {
    expect(spawnTimeoutReason({ err: `${WAITING}\n`, timeoutMs: 20_000, title: TITLE })).toBe(
      `${TITLE} did not answer within 20s: it was still waiting for the console's built CLI to be rebuilt`,
    );
  });

  it("blames the verb, not the rebuild, once the rebuild landed and the fresh verb ran out of time", () => {
    const landed =
      "slopweaver: [stale-build] a rebuild landed 9000ms into this console read — restarting on the fresh build.";
    expect(spawnTimeoutReason({ err: `${WAITING}\n${landed}\n`, timeoutMs: 20_000, title: TITLE })).toBe(
      `${TITLE} did not answer within 20s`,
    );
  });
});

describe("closedReason", () => {
  it("names the signal that killed the child, never a null exit code", () => {
    expect(closedReason({ code: null, err: "", signal: "SIGTERM", title: TITLE })).toBe(
      `${TITLE} was killed by SIGTERM before it answered`,
    );
  });

  it("names the exit code of a child that exited on its own, with its last three stderr lines", () => {
    expect(closedReason({ code: 1, err: "one\ntwo\nthree\nfour\n", signal: null, title: TITLE })).toBe(
      `${TITLE} exited 1: two · three · four`,
    );
  });

  it("says so when the platform reported neither a code nor a signal", () => {
    expect(closedReason({ code: null, err: "", signal: null, title: TITLE })).toBe(
      `${TITLE} ended with neither an exit code nor a signal`,
    );
  });
});
