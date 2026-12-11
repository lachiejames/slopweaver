/**
 * `slopweaver talk courier` — the pinned chair's typist for the quiet batch (`../../../talk/chairWake.ts`): every few
 * seconds it asks whether the owner has been quiet two minutes with anything unread or held, and types the ONE line naming all
 * of it — the stretches they spoke and the relays the voice registered and holds for it (`../../../talk/relayCourier.ts`).
 * The chair starts `--follow` as a background task at boot (`skills/supervisor/SKILL.md`), and a sweep pass runs
 * `--once` as the backstop. It is no model and no daemon: it lives inside the chair's own visible session and stops
 * with it.
 *
 * It is also the typist a console started outside cmux has (`../../../talk/relayCourierStore.ts` is why): cmux refuses
 * that console's own `talk wake-chair`, and the courier, inside the chair, is never refused that way.
 *
 * It runs only in the recorded chair (`./courierAdmission.ts`), the session the supervisor pin record names
 * (`../../../supervisor/authority.ts`). For a chair cmux hosts, this process's own visible session
 * (`CLAUDE_CODE_SESSION_ID` or `CODEX_THREAD_ID`) must be the recorded one, and `CMUX_WORKSPACE_ID`, which cmux exports
 * into every surface it opens, must be the record's workspace, the one its deliveries are typed into; cmux's pin flag
 * is display and is not asked. `system.identify` is not that check — it answers for the FOCUSED tab, not the caller
 * (`../../../cmux/client.ts`). No record, or one that will not read, is undecided. For a chair the desktop app
 * hosts, this process's app session claim must name the pinned app session and the app must vouch for it — and then it
 * is the ONLY typist that chair has: every relay for it is held for this batch, and each line reaches it through the
 * guarded app harness, delivered `later` (`./wakeChairRun.ts`'s `chairDeliverer`). The hook refuses the verb from every
 * other session as well (`../../../admit/cmuxSendSupervisorGuard.ts`).
 */

