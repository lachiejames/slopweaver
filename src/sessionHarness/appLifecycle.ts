/**
 * Where an app session is in its life, read off the app's own list: `starting`, `idle`, `running`, `failed`, or
 * `absent` when this run of the app hosts no such session. The app harness's `list` keeps only the reachable states,
 * so its `readAppLifecycle` (`./appHarness.ts`) reads the raw answer, where a failed session is still there to be told
 * apart from one that never was. This file is the pure half.
 *
 * Acts judge a session by it, each on the app's word rather than a screen: a bounded park and `session close-done`
 * close a session only on {@link twoIdleLooks}, and a bot turn's worker liveness reads it too. A spawn's reseat does
 * NOT: it turns on the `closed` and `stopping` this folding hides, so it reads the raw list
 * (`./appContinuation.ts`'s `appReseatDisposition`).
 */
import type { Result } from "#lib/result.js";
import type { AppSessionSnapshot } from "./appProtocol.js";
import type { SessionHarnessError } from "./errors.js";

/** Where one app session is in its life, as one look at the app's list reads it. */
export type AppLifecycle = "starting" | "idle" | "running" | "failed" | "absent";

/**
 * How long apart the two looks of {@link twoIdleLooks} are: long enough that a turn the first look missed starting
 * has reported `running` by the second (the app publishes a state change as it happens), short enough to sit inside
 * one sweep.
 */
const LOOK_GAP_MS = 2_000;

/**
 * One session's lifecycle from one list answer. Pure.
 *
 * `stopping` reads as `running`: work is still ending, so it is neither idle nor gone. `closed` reads as `absent`:
 * the app is done with it, exactly as for a session it never hosted.
 *
 * @param snapshots every session the app listed, every state
 * @param sessionId the app's own id for the session asked about
 * @returns where that session is
 */
export function appLifecycleOf({
  snapshots,
  sessionId,
}: {
  snapshots: readonly AppSessionSnapshot[];
  sessionId: string;
}): AppLifecycle {
  const snapshot = snapshots.find((candidate) => candidate.sessionId === sessionId);
  if (snapshot === undefined) {
    return "absent";
  }
  switch (snapshot.state) {
    case "starting":
    case "idle":
    case "running":
    case "failed":
      return snapshot.state;
    case "stopping":
      return "running";
    case "closed":
      return "absent";
    default: {
      const exhaustive: never = snapshot.state;
      return exhaustive;
    }
  }
}

/**
 * What two looks at one session found: idle both times, something else on either, or a look that could not be read.
 * `seen` is every lifecycle the looks read, in order, so a refusal names what held it.
 */
export type TwoLooks =
  | { readonly kind: "idle" }
  | { readonly kind: "not-idle"; readonly seen: readonly AppLifecycle[] }
  | { readonly kind: "unreadable"; readonly message: string };

/**
 * Look at a session twice, `pause` apart, and call it idle only when both looks read `idle`. One look is not enough: a
 * session between two tool calls can read idle for an instant, and closing it there kills a turn mid-flight. The
 * second look is skipped when the first already says no.
 *
 * @param look one read of the session's lifecycle
 * @param pause the wait between the looks — {@link LOOK_GAP_MS} in production, nothing in a test
 * @returns the verdict
 */
export async function twoIdleLooks({
  look,
  pause,
}: {
  look: () => Promise<Result<AppLifecycle, SessionHarnessError>>;
  pause: () => Promise<void>;
}): Promise<TwoLooks> {
  const first = await look();
  if (first.isErr()) {
    return { kind: "unreadable", message: first.error.message };
  }
  if (first.value !== "idle") {
    return { kind: "not-idle", seen: [first.value] };
  }
  await pause();
  const second = await look();
  if (second.isErr()) {
    return { kind: "unreadable", message: second.error.message };
  }
  if (second.value !== "idle") {
    return { kind: "not-idle", seen: [first.value, second.value] };
  }
  return { kind: "idle" };
}

/**
 * The production pause between two looks.
 *
 * @returns once {@link LOOK_GAP_MS} has passed
 */
export async function pauseBetweenLooks(): Promise<void> {
  await new Promise<void>((resolve) => {
    setTimeout(resolve, LOOK_GAP_MS);
  });
}

/**
 * One line naming what two looks found, for a held park or a kept close.
 *
 * @param looks the verdict that was not `idle`
 * @param handle the session's handle
 * @returns the line
 */
export function twoLooksDetail({
  looks,
  handle,
}: {
  looks: Exclude<TwoLooks, { kind: "idle" }>;
  handle: string;
}): string {
  if (looks.kind === "unreadable") {
    return `${handle} could not be read idle twice: ${looks.message}`;
  }
  return `${handle} read ${looks.seen.join(" then ")}, and only a session idle on two looks is closed`;
}
