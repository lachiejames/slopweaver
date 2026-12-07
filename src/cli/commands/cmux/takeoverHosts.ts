/**
 * `cmux takeover`'s host-dependent gates for every pairing of hosts: a cmux workspace or a session the desktop app
 * hosts, as the predecessor and as the successor. `./takeover.ts` keeps the gates that never depended on the host and
 * calls in here for the rest; steps 4–6 are `./takeoverSteps.ts`.
 *
 * The successor is made durable FIRST and the predecessor released after, so the record names exactly the
 * predecessor or the successor after every step and every failure — never nobody, never a third session:
 *
 * | Predecessor | Successor | Step 4 |
 * | ----------- | --------- | ------ |
 * | cmux | cmux | pin and title this workspace, replace the record with this session, then unpin it |
 * | cmux | app | replace the record with this app session, then unpin it; no title, the app titled the card at launch |
 * | app | cmux | pin and title this workspace, replace the record with this session |
 * | app | app | replace the record with this app session |
 * | gone, either host | either | seat this session as above; step 5 ends its ledger row |
 *
 * A record write that fails takes this workspace's just-set pin back down and leaves the predecessor's record
 * standing. The cmux → app row runs only where the app's process can read cmux, and cmux refuses any process it did
 * not start. So the move off a live cmux chair onto an app session is the CHAIR's to run, as
 * `cmux takeover --to app:<id>` (`./takeoverToApp.ts`): it records the app session first, then unpins and closes
 * itself last. A GONE cmux chair has no one to run that, so an app caller refused the socket asks cmux's AppleScript
 * inventory whether the recorded workspace is gone (`./takeoverOutsideCmux.ts`), and takes the seat as from any gone
 * predecessor when it is.
 *
 * No cmux pin, unpin or rename is ever called for an app session, and an app predecessor is closed only through
 * the session harness's own close (`./takeoverClose.ts`): nothing here reads a pid or kills a process. The app owns
 * its sessions' process groups.
 */
import type { CmuxWorkspaceSummary } from "../../../cmux/client.js";
import { slopweaverHome } from "../../../homeDir.js";
import { logger } from "../../../lib/logger.js";
import { type AppSessionClaim, verifyAppSessionOrigin } from "../../../sessionHarness/appSessionOrigin.js";
import type { AppTransport } from "../../../sessionHarness/appSocketTransport.js";
import type { CmuxHostSurface } from "../../../sessionHarness/cmuxHost.js";
import type { HarnessTarget, SessionHarness } from "../../../sessionHarness/sessionHarness.js";
import type {
  AppSupervisorPinRecord,
  CmuxSupervisorPinRecord,
  SupervisorPinTarget,
} from "../../../sessions/supervisorPin.js";
import { readSupervisorPinDisposition, type SupervisorPinDisposition } from "../../../sessions/supervisorPinStore.js";
import { appPinLabel } from "../../../supervisor/appPin.js";
import { goneCmuxConfirmation, gonePredecessorLabel } from "../../../supervisor/gonePredecessor.js";
import type { VisibleSupervisorSession } from "../../../supervisor/session.js";
import {
  type AppSweepGateOutcome,
  type AppSweepLeg,
  appSweepGateOutcome,
  appSweepLeg,
  resolveAppPredecessorPastUnreadableCmux,
  resolveTakeoverPredecessor,
  type TakeoverCaller,
  TakeoverResolutionErrors,
} from "../../../supervisor/takeoverSeat.js";
import { claudeProjectsDir } from "../../../transcripts/source.js";
import { EXIT_ERROR } from "../../exitCodes.js";
import { answeredPictureOf } from "./picture.js";
import { type GonePredecessorRun, gonePredecessorRunGate } from "./takeoverGone.js";
import { type OutsideCmuxReads, outsideCmuxVerdict, REAL_OUTSIDE_CMUX_READS } from "./takeoverOutsideCmux.js";
import {
  type AppPredecessorRun,
  appPredecessorRunGate,
  type PredecessorRun,
  predecessorRunGate,
} from "./takeoverRow.js";
import { readTranscriptLeg } from "./takeoverTranscript.js";

/** How long the app has to answer the caller's own picture read. */
const APP_PICTURE_TIMEOUT_MS = 5_000;