import { handRegisterPort } from "../../../hand/registerStore.js";
import { drainStdio } from "../../../lib/drainStdio.js";
import { logger } from "../../../lib/logger.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { safeJsonStringify } from "../../../lib/safeJson.js";
import { planRegisterPort } from "../../../plans/port.js";
import { APP_SOCKET_ROOT, socketAppTransport } from "../../../sessionHarness/appSocketTransport.js";
import { readSupervisorPinDisposition, type SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { isSupervisorSession } from "../../../supervisor/authority.js";
import { detectSupervisorSession, supervisorSessionLabel } from "../../../supervisor/session.js";
import { bootRefusalClaimPort } from "../../../talk/bootRefusalClaimStore.js";
import { bootRefusalWakeReportLine, wakeChairForBootRefusal } from "../../../talk/bootRefusalWakeShell.js";
import { chairHostOf } from "../../../talk/chairHost.js";
import { type ChairWakeReport, wakeChair } from "../../../talk/chairWakeShell.js";
import { recoversAtStart, reexecStampOf } from "../../../talk/courierFreshness.js";
import { type CourierOutcome, type CourierRecovery, recoverCourier } from "../../../talk/relayCourier.js";
import { processStartOf } from "../../../talk/relayLease.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { talkHomeOf } from "./args.js";
import { admitCourier, type CourierAdmission, chairAdmission } from "./courierAdmission.js";
import { parseCourierArgs } from "./courierArgs.js";
import { courierFollower, processCourierFollowerDeps } from "./courierReexec.js";
import { TALK_COURIER_USAGE } from "./usage.js";
import { chairDeliverer } from "./wakeChairRun.js";

/** How many argv entries precede the verb's own flags: `[node, bin, "talk", "courier", ...]`. */
const VERB_ARG_OFFSET = 4;

/**
 * How often the follower asks whether a quiet batch is due. Each pass proves every call file's bytes before the
 * cursor are what was read and reads what lies past it, plus the held relays — a finished call's proof is kept
 * in-process while its stat does not move (`../../../talk/unreadPrefixCache.ts`), so a pass re-hashes only the call
 * still growing — so not every few hundred milliseconds; against the two-minute quiet it is the batch's whole added
 * latency.
 *
 * @internal
 */
export const COURIER_WAKE_EVERY_MS = 5_000;

/**
 * One line for one request: carried on a batch line, or dropped as no held relay.
 *
 * @internal
 * @param outcome what became of one request
 * @returns the line
 */
export function courierOutcomeLine({ outcome }: { outcome: CourierOutcome }): string {
  return `talk courier: ${outcome.turnId} ${outcome.kind} — ${outcome.detail}`;
}

/**
 * What the courier prints for one batch pass: every request dropped, then — only when a batch was typed — its
 * delivery, then every relay it carried and every one it could not record. A pass that typed nothing prints only what
 * it dropped, so a follower's routine `holding` or `coalesced` pass is silent — bar a last-wake record it could not
 * read, said first on every pass until a wake writes over it.
 *
 * @internal
 * @param report what the pass did
 * @returns the lines, none when nothing was typed or dropped and the record read
 */
export function courierWakeLines({ report }: { report: ChairWakeReport }): readonly string[] {
  const unreadable =
    report.unreadable === undefined ? [] : [`talk courier: the last wake was read as none — ${report.unreadable}`];
  const dropped = [...unreadable, ...report.dropped.map((outcome) => courierOutcomeLine({ outcome }))];
  const { outcome } = report;
  if (outcome.kind !== "woke") {
    return dropped;
  }
  const unrecorded = outcome.unrecorded === undefined ? "" : ` (not recorded: ${outcome.unrecorded})`;
  return [
    ...dropped,
    `talk courier: quiet batch ${outcome.delivery.kind} — ${outcome.delivery.detail}${unrecorded}`,
    ...outcome.carried.map((carried) => courierOutcomeLine({ outcome: carried })),
    ...outcome.unsettled.map((why) => `talk courier: a relay stays held for the next batch — ${why}`),
  ];
}

/**
 * One line for one recovery.
 *
 * @internal
 * @param recovery what recovery did with one request a stopped courier left
 * @returns the line
 */
export function courierRecoveryLine({ recovery }: { recovery: CourierRecovery }): string {
  if (recovery.kind === "requeued") {
    return `talk courier: ${recovery.turnId} requeued — a stopped courier took it and never claimed its delivery`;
  }
  return `talk courier: ${recovery.turnId} left untyped — a stopped courier had claimed its delivery, which may be a line already pasted; the row is on the board`;
}

/** One batch pass as the chair's courier. */
async function batchPass({ home }: { home: string }): Promise<Result<ChairWakeReport, string>> {
  const woke = await wakeChair({
    deliver: chairDeliverer({ home, via: "courier" }),
    dryRun: false,
    home,
    lock: { pid: process.pid, startOf: (pid) => processStartOf({ pid }) },
    nowIso: () => new Date().toISOString(),
  });
  return woke.mapErr((error) => `could not tell whether a quiet batch is due: ${error.message}`);
}

/**
 * Whether this process is the courier of a chair cmux hosts, off the supervisor pin record and this process's own
 * environment — no cmux call: the record names the chair, and cmux's pin flag is display.
 *
 * @internal
 * @param disposition the strict pin record, read once per admission attempt
 * @param env this process's environment: its cmux workspace id and its own visible session
 * @returns admitted only when this process's session is the recorded one, inside the record's workspace; undecided for
 *   no record or one that will not read; else refused
 */
export function cmuxCourierAdmission({
  disposition,
  env,
}: {
  disposition: SupervisorPinDisposition;
  env: Readonly<Record<string, string | undefined>>;
}): CourierAdmission {
  const self = env["CMUX_WORKSPACE_ID"];
  if (self === undefined || self === "") {
    return {
      kind: "refused",
      why: "talk courier runs only inside the recorded supervisor chair, and this process has no CMUX_WORKSPACE_ID",
    };
  }
  const chair = chairHostOf({ disposition });
  if (chair.kind === "nobody") {
    return {
      kind: "undecided",
      why: "talk courier types into the recorded supervisor chair, and no supervisor is recorded (the supervisor pin record is absent)",
    };
  }
  if (chair.kind === "unreadable") {
    return {
      kind: "undecided",
      why: `talk courier types into the recorded supervisor chair, and the supervisor pin record will not read (${chair.why})`,
    };
  }
  if (chair.kind === "app") {
    return {
      kind: "refused",
      why: `talk courier runs only inside the recorded supervisor chair (${chair.handle}), which the desktop app hosts, and this is a cmux workspace`,
    };
  }
  const where = `the recorded supervisor chair (${chair.workspaceRef})`;
  if (self !== chair.workspaceId) {
    return { kind: "refused", why: `talk courier runs only inside ${where}, and this is not it` };
  }
  const detected = detectSupervisorSession({ env });
  if (detected.kind !== "active") {
    return {
      kind: "refused",
      why: `talk courier runs only inside ${where}, and this process names no single visible session to match the record against`,
    };
  }
  if (!isSupervisorSession({ disposition, session: detected.session })) {
    return {
      kind: "refused",
      why: `talk courier runs only inside ${where}, and this process runs session ${supervisorSessionLabel({ session: detected.session })}, not the recorded one (${supervisorSessionLabel({ session: chair.session })})`,
    };
  }
  return { kind: "admitted" };
}

/**
 * Wake the chair, once per open register card, when every new seat is refusing to boot (`../../../transcripts/bootRefusalWake.ts`
 * carries the measurement and the owner's rule), and print what it did. Never fails the pass.
 */
async function bootRefusalPass({ home }: { home: string }): Promise<void> {
  const outcome = await wakeChairForBootRefusal({
    claimRegister: bootRefusalClaimPort(),
    deliver: chairDeliverer({ home, via: "courier" }),
    handRegister: handRegisterPort(),
    home,
    nowIso: () => new Date().toISOString(),
    readRegister: () => planRegisterPort().read({ home }),
  });
  const line = bootRefusalWakeReportLine({ outcome });
  if (line !== undefined) {
    logger.out({ line });
  }
}

/** Recover what a stopped courier left, then run one batch pass. */
async function drainOnce({
  home,
}: {
  home: string;
}): Promise<Result<{ recoveries: CourierRecovery[]; report: ChairWakeReport }, string>> {
  const recovered = recoverCourier({ home });
  if (recovered.isErr()) {
    return err(recovered.error.message);
  }
  await bootRefusalPass({ home });
  const passed = await batchPass({ home });
  if (passed.isErr()) {
    return err(passed.error);
  }
  return ok({ recoveries: recovered.value, report: passed.value });
}

/** Recover what a stopped courier left, once, at a boot — never in an image a re-exec started. */
function recoverAtBoot({ home }: { home: string }): void {
  if (!recoversAtStart({ reexecAtIso: reexecStampOf({ env: process.env, pid: process.pid }) })) {
    return;
  }
  const recovered = recoverCourier({ home });
  if (recovered.isErr()) {
    logger.error({ msg: `talk courier: ${recovered.error.message}` });
    return;
  }
  for (const recovery of recovered.value) {
    logger.out({ line: courierRecoveryLine({ recovery }) });
  }
}

/**
 * Follow until stopped: recover once at boot (never in an image a re-exec started), then a batch pass every few seconds. A failed pass is said and retried. After
 * each pass the follower checks whether its own code is superseded, and re-executes in place into the main checkout
 * when it is (`./courierReexec.ts`) — never mid-pass, so no line is half typed.
 */
async function follow({ home }: { home: string }): Promise<never> {
  const freshness = courierFollower({
    deps: processCourierFollowerDeps({
      drain: () => drainStdio(),
      error: ({ line }) => {
        logger.error({ msg: line });
      },
      home,
      importMetaUrl: import.meta.url,
      out: ({ line }) => {
        logger.out({ line });
      },
    }),
  });
  recoverAtBoot({ home });
  logger.out({
    line: "talk courier: following — the owner's quiet batches are typed here, two minutes after their last word",
  });
  for (;;) {
    await bootRefusalPass({ home });
    const passed = await batchPass({ home });
    if (passed.isErr()) {
      logger.error({ msg: `talk courier: ${passed.error}` });
    } else {
      for (const line of courierWakeLines({ report: passed.value })) {
        logger.out({ line });
      }
    }
    await freshness.check();
    await new Promise((resolve) => setTimeout(resolve, COURIER_WAKE_EVERY_MS));
  }
}

/**
 * Run the `talk courier` verb.
 *
 * @param argv the full process argv
 * @returns the process exit code
 */
export async function runTalkCourier(argv: readonly string[]): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: TALK_COURIER_USAGE });
    return EXIT_OK;
  }
  const parsed = parseCourierArgs({ rest });
  if (parsed.isErr()) {
    logger.error({ msg: parsed.error.message });
    logger.error({ msg: TALK_COURIER_USAGE });
    return EXIT_USAGE;
  }
  const home = talkHomeOf({ home: undefined });
  const refusal = await admitCourier({
    admit: () => {
      const disposition = readSupervisorPinDisposition({ home });
      return chairAdmission({
        cmux: () => Promise.resolve(cmuxCourierAdmission({ disposition, env: process.env })),
        env: process.env,
        host: chairHostOf({ disposition }),
        transport: socketAppTransport({ root: APP_SOCKET_ROOT }),
      });
    },
    error: ({ line }) => {
      logger.error({ msg: line });
    },
    reexecAtIso: reexecStampOf({ env: process.env, pid: process.pid }),
    sleep: ({ ms }) => new Promise((resolve) => setTimeout(resolve, ms)),
  });
  if (refusal !== undefined) {
    logger.error({ msg: refusal });
    return EXIT_ERROR;
  }
  if (parsed.value.mode === "follow") {
    return follow({ home });
  }
  const drained = await drainOnce({ home });
  if (drained.isErr()) {
    logger.error({ msg: `talk courier: ${drained.error}` });
    return EXIT_ERROR;
  }
  if (parsed.value.json) {
    logger.out({ line: safeJsonStringify({ label: "talk courier", value: drained.value }) });
    return EXIT_OK;
  }
  const lines = [
    ...drained.value.recoveries.map((recovery) => courierRecoveryLine({ recovery })),
    ...courierWakeLines({ report: drained.value.report }),
  ];
  for (const line of lines) {
    logger.out({ line });
  }
  if (lines.length === 0) {
    logger.out({ line: `talk courier: no quiet batch typed — ${drained.value.report.outcome.kind}` });
  }
  return EXIT_OK;
}

export const talkCourierCommand = defineCommand({ run: runTalkCourier });
