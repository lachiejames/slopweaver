/**
 * The ChatGPT plan offer's composition, on a seat already routed: the launch facts, the mint, and the report
 * `talk offer --json` prints. Shared by `talk offer` (`./offerRun.ts`) and `talk messenger` (`./messengerRun.ts`),
 * which each take the seat decision ONCE themselves and hand the routed row here — so the Messenger's ChatGPT arm
 * is the exact report `talk offer --typed --json` prints, and no second seat decision races the first.
 *
 * Every read that reaches this machine — the vendored Codex CLI and its MCP list, the owner's state for a mint, the
 * clock — comes through {@link OfferCompositionReads}, so the report is proved over injected reads and the production
 * reads are one function, {@link productionOfferReads}.
 */
import { readFileSync, statSync } from "node:fs";

import { err, ok, type Result } from "#lib/result.js";
import { cachePaths } from "../../../cacheHome.js";
import type { CodexSeatRoute } from "../../../cmux/seatRoute.js";
import { decodeUpdateOutcome, openerAfterUpdate, updateOpenerLines } from "../../../desktop/updateOutcome.js";
import { loadVoiceRuleBrief } from "../../../outbound/voice/briefStore.js";
import { stateHomePaths } from "../../../stateHome.js";
import { CONTINUITY_LOOKBACK_MS, type TalkContinuity, withStoredKnowledge } from "../../../talk/continuity.js";
import { newestSpokenOf } from "../../../talk/continuityCalls.js";
import { readContinuity, readTestCalls } from "../../../talk/continuityRead.js";
import { renderContinuity } from "../../../talk/continuityRender.js";
import { processAlive, readReopenProbe, reopenProbeArmed } from "../../../talk/e2eReopenProbe.js";
import { type TestInstanceMint, testInstanceMint } from "../../../talk/mintContext.js";
import { type MintMode, mintOpener } from "../../../talk/mintOpener.js";
import { type MintVoiceBrief, mintVoiceBriefOf } from "../../../talk/mintVoiceBrief.js";
import { readOwnerMintState } from "../../../talk/ownerMintReads.js";
import { type PlanLaunchFacts, planLaunchFacts, readMcpListLive } from "../../../talk/planLaunch.js";
import type { PlanLaunchError } from "../../../talk/planLaunchErrors.js";
import { type PlanOfferComposition, planOfferComposition } from "../../../talk/planSession.js";
import { type ReopenReminder, reopenReminderFrom, reopenReminderOf } from "../../../talk/reopenReminder.js";
import { type PackAtMint, packForMint, packPastBound } from "../../../talk/storedPack.js";
import { typedConversationOf } from "../../../talk/typedConversation.js";
import { resolveHandoverDir } from "../handover/commandSupport.js";
import type { OfferArgs } from "./args.js";
import { supervisorForContinuity } from "./supervisorRun.js";

/** What the report says of the continuity block on the owner's mint. */
interface ContinuityReport {
  readonly bytes: number;
  readonly steers: number;
  readonly typed: number;
  readonly unread: readonly string[];
}

/** What the report says of the stored pack: its age and size when it rode in, the reason when it did not. */
type PackReport =
  { readonly builtIso: string; readonly ageMinutes: number; readonly bytes: number } | { readonly leftOut: string };

/** What the report says of the owner's voice brief: which state and how big, never a word of it. */
interface VoiceBriefReport {
  readonly kind: MintVoiceBrief["kind"] | "left-out";
  readonly bytes: number;
  readonly why?: string;
}

/** The report `talk offer --json` prints: the composition, and what rode in at mint. */
export interface PlanOfferReport extends PlanOfferComposition {
  /** Absent on a test call, so the page's relay gate reads no standing data rode in (`site/lib/relayGate.ts`). */
  readonly continuity: ContinuityReport | undefined;
  readonly pack: PackReport;
  readonly reopenReminder: ReopenReminder | null;
  readonly voiceBrief: VoiceBriefReport;
}

/** A composed offer: the report, and how many MCP servers its app-server stubs, which the human lines name. */
export interface PlanOfferComposed {
  readonly report: PlanOfferReport;
  readonly stubbedMcpServers: number;
}