/**
 * Gate (a) for a caller the desktop app hosts: the app must vouch that this process runs the session it claims, and
 * the caller's own picture — else its transcript — must show the sweep armed.
 *
 * @param claim the app session this process claims
 * @param session the visible session the takeover detected
 * @param transport the request channel to the app's control plane
 * @returns the caller, or the exit code of the refusal already printed
 */
export async function appCallerSweepGate({
  claim,
  session,
  transport,
}: {
  claim: AppSessionClaim;
  session: VisibleSupervisorSession;
  transport: AppTransport;
}): Promise<TakeoverCaller | number> {
  const vouched = await verifyAppSessionOrigin({ claim, transport });
  if (vouched.isErr()) {
    logger.error({
      msg: `cmux takeover: refusing — the desktop app did not vouch for this session: ${vouched.error.message}`,
    });
    return EXIT_ERROR;
  }
  const outcome = await appSessionSweepOutcome({
    appSessionId: claim.appSessionId,
    env: process.env,
    session,
    transport,
  });
  if (!outcome.armed) {
    logger.error({ msg: `cmux takeover: refusing — ${outcome.refusal}` });
    return EXIT_ERROR;
  }
  logger.out({ line: `cmux takeover: step 1/6 — sweep armed: yes (${outcome.witness})` });
  return { appSessionId: claim.appSessionId, kind: "app" };
}

/**
 * Whether an app session has armed the sweep: its picture as the app reports it, else the transcript of the visible
 * session inside it. The caller's own gate (a) reads its own; the directed takeover reads its successor's, with an
 * environment naming that successor's session so the transcript leg looks up exactly that one.
 *
 * @param appSessionId the app session whose picture is read
 * @param env the environment the transcript leg reads the Claude Code session id from
 * @param session the visible session inside it
 * @param transport the request channel to the app's control plane
 * @returns armed with its witness, or the refusal
 */
export async function appSessionSweepOutcome({
  appSessionId,
  env,
  session,
  transport,
}: {
  appSessionId: string;
  env: NodeJS.ProcessEnv;
  session: VisibleSupervisorSession;
  transport: AppTransport;
}): Promise<AppSweepGateOutcome> {
  const answered = answeredPictureOf({
    answered: await transport({
      request: { handle: appPinLabel({ appSessionId }), kind: "picture.read" },
      timeoutMs: APP_PICTURE_TIMEOUT_MS,
    }),
  });
  const picture: AppSweepLeg =
    answered.kind === "picture"
      ? appSweepLeg({ appSessionId, picture: answered.picture })
      : { kind: "unread", why: answered.line };
  if (picture.kind === "witnessed") {
    return appSweepGateOutcome({ picture, transcript: undefined });
  }
  return appSweepGateOutcome({
    picture,
    transcript: readTranscriptLeg({ env, projectsDir: claudeProjectsDir(), session }),
  });
}

/** The predecessor once gates (b) and (c) passed: where it is, and the run and ledger row it answers to. */
export type GatedPredecessor =
  | { readonly kind: "cmux"; readonly workspace: CmuxWorkspaceSummary; readonly run: PredecessorRun }
  | {
      readonly kind: "app";
      readonly appSessionId: string;
      readonly label: string;
      readonly target: HarnessTarget;
      readonly run: AppPredecessorRun;
    }
  | { readonly kind: "gone"; readonly target: SupervisorPinTarget; readonly run: GonePredecessorRun };

/**
 * Gates (b) and (c): resolve the predecessor the supervisor pin record names (`../../../supervisor/takeoverSeat.ts`)
 * — never from cmux's `pinned` flag — locate it, resolve an app one live by its exact id, then confirm its run
 * finished. The cmux inventory is read once and paired against the ledger whole, as before. When it cannot be read,
 * only an app caller over an app record goes on, through the app alone; every other pairing refuses. A record whose
 * host no longer holds the session — cmux no longer lists the workspace, or the app answers `SESSION_NOT_FOUND` — is a
 * GONE predecessor, gated by the same terminal-run test (`./takeoverGone.ts`). A cmux one is called gone only once the
 * STRICT inventory, which fails where the everyday one drops a row, also lists no workspace with its id.
 *
 * @param appHarness the app session harness, of which only `resolve` is used here
 * @param caller where the session taking the seat runs
 * @param session the session taking the seat, matched against the record on host and id
 * @param client the takeover's cmux connection
 * @param home the state home the pin record, ledger and journals live under
 * @returns the gated predecessor, or the exit code of the refusal already printed
 */
