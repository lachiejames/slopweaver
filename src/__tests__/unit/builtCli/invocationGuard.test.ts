/**
 * The order between the staleness guard and the console wait, over a REAL throwaway git checkout with the real
 * manifest read and judgement (`productionWaitSeams`) — only the clock and the pause are fakes, and the pause is
 * where a test plays the rebuild a pull starts.
 */
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, describe, expect, it } from "vitest";
import { err } from "#lib/result.js";
import { CONSOLE_REBUILD_WAIT_MS } from "../../../builtCli/consoleRebuildWait.js";
import { sourceFallbackLine, waitingLine } from "../../../builtCli/invocationGuard.js";
import { BUILT_TREE_VERBS } from "../../../builtCli/sourceFallbackPolicy.js";
import { type SourceLaunchError, SourceLaunchErrors } from "../../../builtCli/sourceRestart.js";
import { scanSourceStamps } from "../../../builtCli/sourceScan.js";
import { BUILD_MANIFEST_FILE } from "../../../builtCli/staleness.js";
import {
  builtCheckout,
  guardInvocation,
  launchable,
  pull,
  refusalOver,
  removeCheckouts,
  STALE_REFUSAL,
  seamsFor,
  stamp,
  trackedTempDir,
} from "./invocationGuardCheckout.js";

afterEach(removeCheckouts);

/** The line a console child with no caller bound announces: the whole cap, exactly as before the bound existed. */
const CAP_WAITING_LINE = waitingLine({ waitMs: CONSOLE_REBUILD_WAIT_MS });

/** The detail an unreadable manifest under `builtRoot` draws. */
function unreadableDetail({ builtRoot }: { builtRoot: string }): string {
  return `${join(builtRoot, BUILD_MANIFEST_FILE)} is not a build manifest, so what this tree was built from is unknown`;
}

/** The detail a manifest naming the vanished checkout `root` draws. */
function vanishedDetail({ root }: { root: string }): string {
  return `the checkout it was built from (${root}) is gone, so nothing can say whether it is current`;
}

/** The exact two lines an open hatch prints over the test checkout's one-byte edit. */
function hatchLines({ builtRoot, root }: { builtRoot: string; root: string }): readonly string[] {
  return [
    "slopweaver: [stale-build] override in force — src/a.ts is 21 bytes, 20 at build time.",
    `slopweaver:   this answer comes from ${builtRoot}, built at 1970-01-01T00:00:00.000Z, NOT from ${root}/src.`,
  ];
}