/** This machine could not say how to launch a plan call: the vendored CLI, or its MCP list, would not resolve. */
export interface LaunchFactsUnavailableError {
  readonly code: "LAUNCH_FACTS_UNAVAILABLE";
  readonly message: string;
}

/** Why an offer on a routed seat could not be composed. */
export type TalkOfferCompositionError = LaunchFactsUnavailableError;

/** Factories for {@link TalkOfferCompositionError}. */
export const TalkOfferCompositionErrors = {
  launchFactsUnavailable: ({ cause }: { cause: PlanLaunchError }): LaunchFactsUnavailableError => ({
    code: "LAUNCH_FACTS_UNAVAILABLE",
    message: cause.message,
  }),
} as const;

/** The owner's mint: everything read for it, and what it composes. */
export interface OwnerMint {
  readonly kind: "owner";
  readonly builtIso: string;
  /** The voice brief, where the last calls left off and the stored pack, as the one block the delegated model gets. */
  readonly context: string;
  readonly continuity: TalkContinuity;
  readonly continuityBlock: string;
  readonly opener: string | undefined;
  readonly pack: PackAtMint;
  readonly voiceBrief: MintVoiceBrief;
}

/** Every read a composition makes of this machine, injected so the report is proved without one. */
export interface OfferCompositionReads {
  /** The vendored Codex CLI and the MCP servers the routed home declares. */
  readonly launchFacts: (options: { codexHome: string }) => Result<PlanLaunchFacts, PlanLaunchError>;
  /** The owner's mint, read only on the owner's arm. */
  readonly ownerMint: (options: { home: string; mode: MintMode; carried: boolean }) => Promise<OwnerMint>;
  /** The instant a test instance's mint is built at. */
  readonly nowIso: () => string;
}

/**
 * The production reads: the vendored CLI under this process's environment, the owner's state off `home`, the wall
 * clock.
 *
 * @returns the reads a real offer composes over
 */
export function productionOfferReads(): OfferCompositionReads {
  return {
    launchFacts: ({ codexHome }) => planLaunchFacts({ codexHome, env: process.env, readMcpList: readMcpListLive }),
    nowIso: () => new Date().toISOString(),
    ownerMint,
  };
}

/**
 * Compose the plan offer on a seat already routed. No provider is called and no seat decided.
 *
 * @param args the parsed offer arguments: the voice, the mode, whether typed, the test instance
 * @param home the state home the owner's mint and the reopen window are read under
 * @param routed the register row the seat decision chose, which pays for the call
 * @param reads every read of this machine the composition makes
 * @returns the report and its stubbed server count, or why this machine cannot launch a plan call
 */
export async function composePlanOffer({
  args,
  home,
  routed,
  reads,
}: {
  args: OfferArgs;
  home: string;
  routed: CodexSeatRoute;
  reads: OfferCompositionReads;
}): Promise<Result<PlanOfferComposed, TalkOfferCompositionError>> {
  const { destination } = routed;
  const facts = reads.launchFacts({ codexHome: destination.codexHome });
  if (facts.isErr()) {
    return err(TalkOfferCompositionErrors.launchFactsUnavailable({ cause: facts.error }));
  }
  // Chosen BEFORE any of the owner's state is read: the test instance's arm reads none of it
  // (`../../../talk/mintContext.ts`), so nothing the owner's arm grows to read can reach a test call.
  let mint: OwnerMint | TestInstanceMint;
  if (args.testInstance === "e2e") {
    mint = testInstanceMint({ builtIso: reads.nowIso(), mode: args.mode });
  } else {
    mint = await reads.ownerMint({ carried: args.carried, home, mode: args.mode });
  }
  const composition = planOfferComposition({
    codexHome: destination.codexHome,
    context: mint.context,
    executable: facts.value.executable,
    mcpServers: facts.value.mcpServers,
    opener: mint.opener,
    planAlias: destination.alias,
    surface: args.typed ? "typed" : "voice",
    unsetEnv: facts.value.unsetEnv,
    voice: args.voice,
  });
  const report: PlanOfferReport = {
    ...composition,
    continuity: mint.kind === "owner" ? continuityReport({ mint }) : undefined,
    pack: packReport({ pack: mint.pack }),
    reopenReminder: reopenReminderAtMint({ args, home, mint }),
    voiceBrief: voiceBriefReport({ voiceBrief: mint.voiceBrief }),
  };
  return ok({ report, stubbedMcpServers: facts.value.mcpServers.length });
}

