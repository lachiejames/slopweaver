/**
 * The one `slopweaver` verb the console reads line by line as it runs: `cmux follow`, the Claude Messenger card's
 * answer streaming back (`./claudeTypedConversation.ts`). `./spawnVerb.ts` collects a verb's stdout whole at exit,
 * which a follow never reaches while the card is open, so this is its streaming sibling — the same launch exactly:
 *
 * - the SERVING checkout's `bin/slopweaver` (`./slopweaverBin.ts`), never a name off the inherited `PATH`;
 * - an argv array, no shell, no `exec`, no `fork`;
 * - `consoleChildEnv`, so the child is quiet, pinned to that checkout, marked a console child and told its bound;
 * - pipes on all three streams, nothing detached: it is killed when the page's conversation ends, when the card
 *   closes, when a line breaks its bound, and with the server.
 *
 * Rule 2: this reads a card the desktop app hosts in plain view, and starts no model. Every bound is the reader's:
 * stdout is decoded once per stream so a character split across two reads arrives whole, a line past
 * {@link FOLLOW_LINE_MAX_CHARS} kills the child rather than growing without end, and stderr keeps a rolling
 * {@link FOLLOW_STDERR_TAIL_CHARS} tail.
 */
import { spawn } from "node:child_process";
import { StringDecoder } from "node:string_decoder";

import { err, ok, type Result } from "neverthrow";

import { CLAUDE_TURN_TEXT_MAX_CHARS } from "./claudeConversationWire";
import { consoleChildEnv } from "./launcherQuiet";
import { slopweaverBin } from "./slopweaverBin";

/**
 * The longest line a follow may print: a `turn-started` event carries the owner's whole message, up to
 * {@link CLAUDE_TURN_TEXT_MAX_CHARS}, JSON escaping widens a character to at most six, and the event's other fields
 * need room besides.
 */
export const FOLLOW_LINE_MAX_CHARS = CLAUDE_TURN_TEXT_MAX_CHARS * 6 + 1024;

/** How much of the follow's stderr is kept to name a failure by. */
export const FOLLOW_STDERR_TAIL_CHARS = 8 * 1024;

/** Why a follow ended other than by the card closing or by its own handle. */
export type FollowError =
  | { readonly code: "FOLLOW_UNRESOLVED"; readonly message: string }
  | { readonly code: "FOLLOW_LAUNCH_FAILED"; readonly message: string }
  | { readonly code: "FOLLOW_LINE_TOO_LONG"; readonly message: string }
  | { readonly code: "FOLLOW_EXITED"; readonly message: string };

/** The one place each {@link FollowError} is built. */
export const FollowErrors = {
  exited: ({ code, signal, stderr }: { code: number | null; signal: string | null; stderr: string }): FollowError => {
    const tail = stderr.trim().split("\n").slice(-3).join(" · ");
    let how = `exited ${String(code)}`;
    if (code === null) {
      how = `was killed by ${String(signal)}`;
    }
    let said = "";
    if (tail !== "") {
      said = `: ${tail}`;
    }
    return { code: "FOLLOW_EXITED", message: `cmux follow ${how}${said}` };
  },
  launchFailed: ({ cause }: { cause: string }): FollowError => ({
    code: "FOLLOW_LAUNCH_FAILED",
    message: `cmux follow could not be launched: ${cause}`,
  }),
  lineTooLong: (): FollowError => ({
    code: "FOLLOW_LINE_TOO_LONG",
    message: `cmux follow printed a line past ${String(FOLLOW_LINE_MAX_CHARS)} characters, so it was stopped`,
  }),
  unresolved: ({ searched }: { searched: readonly string[] }): FollowError => ({
    code: "FOLLOW_UNRESOLVED",
    message: `no \`bin/slopweaver\` in the checkout serving this page; looked in ${searched.join(", ")}`,
  }),
} as const;

/** How the child exited. */
export interface FollowExit {
  readonly code: number | null;
  readonly signal: string | null;
}

/** The child as the reader sees it: the real child behind four listeners and a kill, or a plain fake in a test. */
export interface FollowChild {
  readonly onStdout: (listener: (chunk: Buffer) => void) => void;
  readonly onStderr: (listener: (chunk: Buffer) => void) => void;
  readonly onClose: (listener: (exit: FollowExit) => void) => void;
  readonly onError: (listener: (cause: Error) => void) => void;
  readonly kill: () => void;
}

/** A running follow: killing it settles it `ok`, once. */
export interface FollowHandle {
  readonly kill: () => void;
}

/**
 * Read a follow child line by line until it ends, settling once: `ok` when it exited 0 (the card closed) or its
 * handle killed it, else the failure. A line past {@link FOLLOW_LINE_MAX_CHARS}, finished or still arriving, kills
 * the child and settles {@link FollowErrors.lineTooLong}.
 *
 * @param child the child, or a fake standing in for it
 * @param onLine told each complete non-blank line, without its newline
 * @param onEnd told once how it ended
 * @returns the handle that kills it
 */
