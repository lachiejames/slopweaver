/**
 * The console child's wait inside its caller's own bound, over the same real throwaway checkout as
 * `./invocationGuard.test.ts`. The defect: the console kills a page read at 20 s, and a 30 s wait never paid off
 * inside it.
 */
import { afterEach, describe, expect, it } from "vitest";
import { CONSOLE_REBUILD_WAIT_MS } from "../../../builtCli/consoleRebuildWait.js";
import { noWaitLeftLine, waitExpiredLine, waitingLine } from "../../../builtCli/invocationGuard.js";
import {
  builtCheckout,
  guardInvocation,
  pull,
  removeCheckouts,
  STALE_REFUSAL,
  seamsFor,
  stamp,
} from "./invocationGuardCheckout.js";

afterEach(removeCheckouts);

describe("guardInvocation inside its caller's bound", () => {
  it("waits a 20 s caller's bound less the process's own run and the reserve, then refuses before the kill", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, events, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1", SLOPWEAVER_CONSOLE_CHILD_BOUND_MS: "20000" },
      processElapsedMs: 500,
      waitSeams: seams,
    });

    expect(guarded).toEqual({
      disposition: "refuse",
      lines: [
        "slopweaver: [stale-build] this console read waited 17.5s for a rebuild, and no fresh build landed.",
        ...STALE_REFUSAL,
      ],
    });
    expect(events[0]).toBe(
      "slopweaver: [stale-build] this build is stale; this console read waits up to 17.5s for a rebuild to land.",
    );
    expect(pauses()).toBe(17_500 / 250);
  });

  it("keeps a 90 s caller to the 30 s cap", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1", SLOPWEAVER_CONSOLE_CHILD_BOUND_MS: "90000" },
      waitSeams: seams,
    });

    expect(guarded.lines[0]).toBe(waitExpiredLine({ waitMs: CONSOLE_REBUILD_WAIT_MS }));
    expect(pauses()).toBe(CONSOLE_REBUILD_WAIT_MS / 250);
  });

  it("restarts on a rebuild landing inside a short caller's bound", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, events, seams } = seamsFor({
      builtRoot,
      onPause: (index) => {
        if (index === 1) {
          stamp({ builtRoot, root });
        }
      },
    });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1", SLOPWEAVER_CONSOLE_CHILD_BOUND_MS: "10000" },
      waitSeams: seams,
    });

    expect(guarded).toEqual({
      disposition: "restart",
      lines: [
        "slopweaver: [stale-build] a rebuild landed 500ms into this console read — restarting on the fresh build.",
      ],
    });
    expect(events).toEqual([waitingLine({ waitMs: 8_000 }), "pause 0", "pause 1"]);
  });

  it("refuses at once, announcing no wait, when the caller's bound leaves no time to wait", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, events, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1", SLOPWEAVER_CONSOLE_CHILD_BOUND_MS: "10000" },
      processElapsedMs: 8_000,
      waitSeams: seams,
    });

    expect(guarded).toEqual({ disposition: "refuse", lines: [noWaitLeftLine({ boundMs: 10_000 }), ...STALE_REFUSAL] });
    expect(noWaitLeftLine({ boundMs: 10_000 })).toBe(
      "slopweaver: [stale-build] this console read had no time left inside its caller's 10s bound to wait for a rebuild.",
    );
    expect([pauses(), events]).toEqual([0, []]);
  });

  it("never states more time than the wait has, rounding a part-tenth down", () => {
    expect(waitingLine({ waitMs: 17_950 })).toBe(
      "slopweaver: [stale-build] this build is stale; this console read waits up to 17.9s for a rebuild to land.",
    );
  });

  it("refuses at once over a bound that is no whole number of milliseconds, naming the variable", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, events, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1", SLOPWEAVER_CONSOLE_CHILD_BOUND_MS: "20s" },
      waitSeams: seams,
    });

    expect(guarded).toEqual({
      disposition: "refuse",
      lines: [
        'slopweaver: [stale-build] SLOPWEAVER_CONSOLE_CHILD_BOUND_MS is not a whole number of milliseconds: "20s", so this console read does not wait.',
        ...STALE_REFUSAL,
      ],
    });
    expect([pauses(), events]).toEqual([0, []]);
  });

  it("ignores a bound on a process that is not a console child, which never waits", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD_BOUND_MS: "not a bound" },
      waitSeams: seams,
    });

    expect(guarded.disposition).toBe("source");
    expect(pauses()).toBe(0);
  });
});
