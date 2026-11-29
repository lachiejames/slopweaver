/**
 * The pull-request reads a single-pull-request `slopweaver github lap` fake answers: none in a native stack the
 * first time, as the preflight reads it, then whatever the scenario scripts for every read after, the fresh one a
 * refused landing makes included. Split from `./lapRunFixture.ts` so that file stays under the file-size ratchet.
 */

import { errAsync, ResultAsync } from "neverthrow";

import type { IngestError } from "../lib/ingestError.js";
import type { MergeQueueStackMembership } from "../live/github/mergeQueue.js";
import type { AdminMergePr } from "../outbound/github/adminMerge.js";
import type { GithubLapApi } from "../outbound/github/lapApi.js";

/** The base tip every fake lap starts over; `./lapRunFixture.ts` re-exports it. */
export const BASE = "4cf8df588ae4aaaaaaaaaaaaaaaaaaaaaaaaaaaa";
/** The head every fake lap tests; `./lapRunFixture.ts` re-exports it. */
export const HEAD = "777de6d8be0fbbbbbbbbbbbbbbbbbbbbbbbbbbbb";

/**
 * What every pull-request read AFTER the preflight's first one answers: in a native stack (one opened during the
 * lap, since the first read always shows none), in none, or a failed read.
 */
export type ScriptedLandingRead = Pick<AdminMergePr, "stack" | "stackQueue"> | { readonly error: IngestError };

/** A native stack the lapped pull request joined at the bottom while the lap ran. */
export const OPENED_MID_LAP: MergeQueueStackMembership = { baseRefName: "main", number: 9, position: 1, size: 2 };

/** The pull request as the fake reads it, its native-stack membership and that stack's queue as given. */
function prRead({ stack, stackQueue }: Pick<AdminMergePr, "stack" | "stackQueue">): AdminMergePr {
  return {
    baseRef: "main",
    baseSha: BASE,
    body: "",
    draft: false,
    headRef: "a-branch",
    headSha: HEAD,
    number: 7,
    stack,
    stackQueue,
    state: "open",
    title: "t",
    url: "https://github.com/o/r/pull/7",
  };
}

/**
 * A pull-request read answering no stack the first time, as the preflight read it, then `landingRead` each time
 * after.
 *
 * @param landingRead what every read after the first answers
 * @returns the fake read
 */
export function scriptedPrReads({ landingRead }: { landingRead: ScriptedLandingRead }): GithubLapApi["read"] {
  let reads = 0;
  return () => {
    reads += 1;
    if (reads === 1) {
      return ResultAsync.fromSafePromise(Promise.resolve(prRead({ stack: undefined, stackQueue: undefined })));
    }
    if ("error" in landingRead) {
      return errAsync(landingRead.error);
    }
    return ResultAsync.fromSafePromise(Promise.resolve(prRead(landingRead)));
  };
}
