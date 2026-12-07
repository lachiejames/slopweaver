/**
 * `system.top` for one workspace, read again while cmux calls an empty sample incomplete: the client's two process
 * reads (`processTree`, `workspaceTop`) over one socket call, split from `./client.ts` so the re-read and its pause
 * have one home. The parsing is pure and lives in `./processTree.ts`; this module owns only the extra calls.
 */
import { err, type Result } from "../lib/result.js";
import type { CmuxClient } from "./client.js";
import type { CmuxError } from "./errors.js";
import { incompleteEmptySample, parseProcessTrees, parseWorkspaceTop } from "./processTree.js";
import type { CmuxCall } from "./workspaceAddresses.js";

/** One of the two readings of a `system.top` reply for one workspace. */
type WorkspaceTopParser<T> = (options: { value: unknown; workspaceId: string | undefined }) => Result<T, CmuxError>;

/**
 * How many `system.top` reads one workspace read may take while cmux keeps calling an empty sample incomplete, and the
 * pause before each read after the first. MEASURED: an incomplete sample is BLANK — every workspace's surfaces report
 * no process and no tty pid, `enumeration_missing_process_count` reads 0, and each surface still carries its `tty` —
 * and a blank episode lasts from about 1 second to past 15 under fleet load. Over 1500 reads of the pinned chair's tab
 * 400ms apart, 32 first reads were blank; the second read recovered 6, the third 13, and 13 stayed refused. So these
 * reads roughly halve the refusals rather than end them; only a read on a path that would have failed pays the pause.
 * Repro: `SLOPWEAVER_ALLOW_RAW=1 cmux rpc system.top '{"include_processes":true}'` in a paced loop, reading `sample`.
 */
const TOP_READS = 3;
const TOP_REREAD_PAUSE_MS = 250;

/** A pause before the next `system.top` read; a test passes one that resolves at once. */
export type TopRereadPause = () => Promise<void>;

/**
 * The production pause: {@link TOP_REREAD_PAUSE_MS} of wall clock.
 *
 * @returns a promise that resolves once the pause has passed
 */
export const wallClockPause: TopRereadPause = () =>
  new Promise((resolve) => {
    setTimeout(resolve, TOP_REREAD_PAUSE_MS);
  });

/**
 * `system.top` for one workspace, read again while the reply is refused AND says its own process enumeration was
 * incomplete: an empty tab in such a sample may be a running one, so the parser refuses it, and cmux is given up to
 * {@link TOP_READS} reads in all, paused apart, to replace the sample. The last read's result is final, refusal
 * included; a failed call, any other refusal, and an incomplete sample that still reports a pid end the read at once.
 *
 * @param call the socket call
 * @param parse which reading of the reply to return
 * @param pause what runs before each read after the first
 * @param workspaceId the workspace to read
 * @returns the reading, or the call's or the final reply's error
 */
async function readWorkspaceTopThrough<T>({
  call,
  parse,
  pause,
  workspaceId,
}: {
  call: CmuxCall;
  parse: WorkspaceTopParser<T>;
  pause: TopRereadPause;
  workspaceId: string;
}): Promise<Result<T, CmuxError>> {
  const params = { include_processes: true, workspace_id: workspaceId };
  for (let read = 1; ; read += 1) {
    const replied = await call({ method: "system.top", params });
    if (replied.isErr()) {
      return err(replied.error);
    }
    const parsed = parse({ value: replied.value, workspaceId });
    if (parsed.isOk() || read >= TOP_READS || !incompleteEmptySample({ value: replied.value, workspaceId })) {
      return parsed;
    }
    await pause();
  }
}

/**
 * `system.top` for one workspace, read as the attributed trees alone and as those trees plus the unattributed tty pids.
 *
 * @param call the socket call
 * @param pause what runs between reads of an empty, incomplete sample
 * @returns the client's two process reads
 */
export function workspaceTopOver({
  call,
  pause,
}: {
  call: CmuxCall;
  pause: TopRereadPause;
}): Pick<CmuxClient, "processTree" | "workspaceTop"> {
  return {
    processTree: ({ workspaceId }) => readWorkspaceTopThrough({ call, parse: parseProcessTrees, pause, workspaceId }),
    workspaceTop: ({ workspaceId }) => readWorkspaceTopThrough({ call, parse: parseWorkspaceTop, pause, workspaceId }),
  };
}