export async function predecessorGates({
  appHarness,
  caller,
  session,
  client,
  home,
  outsideCmux = REAL_OUTSIDE_CMUX_READS,
}: {
  appHarness: Pick<SessionHarness, "resolve">;
  caller: TakeoverCaller;
  session: VisibleSupervisorSession;
  client: Pick<CmuxHostSurface, "listWorkspaces" | "listWorkspacesStrict">;
  home: string | undefined;
  outsideCmux?: OutsideCmuxReads;
}): Promise<GatedPredecessor | number> {
  const disposition = readSupervisorPinDisposition(home === undefined ? {} : { home });
  const workspaces = await client.listWorkspaces();
  if (workspaces.isErr()) {
    return gatesPastUnlistedCmux({
      appHarness,
      caller,
      client,
      cmuxWhy: workspaces.error.message,
      disposition,
      home,
      outsideCmux,
      session,
    });
  }
  const choice = resolveTakeoverPredecessor({ caller, disposition, session, workspaces: workspaces.value });
  if (choice.isErr()) {
    return refused({ line: choice.error.message });
  }
  if (choice.value.kind === "cmux") {
    const predecessor = choice.value.workspace;
    logger.out({ line: `cmux takeover: step 2/6 — predecessor resolved: ${predecessor.workspaceRef}` });
    const run = predecessorRunGate({ home, predecessor, workspaces: workspaces.value });
    return "refusal" in run ? refused({ line: run.refusal }) : { kind: "cmux", run, workspace: predecessor };
  }
  if (choice.value.kind === "gone-cmux") {
    return goneCmuxGate({ client, home, pin: choice.value.pin });
  }
  return appPredecessorGate({ appHarness, home, pin: choice.value.pin });
}

/**
 * Gates (b) and (c) when cmux would not list its workspaces: an app record goes on through the app alone, a gone cmux
 * chair through the outside door (`./takeoverOutsideCmux.ts`), and every other pairing refuses.
 */
async function gatesPastUnlistedCmux({
  appHarness,
  caller,
  client,
  cmuxWhy,
  disposition,
  home,
  outsideCmux,
  session,
}: {
  appHarness: Pick<SessionHarness, "resolve">;
  caller: TakeoverCaller;
  client: Pick<CmuxHostSurface, "listWorkspacesStrict">;
  cmuxWhy: string;
  disposition: SupervisorPinDisposition;
  home: string | undefined;
  outsideCmux: OutsideCmuxReads;
  session: VisibleSupervisorSession;
}): Promise<GatedPredecessor | number> {
  const pastCmux = resolveAppPredecessorPastUnreadableCmux({ caller, cmuxWhy, disposition, session });
  if (pastCmux.isOk()) {
    logger.out({
      line: `cmux takeover: cmux could not be read (${cmuxWhy}); the pin record names an app session, so it is resolved through the app alone`,
    });
    return appPredecessorGate({ appHarness, home, pin: pastCmux.value.pin });
  }
  const outside = await outsideCmuxVerdict({
    caller,
    client,
    disposition,
    home: resolvedHome({ home }),
    outsideCmux,
    session,
  });
  if (outside.kind === "gone") {
    logger.out({ line: outside.line });
    return goneGate({ home, target: outside.target });
  }
  return refused({ line: outside.kind === "refuse" ? outside.line : pastCmux.error.message });
}

/**
 * Gates (b) and (c) for the app session the pin record names: resolved live by its exact id, gone when the app
 * answers `SESSION_NOT_FOUND`, then its run read finished.
 */
async function appPredecessorGate({
  appHarness,
  home,
  pin,
}: {
  appHarness: Pick<SessionHarness, "resolve">;
  home: string | undefined;
  pin: AppSupervisorPinRecord;
}): Promise<GatedPredecessor | number> {
  const { appSessionId } = pin;
  const label = appPinLabel({ appSessionId });
  const resolved = await appHarness.resolve({ handle: label });
  if (resolved.isErr() && resolved.error.code === "SESSION_NOT_FOUND") {
    return goneGate({ home, target: { appSessionId, kind: "app" } });
  }
  if (resolved.isErr()) {
    return refused({ line: TakeoverResolutionErrors.appNotLive({ label, why: resolved.error.message }).message });
  }
  logger.out({ line: `cmux takeover: step 2/6 — predecessor resolved: ${label}` });
  const run = appPredecessorRunGate({ appSessionId, directory: resolved.value.session.directory, home });
  if ("refusal" in run) {
    return refused({ line: run.refusal });
  }
  return { appSessionId, kind: "app", label, run, target: resolved.value };
}