export function readFollowChild({
  child,
  onLine,
  onEnd,
}: {
  child: FollowChild;
  onLine: (line: string) => void;
  onEnd: (outcome: Result<void, FollowError>) => void;
}): FollowHandle {
  const stdoutDecoder = new StringDecoder("utf8");
  const stderrDecoder = new StringDecoder("utf8");
  let pending = "";
  let stderr = "";
  let done = false;
  const finish = ({ outcome, killing }: { outcome: Result<void, FollowError>; killing: boolean }): void => {
    if (done) {
      return;
    }
    done = true;
    if (killing) {
      child.kill();
    }
    onEnd(outcome);
  };
  // Read through a call, since a line's listener may kill the follow (the card's `closed`) mid-chunk.
  const isDone = (): boolean => done;
  child.onStdout((chunk) => {
    if (done) {
      return;
    }
    pending += stdoutDecoder.write(chunk);
    let newline = pending.indexOf("\n");
    while (newline !== -1) {
      const line = pending.slice(0, newline);
      pending = pending.slice(newline + 1);
      if (line.length > FOLLOW_LINE_MAX_CHARS) {
        finish({ killing: true, outcome: err(FollowErrors.lineTooLong()) });
        return;
      }
      if (line.trim() !== "") {
        onLine(line);
        if (isDone()) {
          return;
        }
      }
      newline = pending.indexOf("\n");
    }
    if (pending.length > FOLLOW_LINE_MAX_CHARS) {
      finish({ killing: true, outcome: err(FollowErrors.lineTooLong()) });
    }
  });
  child.onStderr((chunk) => {
    stderr = (stderr + stderrDecoder.write(chunk)).slice(-FOLLOW_STDERR_TAIL_CHARS);
  });
  child.onError((cause) => {
    finish({ killing: true, outcome: err(FollowErrors.launchFailed({ cause: cause.message })) });
  });
  child.onClose(({ code, signal }) => {
    if (code === 0) {
      finish({ killing: false, outcome: ok(undefined) });
      return;
    }
    finish({ killing: false, outcome: err(FollowErrors.exited({ code, signal, stderr })) });
  });
  return {
    kill: () => {
      finish({ killing: true, outcome: ok(undefined) });
    },
  };
}

/**
 * The follow's argv after `slopweaver`, exactly.
 *
 * @param handle the card's app handle
 * @param after the last `seq` already read
 * @returns the argv
 */
export function followArgvOf({ handle, after }: { handle: string; after: number }): readonly string[] {
  return ["cmux", "follow", handle, "--harness", "app", "--after", String(after)];
}

/**
 * Start `slopweaver cmux follow` on a card and read it line by line.
 *
 * @param handle the card's app handle, as `talk messenger` printed it
 * @param after the last `seq` already read
 * @param boundMs the longest the child is told it may run; the conversation ends it by then
 * @param onLine told each complete non-blank line
 * @param onEnd told once how it ended
 * @returns the handle that kills it
 */
export function spawnFollowVerb({
  handle,
  after,
  boundMs,
  onLine,
  onEnd,
}: {
  handle: string;
  after: number;
  boundMs: number;
  onLine: (line: string) => void;
  onEnd: (outcome: Result<void, FollowError>) => void;
}): FollowHandle {
  const resolved = slopweaverBin();
  if (!resolved.found) {
    onEnd(err(FollowErrors.unresolved({ searched: resolved.searched })));
    return { kill: () => undefined };
  }
  const argv = followArgvOf({ after, handle });
  const child = spawn(resolved.bin, [...argv], {
    env: consoleChildEnv({ boundMs, env: process.env, root: resolved.root }),
    stdio: "pipe",
  });
  // Nothing is sent on stdin; closed at once, and a pipe the child shut first is not allowed to throw.
  child.stdin.on("error", () => undefined);
  child.stdin.end();
  return readFollowChild({
    child: {
      // SIGTERM, not SIGKILL: under tsx the launcher's process is a wrapper that relays SIGTERM to the node child
      // running the verb, and a SIGKILL would end the wrapper alone and leave that child following the card. Our
      // read ends are closed too, so a child that outlived the signal dies on its next write rather than following on.
      kill: () => {
        child.kill("SIGTERM");
        child.stdout.destroy();
        child.stderr.destroy();
      },
      onClose: (listener) => {
        child.on("close", (code, signal) => {
          listener({ code, signal });
        });
      },
      onError: (listener) => {
        child.on("error", listener);
      },
      onStderr: (listener) => {
        child.stderr.on("data", listener);
      },
      onStdout: (listener) => {
        child.stdout.on("data", listener);
      },
    },
    onEnd,
    onLine,
  });
}