/**
 * The reminder this mint carries. A typed conversation has no opening silence to wait out, so only a call is ever a
 * reopen. A call the desktop test instance placed (`--test-instance e2e`) is none unless the `call-reopen` scenario
 * armed its window (`../../../talk/e2eReopenProbe.ts`), and then is judged against the test instance's OWN calls
 * alone, so a walk proves the real window and wording while nothing the owner said can reach it, and the owner's continuity never
 * sees a walk's call; every other call is judged against the owner's. That window's read is the one state a test
 * mint reads, and only into the reminder: none of it rides the call's instructions.
 *
 * @param args the parsed arguments
 * @param home the state home
 * @param mint the arm this call was minted on
 * @returns the reminder, or `null`
 */
function reopenReminderAtMint({
  args,
  home,
  mint,
}: {
  args: OfferArgs;
  home: string;
  mint: OwnerMint | TestInstanceMint;
}): ReopenReminder | null {
  if (args.typed) {
    return null;
  }
  if (mint.kind === "owner") {
    return reopenReminderOf({ continuity: mint.continuity, mode: args.mode });
  }
  if (!reopenProbeArmed({ alive: processAlive, nowIso: mint.builtIso, text: readReopenProbe({ home }) })) {
    return null;
  }
  const sinceIso = new Date(Date.parse(mint.builtIso) - CONTINUITY_LOOKBACK_MS).toISOString();
  const test = readTestCalls({ home, sinceIso });
  return reopenReminderFrom({
    builtIso: mint.builtIso,
    callsUnread: test.unread,
    last: newestSpokenOf({ calls: test.calls }),
    mode: args.mode,
  });
}

/**
 * What the last desktop update left (`slopweaver desktop update`), as the lines a call minted soon after it is told:
 * the call the app restarts after an update is the one the owner asks "what happened?". Nothing to tell — no record, an
 * unreadable one, or one too old — is no lines. The record is the machine's, under the cache root, not a home's.
 *
 * @returns the lines, or none
 */
function lastUpdateLines(): readonly string[] {
  let text: string;
  try {
    text = readFileSync(cachePaths().desktopLastUpdateJson, "utf8");
  } catch {
    return [];
  }
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return [];
  }
  const outcome = decodeUpdateOutcome({ value });
  if (outcome === undefined) {
    return [];
  }
  return updateOpenerLines({ nowMs: Date.now(), outcome });
}

/**
 * The owner's mint. Where the last calls left off is read FRESH rather than taken from the stored pack: the pack is
 * rebuilt once a sweep, and the steer a call most needs is the one the previous call relayed minutes ago. Its lessons
 * half opens the store, which costs seconds, so that half comes from the pack's own read. Every read of the owner's state
 * a mint makes is made here, and only on this arm.
 *
 * @param home the state home
 * @param mode whether the owner pressed start, or the console is re-opening a dropped call or rolling one over
 * @param carried whether the console will start a turn carried from the call this one replaces
 * @returns the mint, whose instant is the continuity read's own
 */