/**
 * Gates (b) and (c) for a cmux record the everyday inventory does not list: called gone only once the strict
 * inventory reads whole and lists no workspace with its id, then gated as any gone predecessor.
 */
async function goneCmuxGate({
  client,
  home,
  pin,
}: {
  client: Pick<CmuxHostSurface, "listWorkspacesStrict">;
  home: string | undefined;
  pin: CmuxSupervisorPinRecord;
}): Promise<GatedPredecessor | number> {
  const target = { kind: "cmux", workspaceId: pin.workspaceId, workspaceRef: pin.workspaceRef } as const;
  const confirmed = goneCmuxConfirmation({ inventory: await client.listWorkspacesStrict(), target });
  if (confirmed.isErr()) {
    return refused({ line: confirmed.error.message });
  }
  return goneGate({ home, target });
}

/** Gates (b) and (c) for a predecessor its host no longer holds: resolved as gone, then its run read finished. */
function goneGate({
  home,
  target,
}: {
  home: string | undefined;
  target: SupervisorPinTarget;
}): GatedPredecessor | number {
  logger.out({
    line: `cmux takeover: step 2/6 — predecessor resolved: ${gonePredecessorLabel({ target })}, which its host no longer holds`,
  });
  const run = gonePredecessorRunGate({ home, target });
  return "refusal" in run ? refused({ line: run.refusal }) : { kind: "gone", run, target };
}

/**
 * The state home a takeover reads plan stores under. An `if` that RETURNS rather than `home ?? slopweaverHome()`: the
 * ambient home standing in for an unspecified one is a decision a reader must see (`no-silent-fallback`).
 */
function resolvedHome({ home }: { home: string | undefined }): string {
  if (home === undefined) {
    return slopweaverHome();
  }
  return home;
}

/** Print one refusal and answer the exit code that stops the takeover. */
function refused({ line }: { line: string }): number {
  logger.error({ msg: `cmux takeover: refusing — ${line}` });
  return EXIT_ERROR;
}

/**
 * The predecessor's name as every step line prints it.
 *
 * @param predecessor the gated predecessor
 * @returns its workspace ref, or its app or gone label
 */
export function predecessorLabel({ predecessor }: { predecessor: GatedPredecessor }): string {
  if (predecessor.kind === "cmux") {
    return predecessor.workspace.workspaceRef;
  }
  if (predecessor.kind === "gone") {
    return predecessor.run.label;
  }
  return predecessor.label;
}

/** What `--dry-run` names for releasing the predecessor and closing it, per where it is. */
function releaseAndClose({ predecessor, name }: { predecessor: GatedPredecessor; name: string }): {
  readonly release: string;
  readonly close: string;
} {
  if (predecessor.kind === "cmux") {
    return {
      close: `close ${name} (forced only when its screen proves it idle, or its one background work is a keep-alive another watch covers)`,
      release: `unpin ${name}`,
    };
  }
  if (predecessor.kind === "gone") {
    return {
      close: `end ${name}'s ledger row, since its host no longer holds it`,
      release: `leave nothing of ${name} to release`,
    };
  }
  return {
    close: `close ${name} through the desktop app, which holds a session it cannot prove finished`,
    release: `leave ${name} no cmux pin to release`,
  };
}

/**
 * What `--dry-run` says the takeover would do, naming only the acts this pairing of hosts really takes.
 *
 * @param caller the session taking the seat
 * @param predecessor the gated predecessor
 * @returns the one line
 */
export function takeoverDryRunLine({
  caller,
  predecessor,
}: {
  caller: TakeoverCaller;
  predecessor: GatedPredecessor;
}): string {
  const name = predecessorLabel({ predecessor });
  const { release, close } = releaseAndClose({ name, predecessor });
  const seat =
    caller.kind === "cmux"
      ? "pin+title this session and replace the supervisor pin record with it"
      : `replace the supervisor pin record with ${appPinLabel({ appSessionId: caller.appSessionId })}`;
  return `cmux takeover: --dry-run — would ${seat}, then ${release}, ${close}, then close ${predecessor.run.slug}'s board row either way`;
}
