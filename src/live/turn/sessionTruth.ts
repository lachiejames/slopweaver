/**
 * Whether a recorded fresh session still holds a live host — asked of the harness that opened it, by the id its
 * record carries, never inferred from a screen.
 *
 * Three answers, one per harness: cmux reads the workspace's process tree (`../../cmux/liveness.ts`), the app reads
 * its session's lifecycle off its own list (`../../sessionHarness/appHarness.ts`'s `readAppLifecycle`). Both reduce
 * to the same {@link VisibleSessionTruth}, so `turn dispatch`, its poll and its sweep judge a worker the same way
 * whichever harness it is on.
 *
 * `unknown` is never a failure. A cmux socket that will not answer, or an app that is not running its socket, is a
 * broken ORACLE, and calling a dispatch phantom over one would trade a rare false green for a common false red.
 */
import type { PhantomReason, WorkspaceLiveness } from "../../cmux/liveness.js";
import type { Result } from "../../lib/result.js";
import type { AppLifecycle } from "../../sessionHarness/appLifecycle.js";
import type { SessionHarnessError } from "../../sessionHarness/errors.js";
import type { FreshVisibleSessionRef } from "./tier.js";

/**
 * What the recorded session's harness says about it, right now. A phantom says WHICH absence it is in cmux's two
 * words, because a reviewer's release turns on it: a session whose host exited still stands and is closed, one that
 * is gone has nothing left to close (`./reviewPoll.ts`'s `reviewerClosure`). The app's `failed` is the first, its
 * `absent` the second.
 */
export type VisibleSessionTruth =
  | { readonly kind: "alive" }
  | { readonly kind: "phantom"; readonly reason: string; readonly why: PhantomReason }
  | { readonly kind: "unknown"; readonly reason: string };

/** Reading one recorded session's truth — injected, so every consumer is testable with a plain fake. */
export type VisibleSessionTruthCheck = (options: {
  readonly session: FreshVisibleSessionRef;
}) => Promise<VisibleSessionTruth>;

/**
 * cmux's liveness verdict on a workspace as the host-neutral truth, its reason kept word for word.
 *
 * @param liveness what cmux said about the recorded workspace
 * @returns the same verdict, harness-neutral
 */
export function truthOfWorkspaceLiveness({ liveness }: { liveness: WorkspaceLiveness }): VisibleSessionTruth {
  switch (liveness.kind) {
    case "alive":
      return { kind: "alive" };
    case "phantom":
      return { kind: "phantom", reason: liveness.reason, why: liveness.why };
    case "unknown":
      return { kind: "unknown", reason: liveness.reason };
    default: {
      const unhandled: never = liveness;
      throw new Error(`unhandled workspace liveness ${String(unhandled)}`);
    }
  }
}

/**
 * The app's read of one session's lifecycle as the host-neutral truth: `starting`, `idle` and `running` hold a
 * session; `failed` and `absent` (a session this run of the app never hosted, or one since closed) do not; an app
 * that could not be read says nothing either way.
 *
 * @param lifecycle what the app answered for the session, or why it could not be read
 * @param handle the session's handle, named in the reason
 * @returns the truth
 */
export function truthOfAppLifecycle({
  lifecycle,
  handle,
}: {
  lifecycle: Result<AppLifecycle, SessionHarnessError>;
  handle: string;
}): VisibleSessionTruth {
  if (lifecycle.isErr()) {
    return { kind: "unknown", reason: `the desktop app could not be read for ${handle}: ${lifecycle.error.message}` };
  }
  switch (lifecycle.value) {
    case "starting":
    case "idle":
    case "running":
      return { kind: "alive" };
    case "failed":
      return { kind: "phantom", reason: `the desktop app reports app session ${handle} failed`, why: "host-exited" };
    case "absent":
      return { kind: "phantom", reason: `the desktop app holds no session ${handle}`, why: "workspace-gone" };
    default: {
      const unhandled: never = lifecycle.value;
      throw new Error(`unhandled app lifecycle ${String(unhandled)}`);
    }
  }
}