async function ownerMint({
  home,
  mode,
  carried,
}: {
  home: string;
  mode: MintMode;
  carried: boolean;
}): Promise<OwnerMint> {
  // The pack and the supervisor window first, then the instant, then the continuity read at it (`ownerMintReads.ts`).
  const reads = await readOwnerMintState({
    now: () => new Date().toISOString(),
    readContinuityAt: ({ nowIso, supervisor: window }) =>
      readContinuity({
        handoverDir: resolveHandoverDir({ dir: undefined, home }),
        home,
        knowledge: "skip",
        lookbackMs: CONTINUITY_LOOKBACK_MS,
        nowIso,
        supervisor: window,
      }),
    readPack: () => storedPack({ home }),
    readSupervisor: () => supervisorForContinuity({ home }),
  });
  const { pack, supervisor } = reads;
  const continuity = withStoredKnowledge({
    fresh: reads.continuity,
    stored: pack.kind === "embedded" ? pack.lessons : undefined,
  });
  const conversation = typedConversationOf({
    continuity,
    window: typeof supervisor === "string" ? undefined : supervisor,
  });
  const continuityBlock = renderContinuity({ continuity });
  let block = continuityBlock;
  if (pack.kind === "embedded") {
    block = `${continuityBlock}\n\n${pack.block}`;
  }
  // Read fresh and ridden whatever the pack did, ahead of the continuity block's "everything below is DATA".
  const voiceBrief = mintVoiceBriefOf({ brief: loadVoiceRuleBrief({ home }) });
  return {
    builtIso: reads.builtIso,
    context: `${voiceBrief.block}\n\n${block}`,
    continuity,
    continuityBlock,
    kind: "owner",
    opener: openerAfterUpdate({
      lines: lastUpdateLines(),
      opener: mintOpener({ carried, continuity, conversation, mode }),
    }),
    pack,
    voiceBrief,
  };
}

/**
 * What the report says of the continuity block on the owner's mint, where the block always rides, so the page's relay
 * gate treats it as data held from the start. A test call's report carries no such field.
 *
 * @param mint the owner's mint, whose read and rendered block are reported
 * @returns the report's continuity field
 */
function continuityReport({ mint }: { mint: OwnerMint }): ContinuityReport {
  const { continuity, continuityBlock } = mint;
  return {
    bytes: Buffer.byteLength(continuityBlock, "utf8"),
    steers: continuity.steers.length,
    typed: continuity.typed.length,
    unread: continuity.unread.map((entry) => entry.section),
  };
}

/**
 * The context pack `talk pack --write` stored, as this mint will carry it. Read here rather than gathered,
 * because gathering composes the whole board and a call that waits for that to connect is the wait the pack
 * exists to remove (`./packRun.ts`).
 *
 * @param home the state home the pack is stored under
 * @returns the block to carry, or why none rides in
 */
function storedPack({ home }: { home: string }): PackAtMint {
  const path = stateHomePaths({ home }).talkPackJson;
  const nowIso = new Date().toISOString();
  // Stat before reading, and read only a regular file of a sane size: a FIFO at this path would block a
  // synchronous read forever, and this read sits in front of the mint.
  let size: number;
  try {
    const stat = statSync(path);
    if (!stat.isFile()) {
      return { kind: "left-out", why: `${path} is not a regular file` };
    }
    size = stat.size;
  } catch {
    return packForMint({ nowIso, text: undefined });
  }
  const pastBound = packPastBound({ bytes: size, path });
  if (pastBound !== undefined) {
    return { kind: "left-out", why: pastBound };
  }
  try {
    return packForMint({ nowIso, text: readFileSync(path, "utf8") });
  } catch (cause) {
    return { kind: "left-out", why: `could not read ${path}: ${String(cause)}` };
  }
}

/**
 * What the offer report says about the pack: its age and size when it rode in, the reason when it did not.
 *
 * @param pack what the mint did with the pack
 * @returns the report's `pack` field
 */
function packReport({ pack }: { pack: PackAtMint | TestInstanceMint["pack"] }): PackReport {
  if (pack.kind === "left-out") {
    return { leftOut: pack.why };
  }
  return { ageMinutes: pack.ageMinutes, builtIso: pack.builtIso, bytes: pack.bytes };
}

/**
 * What the offer report says of the owner's voice brief: which state and how big, never a word of it. A test call's is
 * `left-out`, never `unconfigured` or `broken`: both would misdescribe a brief deliberately not read.
 *
 * @param voiceBrief what the mint did with the owner's voice rules
 * @returns the report's `voiceBrief` field
 */
function voiceBriefReport({
  voiceBrief,
}: {
  voiceBrief: MintVoiceBrief | TestInstanceMint["voiceBrief"];
}): VoiceBriefReport {
  const { bytes, kind } = voiceBrief;
  if (voiceBrief.kind === "broken" || voiceBrief.kind === "left-out") {
    return { bytes, kind, why: voiceBrief.why };
  }
  return { bytes, kind };
}
