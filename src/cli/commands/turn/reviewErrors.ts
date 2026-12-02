/*
 * The `turn review` verb's own failures — its target and mode flags, opening a reviewer, and reading one back —
 * as factories `./errors.ts` spreads into `TurnCommandErrors`, so every caller still raises them by one name.
 *
 * Split out along the verb's seam: each of these names a reviewer, its record or the review command itself, and
 * they share the two command renderers below, which nothing else in the directory needs.
 */
import type { AskIdentity } from "../../../live/ask/identity.js";
import { dispatchIdOf } from "../../../live/turn/dispatch.js";
import { ROUND_CLOCK_HEADING } from "../../../live/turn/reviewThroughput.js";
import { type FreshVisibleSessionRef, sessionWhere } from "../../../live/turn/tier.js";
import { type Listed, listed, type Plain } from "./errorShapes.js";

/** The command that closes a reviewer by hand, on the harness its record names. */
function reviewerCloseCommand({ session }: { session: Pick<FreshVisibleSessionRef, "handle" | "harness"> }): string {
  const harnessFlag = session.harness === "app" ? " --harness app" : "";
  return `slopweaver cmux close ${session.handle}${harnessFlag}`;
}

/**
 * `turn review` addressed by the ask's own dispatch token, quoted because it is a JSON array a shell would glob.
 * Every review answers to that token whichever flag form opened it, which is what `--poll` already prints.
 */
function reviewCommand({ askIdentity, mode }: { askIdentity: AskIdentity; mode: "--poll --wait" | "--close" }): string {
  return `slopweaver turn review --dispatch '${dispatchIdOf({ askIdentity })}' ${mode}`;
}

/** How to raise each review failure — spread into `TurnCommandErrors`, never called by this name. */
export const ReviewCommandErrors = {
  packetWithoutClock: ({
    packetPath,
    session,
  }: {
    packetPath: string;
    session: Pick<FreshVisibleSessionRef, "handle" | "harness">;
  }): Plain<"PACKET_WITHOUT_CLOCK"> & { readonly packetPath: string; readonly workspaceRef: string } => ({
    code: "PACKET_WITHOUT_CLOCK",
    message:
      `the packet at ${packetPath} carries no clock block (${ROUND_CLOCK_HEADING}) — the pickup was NOT sent; ` +
      `close the reviewer with ${reviewerCloseCommand({ session })}, since live/turn/review.ts dropped roundClockLines`,
    packetPath,
    workspaceRef: session.handle,
  }),
  reviewerBootFailed: ({ cause }: { cause: string }): Plain<"REVIEWER_BOOT_FAILED"> => ({
    code: "REVIEWER_BOOT_FAILED",
    message: `the reviewer session could not be opened: ${cause}`,
  }),
  reviewerPickupUnsent: ({
    askIdentity,
    cause,
    session,
  }: {
    askIdentity: AskIdentity;
    cause: string;
    session: Pick<FreshVisibleSessionRef, "handle" | "harness">;
  }): Listed<"PICKUP_UNSENT"> => {
    const look =
      session.harness === "app"
        ? `look at app session ${session.handle} in the desktop app before doing anything else`
        : `read the surface before doing anything else: slopweaver cmux read-screen --workspace ${session.handle}`;
    const reasons = [
      `the reviewer booted and its record is saved, but its pickup line was not delivered: ${cause}`,
      look,
      `if it is genuinely empty, close it with ${reviewerCloseCommand({ session })}, release its record with ` +
        `${reviewCommand({ askIdentity, mode: "--close" })}, and run turn review again —`,
      `hand-delivering into a session that failed its own readiness check is not a remedy this verb asks for`,
    ];
    return listed({ code: "PICKUP_UNSENT", reasons });
  },
  reviewerStillOpen: ({
    askIdentity,
    round,
    session,
    verdictKind,
  }: {
    askIdentity: AskIdentity;
    round: number;
    session: Pick<FreshVisibleSessionRef, "handle" | "harness">;
    verdictKind: "absent" | "invalid" | "superseded";
  }): Listed<"REVIEWER_STILL_OPEN"> => {
    const reasons = [
      `round ${String(round)}'s reviewer ${sessionWhere({ session })} is still open on this ask and has not ` +
        `written its own verdict (verdict file: ${verdictKind}) — another round now would open a second reviewer ` +
        `beside it`,
      `wait for its verdict: ${reviewCommand({ askIdentity, mode: "--poll --wait" })}`,
      `or release it once it has stopped: ${reviewCommand({ askIdentity, mode: "--close" })} — which releases only ` +
        `on proof it stopped (its own verdict, or its session gone) and refuses otherwise`,
    ];
    return listed({ code: "REVIEWER_STILL_OPEN", reasons });
  },
  reviewModeRefused: ({
    pollWithClose,
    upstream,
    waitWithoutPoll,
  }: {
    pollWithClose: boolean;
    upstream: readonly string[];
    waitWithoutPoll: boolean;
  }): Listed<"REVIEW_MODE_REFUSED"> => {
    const reasons = [
      ...upstream,
      ...(pollWithClose ? ["--poll and --close are separate acts: reading a verdict never closes a session"] : []),
      ...(waitWithoutPoll ? ["--wait only means something with --poll"] : []),
    ];
    return listed({ code: "REVIEW_MODE_REFUSED", reasons });
  },
  reviewNotOpen: ({ channel, messageTs }: { channel: string; messageTs: string }): Plain<"REVIEW_NOT_OPEN"> => ({
    code: "REVIEW_NOT_OPEN",
    message: `no review has been opened for ${channel}/${messageTs} — run turn review with --answer first`,
  }),
  reviewOpenLocked: ({ cause }: { cause: string }): Plain<"REVIEW_OPEN_LOCKED"> => ({
    code: "REVIEW_OPEN_LOCKED",
    message:
      `another turn review is opening a reviewer on this ask right now (${cause}) — let it finish and poll the ` +
      "reviewer it opens, rather than opening a second one",
  }),
  reviewRecordUnreadable: ({
    path,
    reason,
  }: {
    path: string;
    reason: string;
  }): Plain<"REVIEW_RECORD_UNREADABLE"> & { readonly path: string; readonly reason: string } => ({
    code: "REVIEW_RECORD_UNREADABLE",
    message:
      `the review record at ${path} is there but cannot be read (${reason}) — it may name a reviewer that is ` +
      "still live, so it is not read as no review: inspect it, close any reviewer it names, and move it aside " +
      "before opening a review again",
    path,
    reason,
  }),
  reviewTargetMissing: ({
    mode,
    usage,
  }: {
    mode: "poll" | "open";
    usage: string;
  }): Plain<"REVIEW_TARGET_MISSING"> & { readonly usage: string } => ({
    code: "REVIEW_TARGET_MISSING",
    message:
      mode === "poll"
        ? "--poll and --close need --dispatch <id> or --brief <file> to say which review"
        : "pass --dispatch <id>, or both --brief <file> and --decision <file>",
    usage,
  }),
} as const;
