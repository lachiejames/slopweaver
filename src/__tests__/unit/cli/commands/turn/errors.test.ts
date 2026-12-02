/**
 * `TurnCommandErrors` — the typed failures the `turn` verb directory authors, and the lines each one prints.
 */
import { describe, expect, it } from "vitest";

import { TurnCommandErrors, turnCommandErrorLines } from "../../../../../cli/commands/turn/errors.js";
import { ROUND_CLOCK_HEADING } from "../../../../../live/turn/reviewThroughput.js";

const ASK = { channel: "C1", messageTs: "1785000000.000100", threadTs: "1785000000.000100" };
const DISPATCH = '\'["C1","1785000000.000100","1785000000.000100"]\'';

describe("TurnCommandErrors.packetWithoutClock", () => {
  it("names the packet, the missing heading and the reviewer to close", () => {
    const error = TurnCommandErrors.packetWithoutClock({
      packetPath: "/h/packet.md",
      session: { handle: "workspace:9", harness: "cmux" },
    });

    expect(error.code).toBe("PACKET_WITHOUT_CLOCK");
    expect(error.message).toContain(`the packet at /h/packet.md carries no clock block (${ROUND_CLOCK_HEADING})`);
    expect(error.message).toContain("close the reviewer with slopweaver cmux close workspace:9, since");
  });

  it("names the app close for a reviewer the desktop app holds", () => {
    const error = TurnCommandErrors.packetWithoutClock({
      packetPath: "/h/packet.md",
      session: { handle: "app:abc-1", harness: "app" },
    });

    expect(error.message).toContain("close the reviewer with slopweaver cmux close app:abc-1 --harness app, since");
  });
});

describe("TurnCommandErrors", () => {
  it("names every missing input flag on its own line, in the order given", () => {
    const error = TurnCommandErrors.inputsMissing({ flags: ["--brief", "--decision"] });

    expect(error).toEqual({
      code: "INPUTS_MISSING",
      message: "--brief is required; --decision is required",
      reasons: ["--brief is required", "--decision is required"],
    });
    expect(turnCommandErrorLines({ error })).toEqual(["--brief is required", "--decision is required"]);
  });

  it("prints a reviewer's unsent pickup as the four lines that say what to do, releasing its record first", () => {
    const error = TurnCommandErrors.reviewerPickupUnsent({
      askIdentity: ASK,
      cause: "socket closed",
      session: { handle: "workspace:4", harness: "cmux" },
    });

    expect(error.code).toBe("PICKUP_UNSENT");
    expect(turnCommandErrorLines({ error })).toEqual([
      "the reviewer booted and its record is saved, but its pickup line was not delivered: socket closed",
      "read the surface before doing anything else: slopweaver cmux read-screen --workspace workspace:4",
      "if it is genuinely empty, close it with slopweaver cmux close workspace:4, release its record with " +
        `slopweaver turn review --dispatch ${DISPATCH} --close, and run turn review again —`,
      "hand-delivering into a session that failed its own readiness check is not a remedy this verb asks for",
    ]);
  });

  it("points an app reviewer's unsent pickup at the app, never at a cmux screen", () => {
    const error = TurnCommandErrors.reviewerPickupUnsent({
      askIdentity: ASK,
      cause: "the app refused the send",
      session: { handle: "app:abc-1", harness: "app" },
    });

    expect(turnCommandErrorLines({ error })).toEqual([
      "the reviewer booted and its record is saved, but its pickup line was not delivered: the app refused the send",
      "look at app session app:abc-1 in the desktop app before doing anything else",
      "if it is genuinely empty, close it with slopweaver cmux close app:abc-1 --harness app, release its record " +
        `with slopweaver turn review --dispatch ${DISPATCH} --close, and run turn review again —`,
      "hand-delivering into a session that failed its own readiness check is not a remedy this verb asks for",
    ]);
  });

  it("prints a still-open reviewer as three lines: what it is, how to wait, how to release", () => {
    const error = TurnCommandErrors.reviewerStillOpen({
      askIdentity: ASK,
      round: 1,
      session: { handle: "workspace:4", harness: "cmux" },
      verdictKind: "absent",
    });

    expect(error.code).toBe("REVIEWER_STILL_OPEN");
    expect(turnCommandErrorLines({ error })).toEqual([
      "round 1's reviewer workspace workspace:4 is still open on this ask and has not written its own verdict " +
        "(verdict file: absent) — another round now would open a second reviewer beside it",
      `wait for its verdict: slopweaver turn review --dispatch ${DISPATCH} --poll --wait`,
      `or release it once it has stopped: slopweaver turn review --dispatch ${DISPATCH} --close — which releases ` +
        "only on proof it stopped (its own verdict, or its session gone) and refuses otherwise",
    ]);
  });

  it("prints an unreadable record as one line naming its path and why, carrying both", () => {
    const error = TurnCommandErrors.reviewRecordUnreadable({ path: "/h/record.json", reason: "not JSON: eof" });

    expect(error).toEqual({
      code: "REVIEW_RECORD_UNREADABLE",
      message:
        "the review record at /h/record.json is there but cannot be read (not JSON: eof) — it may name a reviewer " +
        "that is still live, so it is not read as no review: inspect it, close any reviewer it names, and move it " +
        "aside before opening a review again",
      path: "/h/record.json",
      reason: "not JSON: eof",
    });
  });

  it("prints a held open lock as one line carrying the lock's own reason", () => {
    const error = TurnCommandErrors.reviewOpenLocked({ cause: "held by pid 42" });

    expect(turnCommandErrorLines({ error })).toEqual([
      "another turn review is opening a reviewer on this ask right now (held by pid 42) — let it finish and poll " +
        "the reviewer it opens, rather than opening a second one",
    ]);
  });

  it("follows a missing review target with the verb's usage", () => {
    const error = TurnCommandErrors.reviewTargetMissing({ mode: "open", usage: "usage: turn review" });

    expect(turnCommandErrorLines({ error })).toEqual([
      "pass --dispatch <id>, or both --brief <file> and --decision <file>",
      "usage: turn review",
    ]);
  });

  it("keeps each contradicting mode flag on its own line after what the wait parser refused", () => {
    const error = TurnCommandErrors.reviewModeRefused({
      pollWithClose: true,
      upstream: ["--timeout must be a whole number of seconds"],
      waitWithoutPoll: true,
    });

    expect(turnCommandErrorLines({ error })).toEqual([
      "--timeout must be a whole number of seconds",
      "--poll and --close are separate acts: reading a verdict never closes a session",
      "--wait only means something with --poll",
    ]);
  });

  it("prints a single-message variant as its one line", () => {
    const error = TurnCommandErrors.dispatchTokenInvalid({ dispatchId: "nope" });

    expect(error).toEqual({
      code: "DISPATCH_TOKEN_INVALID",
      dispatchId: "nope",
      message: '--dispatch "nope" is not a token this build minted',
    });
    expect(turnCommandErrorLines({ error })).toEqual(['--dispatch "nope" is not a token this build minted']);
  });

  it("forwards another module's refusal as the lines it came as", () => {
    const error = TurnCommandErrors.upstreamRefused({ reasons: ["first", "second"] });

    expect(error.message).toBe("first; second");
    expect(turnCommandErrorLines({ error })).toEqual(["first", "second"]);
  });
});