describe("guardInvocation", () => {
  it("runs a fresh build without waiting or announcing a wait, console child or not", async () => {
    const { builtRoot } = builtCheckout();
    const { announce, events, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded).toEqual({ disposition: "run", lines: [] });
    expect(pauses()).toBe(0);
    expect(events).toEqual([]);
  });

  it("restarts an ordinary stale invocation on ITS checkout's source, with one exact line and no wait", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, events, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });
    const { asked, sourceLaunch } = launchable();

    const guarded = await guardInvocation({ announce, builtRoot, env: {}, sourceLaunch, waitSeams: seams });

    expect(guarded).toEqual({
      disposition: "source",
      lines: [
        `slopweaver: [stale-build] ${root}: the build is behind (src/a.ts is 21 bytes, 20 at build time); running this checkout's source; \`slopweaver dev build\` restores the fast path.`,
      ],
      source: { root },
    });
    expect(asked).toEqual([root]);
    expect(pauses()).toBe(0);
    expect(events).toEqual([]);
  });

  it("never restarts or waits in a run that is already source, over a stale manifest planted beside `src/`", async () => {
    const { root } = builtCheckout();
    const besideSrc = join(root, "src");
    stamp({ builtRoot: besideSrc, root });
    pull({ root });
    // A console child's first pause re-stamps the planted manifest fresh, so a source run that waited WOULD restart.
    const { announce, events, seams, pauses } = seamsFor({
      builtRoot: besideSrc,
      onPause: () => {
        stamp({ builtRoot: besideSrc, root });
      },
    });
    const { asked, sourceLaunch } = launchable();

    const guarded = [
      await guardInvocation({
        announce,
        builtRoot: besideSrc,
        env: {},
        fromSource: true,
        sourceLaunch,
        waitSeams: seams,
      }),
      await guardInvocation({
        announce,
        builtRoot: besideSrc,
        env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
        fromSource: true,
        sourceLaunch,
        waitSeams: seams,
      }),
    ];

    expect(guarded).toEqual([
      { disposition: "refuse", lines: STALE_REFUSAL },
      { disposition: "refuse", lines: STALE_REFUSAL },
    ]);
    expect(asked).toEqual([]);
    expect(pauses()).toBe(0);
    expect(events).toEqual([]);
  });

  it("words the source line as one line naming the checkout, the reason and the remedy", () => {
    expect(sourceFallbackLine({ root: "/w/seat", why: "src/x.ts has changed since the build" })).toBe(
      "slopweaver: [stale-build] /w/seat: the build is behind (src/x.ts has changed since the build); running this checkout's source; `slopweaver dev build` restores the fast path.",
    );
  });

  it("keeps the exact four-line refusal for every verb that needs the built tree, asking about no source", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, seams } = seamsFor({ builtRoot, onPause: () => undefined });
    const { asked, sourceLaunch } = launchable();

    const guarded = await Promise.all(
      BUILT_TREE_VERBS.map(({ noun, verb }) =>
        guardInvocation({
          announce,
          argv: ["node", "dist-cli/cli/index.js", noun, verb, "--json"],
          builtRoot,
          env: {},
          sourceLaunch,
          waitSeams: seams,
        }),
      ),
    );

    expect(guarded).toEqual(BUILT_TREE_VERBS.map(() => ({ disposition: "refuse", lines: STALE_REFUSAL })));
    expect(asked).toEqual([]);
  });

  it("keeps the exact four-line refusal when the checkout cannot run its own source, for each reason", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, seams } = seamsFor({ builtRoot, onPause: () => undefined });
    const reasons: readonly SourceLaunchError[] = [
      SourceLaunchErrors.noExecve({ version: "v0.0.0" }),
      SourceLaunchErrors.fileMissing({
        code: "NO_TSX_PREFLIGHT",
        path: join(root, "node_modules/tsx/dist/preflight.cjs"),
      }),
      SourceLaunchErrors.fileMissing({ code: "NO_TSX_LOADER", path: join(root, "node_modules/tsx/dist/loader.mjs") }),
      SourceLaunchErrors.fileMissing({ code: "NO_SOURCE_ENTRY", path: join(root, "src/cli/index.ts") }),
    ];

    const guarded = await Promise.all(
      reasons.map((reason) =>
        guardInvocation({ announce, builtRoot, env: {}, sourceLaunch: () => err(reason), waitSeams: seams }),
      ),
    );

    expect(guarded).toEqual(reasons.map(() => ({ disposition: "refuse", lines: STALE_REFUSAL })));
  });

  it("runs an ordinary stale invocation under the open hatch from the build, never the source", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, seams } = seamsFor({ builtRoot, onPause: () => undefined });
    const { asked, sourceLaunch } = launchable();

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_ALLOW_STALE_BUILD: "1" },
      sourceLaunch,
      waitSeams: seams,
    });

    expect(guarded).toEqual({ disposition: "run", lines: hatchLines({ builtRoot, root }) });
    expect(guarded.lines.length).toBe(2);
    expect(asked).toEqual([]);
  });

  it("refuses an ordinary invocation over an unreadable manifest or a vanished checkout, naming no source", async () => {
    const unreadable = builtCheckout();
    writeFileSync(join(unreadable.builtRoot, BUILD_MANIFEST_FILE), "{}");
    const vanished = builtCheckout();
    writeFileSync(
      join(vanished.builtRoot, BUILD_MANIFEST_FILE),
      JSON.stringify({ builtAtIso: new Date(0).toISOString(), root: `${vanished.root}-gone`, stamps: [] }),
    );
    const { asked, sourceLaunch } = launchable();

    const guarded = await Promise.all(
      [unreadable, vanished].map(({ builtRoot }) => {
        const { announce, seams } = seamsFor({ builtRoot, onPause: () => undefined });
        return guardInvocation({ announce, builtRoot, env: {}, sourceLaunch, waitSeams: seams });
      }),
    );

    expect(guarded).toEqual([
      { disposition: "refuse", lines: refusalOver({ detail: unreadableDetail({ builtRoot: unreadable.builtRoot }) }) },
      { disposition: "refuse", lines: refusalOver({ detail: vanishedDetail({ root: `${vanished.root}-gone` }) }) },
    ]);
    expect(asked).toEqual([]);
  });

  it("announces the wait BEFORE its first pause, so a rebuild landing on the announcement is seen", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, events, seams } = seamsFor({
      builtRoot,
      onAnnounce: () => {
        stamp({ builtRoot, root });
      },
      onPause: () => undefined,
    });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded).toEqual({
      disposition: "restart",
      lines: [
        "slopweaver: [stale-build] a rebuild landed 250ms into this console read — restarting on the fresh build.",
      ],
    });
    expect(events).toEqual([CAP_WAITING_LINE, "pause 0"]);
    expect(CAP_WAITING_LINE).toBe(
      "slopweaver: [stale-build] this build is stale; this console read waits up to 30s for a rebuild to land.",
    );
  });

  it("restarts a console child once the rebuild it waited for lands — through the emit's missing manifest", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, events, seams } = seamsFor({
      builtRoot,
      onPause: (index) => {
        if (index === 0) {
          rmSync(join(builtRoot, BUILD_MANIFEST_FILE));
        }
        if (index === 2) {
          stamp({ builtRoot, root });
        }
      },
    });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded).toEqual({
      disposition: "restart",
      lines: [
        "slopweaver: [stale-build] a rebuild landed 750ms into this console read — restarting on the fresh build.",
      ],
    });
    expect(events).toEqual([CAP_WAITING_LINE, "pause 0", "pause 1", "pause 2"]);
  });

  it("refuses a console child at the bound when no rebuild lands, naming the wait above the refusal", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded.disposition).toBe("refuse");
    expect(guarded.lines[0]).toBe(
      "slopweaver: [stale-build] this console read waited 30s for a rebuild, and no fresh build landed.",
    );
    expect(guarded.lines[3]).toBe(
      "To override use the designated escape hatch SLOPWEAVER_ALLOW_STALE_BUILD=1 slopweaver <any verb>.",
    );
    expect(pauses()).toBe(CONSOLE_REBUILD_WAIT_MS / 250);
  });

  it("never takes a manifest naming another directory as fresh, even one that scans empty against empty stamps", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const elsewhere = trackedTempDir({ prefix: "invocation-guard-elsewhere-" });
    const { announce, seams, pauses } = seamsFor({
      builtRoot,
      onPause: (index) => {
        if (index === 0) {
          writeFileSync(
            join(builtRoot, BUILD_MANIFEST_FILE),
            JSON.stringify({ builtAtIso: new Date(0).toISOString(), root: elsewhere, stamps: [] }),
          );
        }
      },
    });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded.disposition).toBe("refuse");
    expect(guarded.lines[0]).toBe(
      "slopweaver: [stale-build] this console read waited 30s for a rebuild, and no fresh build landed.",
    );
    expect(pauses()).toBe(CONSOLE_REBUILD_WAIT_MS / 250);
  });

  it("never takes a manifest repeating a path as fresh, even when its last stamp matches", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, seams, pauses } = seamsFor({
      builtRoot,
      onPause: (index) => {
        if (index === 0) {
          const current = scanSourceStamps({ root });
          const old = { ...current[0]!, size: current[0]!.size - 1 };
          writeFileSync(
            join(builtRoot, BUILD_MANIFEST_FILE),
            JSON.stringify({ builtAtIso: new Date(0).toISOString(), root, stamps: [old, ...current] }),
          );
        }
      },
    });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded.disposition).toBe("refuse");
    expect(pauses()).toBe(CONSOLE_REBUILD_WAIT_MS / 250);
  });

  it("never blocks on a manifest replaced by a FIFO, so the wait still ends at its bound", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const manifestPath = join(builtRoot, BUILD_MANIFEST_FILE);
    const { announce, seams, pauses } = seamsFor({
      builtRoot,
      onPause: (index) => {
        if (index === 0) {
          rmSync(manifestPath);
          execFileSync("mkfifo", [manifestPath]);
        }
      },
    });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded.disposition).toBe("refuse");
    expect(pauses()).toBe(CONSOLE_REBUILD_WAIT_MS / 250);
  });

  it("lets an open hatch run a console child at once — the marker can neither close nor delay it", async () => {
    const { builtRoot, root } = builtCheckout();
    pull({ root });
    const { announce, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_ALLOW_STALE_BUILD: "1", SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded).toEqual({ disposition: "run", lines: hatchLines({ builtRoot, root }) });
    expect(guarded.lines.length).toBe(2);
    expect(pauses()).toBe(0);
  });

  it("never waits out an unreadable manifest, which proves no rebuild in flight", async () => {
    const { builtRoot } = builtCheckout();
    writeFileSync(join(builtRoot, BUILD_MANIFEST_FILE), "{}");
    const { announce, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded).toEqual({ disposition: "refuse", lines: refusalOver({ detail: unreadableDetail({ builtRoot }) }) });
    expect(pauses()).toBe(0);
  });

  it("never waits out a build whose checkout is gone", async () => {
    const { builtRoot, root } = builtCheckout();
    writeFileSync(
      join(builtRoot, BUILD_MANIFEST_FILE),
      JSON.stringify({ builtAtIso: new Date(0).toISOString(), root: `${root}-gone`, stamps: [] }),
    );
    const { announce, seams, pauses } = seamsFor({ builtRoot, onPause: () => undefined });

    const guarded = await guardInvocation({
      announce,
      builtRoot,
      env: { SLOPWEAVER_CONSOLE_CHILD: "1" },
      waitSeams: seams,
    });

    expect(guarded).toEqual({
      disposition: "refuse",
      lines: refusalOver({ detail: vanishedDetail({ root: `${root}-gone` }) }),
    });
    expect(pauses()).toBe(0);
  });
});
