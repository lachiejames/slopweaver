/*
 * The follow reader over a plain fake child: a character and a newline split across reads, a line past the bound
 * (finished, and still arriving), a stderr flood, every way the child ends, and settling once.
 */
import type { Result } from "neverthrow";
import { describe, expect, it } from "vitest";

import {
  FOLLOW_LINE_MAX_CHARS,
  FOLLOW_STDERR_TAIL_CHARS,
  type FollowChild,
  type FollowError,
  type FollowExit,
  followArgvOf,
  readFollowChild,
} from "../../lib/spawnFollowVerb";

/** A fake child: the reader's listeners, captured so a test can drive them, and a count of kills. */
function fakeChild(): {
  readonly child: FollowChild;
  readonly stdout: (text: Buffer) => void;
  readonly stderr: (text: Buffer) => void;
  readonly close: (exit: FollowExit) => void;
  readonly fail: (cause: Error) => void;
  readonly kills: () => number;
} {
  let stdout: (chunk: Buffer) => void = () => undefined;
  let stderr: (chunk: Buffer) => void = () => undefined;
  let close: (exit: FollowExit) => void = () => undefined;
  let fail: (cause: Error) => void = () => undefined;
  let kills = 0;
  return {
    child: {
      kill: () => {
        kills += 1;
      },
      onClose: (listener) => {
        close = listener;
      },
      onError: (listener) => {
        fail = listener;
      },
      onStderr: (listener) => {
        stderr = listener;
      },
      onStdout: (listener) => {
        stdout = listener;
      },
    },
    close: (exit) => {
      close(exit);
    },
    fail: (cause) => {
      fail(cause);
    },
    kills: () => kills,
    stderr: (chunk) => {
      stderr(chunk);
    },
    stdout: (chunk) => {
      stdout(chunk);
    },
  };
}

/** Start the reader on a fresh fake, recording every line and ending. */
function started(): ReturnType<typeof fakeChild> & {
  readonly lines: string[];
  readonly ends: Result<void, FollowError>[];
  readonly kill: () => void;
} {
  const fake = fakeChild();
  const lines: string[] = [];
  const ends: Result<void, FollowError>[] = [];
  const handle = readFollowChild({
    child: fake.child,
    onEnd: (outcome) => {
      ends.push(outcome);
    },
    onLine: (line) => {
      lines.push(line);
    },
  });
  return { ...fake, ends, kill: handle.kill, lines };
}

describe("followArgvOf", () => {
  it("names the card, the app harness and the cursor", () => {
    expect(followArgvOf({ after: 7, handle: "app:abc" })).toEqual([
      "cmux",
      "follow",
      "app:abc",
      "--harness",
      "app",
      "--after",
      "7",
    ]);
  });
});

describe("readFollowChild", () => {
  it("joins a character split across two reads, and a line split at its newline", () => {
    const run = started();
    const bytes = Buffer.from("é", "utf8");
    run.stdout(Buffer.concat([Buffer.from("caf"), bytes.subarray(0, 1)]));
    run.stdout(Buffer.concat([bytes.subarray(1), Buffer.from("\nsecond")]));
    run.stdout(Buffer.from("\n\n  \nthird\n"));
    expect(run.lines).toEqual(["café", "second", "third"]);
  });

  it("settles ok once when the card closes and the child exits 0", () => {
    const run = started();
    run.close({ code: 0, signal: null });
    run.close({ code: 1, signal: null });
    expect([run.ends.length, run.ends[0].isOk(), run.kills()]).toEqual([1, true, 0]);
  });

  it("names the exit and the last of stderr when the child exits otherwise", () => {
    const run = started();
    run.stderr(Buffer.from("warming\ncmux follow: no session is held under app:abc\n"));
    run.close({ code: 1, signal: null });
    expect(run.ends[0]._unsafeUnwrapErr()).toEqual({
      code: "FOLLOW_EXITED",
      message: "cmux follow exited 1: warming · cmux follow: no session is held under app:abc",
    });
  });

  it("names a signal that killed it, with nothing on stderr", () => {
    const run = started();
    run.close({ code: null, signal: "SIGTERM" });
    expect(run.ends[0]._unsafeUnwrapErr().message).toBe("cmux follow was killed by SIGTERM");
  });

  it("keeps only the stderr tail through a flood", () => {
    const run = started();
    run.stderr(Buffer.from("x".repeat(FOLLOW_STDERR_TAIL_CHARS * 3)));
    run.stderr(Buffer.from("\nlast words"));
    run.close({ code: 2, signal: null });
    expect(run.ends[0]._unsafeUnwrapErr().message).toBe(
      `cmux follow exited 2: ${"x".repeat(FOLLOW_STDERR_TAIL_CHARS - "\nlast words".length)} · last words`,
    );
  });

  it("kills and refuses a finished line past the bound, and reads nothing after it", () => {
    const run = started();
    run.stdout(Buffer.from(`ok\n${"y".repeat(FOLLOW_LINE_MAX_CHARS + 1)}\nlater\n`));
    run.close({ code: 0, signal: null });
    expect([run.lines, run.kills(), run.ends.length, run.ends[0]._unsafeUnwrapErr().code]).toEqual([
      ["ok"],
      1,
      1,
      "FOLLOW_LINE_TOO_LONG",
    ]);
  });

  it("kills and refuses a line still arriving once it passes the bound", () => {
    const run = started();
    run.stdout(Buffer.from("z".repeat(FOLLOW_LINE_MAX_CHARS)));
    expect(run.ends.length).toBe(0);
    run.stdout(Buffer.from("z"));
    expect([run.kills(), run.ends[0]._unsafeUnwrapErr().message]).toEqual([
      1,
      `cmux follow printed a line past ${String(FOLLOW_LINE_MAX_CHARS)} characters, so it was stopped`,
    ]);
  });

  it("settles ok on its own kill, once, and ignores the exit the kill causes", () => {
    const run = started();
    run.kill();
    run.kill();
    run.close({ code: null, signal: "SIGKILL" });
    run.stdout(Buffer.from("late\n"));
    expect([run.kills(), run.ends.length, run.ends[0].isOk(), run.lines]).toEqual([1, 1, true, []]);
  });

  it("names a launch failure and kills what may have started", () => {
    const run = started();
    run.fail(new Error("spawn EACCES"));
    expect([run.kills(), run.ends[0]._unsafeUnwrapErr()]).toEqual([
      1,
      { code: "FOLLOW_LAUNCH_FAILED", message: "cmux follow could not be launched: spawn EACCES" },
    ]);
  });
});
