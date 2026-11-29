/**
 * The throwaway checkout both guard test files drive: a REAL git checkout with the real manifest read and judgement
 * (`productionWaitSeams`), only the clock and the pause faked, and the pause where a test plays the rebuild a pull
 * starts.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ok, type Result } from "#lib/result.js";
import type { RebuildWaitSeams } from "../../../builtCli/consoleRebuildWait.js";
import {
  guardInvocation as guardInvocationWith,
  type InvocationGuard,
  productionWaitSeams,
} from "../../../builtCli/invocationGuard.js";
import type { SourceLaunch, SourceLaunchError } from "../../../builtCli/sourceRestart.js";
import { scanSourceStamps } from "../../../builtCli/sourceScan.js";
import { BUILD_MANIFEST_FILE } from "../../../builtCli/staleness.js";
import { JUDGEMENT_NOTE } from "../../../hatch/render.js";
import { gitInTemp } from "../../tempGitRepo.js";

const dirs: string[] = [];

/** An ordinary verb's argv — one no stale build is barred from handing to source. */
const VERB_ARGV = ["node", "dist-cli/cli/index.js", "catalog"] as const;

/**
 * A checkout whose source can always run, recording every root it was asked about.
 *
 * @returns the roots asked about, and the launch seam that records them
 */
export function launchable(): {
  asked: string[];
  sourceLaunch: (options: { root: string }) => Result<SourceLaunch, SourceLaunchError>;
} {
  const asked: string[] = [];
  return {
    asked,
    sourceLaunch: ({ root }) => {
      asked.push(root);
      return ok({ root });
    },
  };
}

/** The guard's own options. */
type GuardOptions = Parameters<typeof guardInvocationWith>[0];

/**
 * The guard from a built tree, with an ordinary verb, a checkout that can run its source and a process that has only
 * just started, unless a case says otherwise.
 *
 * @param options the guard's options, the four defaulted ones optional
 * @returns the guard's disposition and lines
 */
export async function guardInvocation(
  options: Omit<GuardOptions, "argv" | "fromSource" | "processElapsedMs" | "sourceLaunch"> &
    Partial<Pick<GuardOptions, "argv" | "fromSource" | "processElapsedMs" | "sourceLaunch">>,
): Promise<InvocationGuard> {
  return guardInvocationWith({
    argv: VERB_ARGV,
    fromSource: false,
    processElapsedMs: 0,
    sourceLaunch: launchable().sourceLaunch,
    ...options,
  });
}

/**
 * The exact four-line refusal the guard draws over one detail, every line spelled out.
 *
 * @param detail the guard's parenthesised reason
 * @returns the four lines
 */
export function refusalOver({ detail }: { detail: string }): readonly string[] {
  return [
    `slopweaver <any verb> blocked because the built CLI in this checkout no longer describes the source beside it, so a verdict it gives is about code nobody is editing (${detail}).`,
    "Legitimate exceptions may include reproducing a defect that only the older build shows, deliberately and knowing the source has moved; the source tree is mid-rebase and the built CLI is the only working copy of the verb being run.",
    "To override use the designated escape hatch SLOPWEAVER_ALLOW_STALE_BUILD=1 slopweaver <any verb>.",
    JUDGEMENT_NOTE,
  ];
}

/** The exact four-line refusal the test checkout's one-byte edit draws. */
export const STALE_REFUSAL = refusalOver({
  detail: "src/a.ts is 21 bytes, 20 at build time — rebuild with `slopweaver dev build`",
});

/** Remove every checkout minted since the last call: each guard test file runs it after each case. */
export function removeCheckouts(): void {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { force: true, recursive: true });
  }
}

/**
 * A fresh temporary directory, removed by {@link removeCheckouts}.
 *
 * @param prefix the directory name's opening, so a leak names the test that left it
 * @returns the directory
 */
export function trackedTempDir({ prefix }: { prefix: string }): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  dirs.push(dir);
  return dir;
}

/**
 * A throwaway checkout with one tracked source file and a manifest written from it, as `dev build` writes one.
 *
 * @returns the checkout and its built tree
 */
export function builtCheckout(): { root: string; builtRoot: string } {
  const root = trackedTempDir({ prefix: "invocation-guard-" });
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/a.ts"), "export const a = 1;\n");
  gitInTemp({ args: ["init", "-q"], cwd: root });
  gitInTemp({ args: ["add", "-A"], cwd: root });
  const builtRoot = join(root, "dist-cli");
  mkdirSync(builtRoot, { recursive: true });
  stamp({ builtRoot, root });
  return { builtRoot, root };
}

/** Write the manifest from the source as it stands — what a finished rebuild leaves. */
export function stamp({ builtRoot, root }: { builtRoot: string; root: string }): void {
  writeFileSync(
    join(builtRoot, BUILD_MANIFEST_FILE),
    JSON.stringify({ builtAtIso: new Date(0).toISOString(), root, stamps: scanSourceStamps({ root }) }),
  );
}

/**
 * The real read and judgement over a fake clock. `onPause` runs at each pause, given its index — where a test
 * deletes the manifest or re-stamps it, as the emit would. Counts every pause so a test can tell a wait from none,
 * and logs every announced line and pause in order, so a test can pin that the announcement comes first.
 *
 * @param builtRoot the built tree whose manifest the real read reads
 * @param onAnnounce runs after each announced line is logged
 * @param onPause runs at each pause, given its index
 * @returns the announce seam, the event log, the wait seams and a pause counter
 */
export function seamsFor({
  builtRoot,
  onAnnounce = () => undefined,
  onPause,
}: {
  builtRoot: string;
  onAnnounce?: () => void;
  onPause: (index: number) => void;
}): {
  announce: (line: string) => void;
  events: readonly string[];
  seams: RebuildWaitSeams;
  pauses: () => number;
} {
  let now = 0;
  let count = 0;
  const events: string[] = [];
  return {
    announce: (line) => {
      events.push(line);
      onAnnounce();
    },
    events,
    pauses: () => count,
    seams: {
      ...productionWaitSeams({ builtRoot }),
      nowMs: () => now,
      pause: ({ ms }) => {
        events.push(`pause ${String(count)}`);
        onPause(count);
        count += 1;
        now += ms;
        return Promise.resolve();
      },
    },
  };
}

/** Move the source the way a pull does. */
export function pull({ root }: { root: string }): void {
  writeFileSync(join(root, "src/a.ts"), "export const a = 11;\n");
}
