/**
 * A relay typed into the supervisor's chat as a turn from the owner — the delivery half of `talk relay`.
 *
 * The relay types a paraphrase of what the owner asked into the supervisor console, in the cmux terminal, as if the
 * owner had sent it, with as few logistical hazards as possible. The board row stays the record; this is the
 * delivery.
 *
 * ## Why this is not a hole in the supervisor guard
 *
 * `cmux send` refuses the pinned supervisor for every other session, and the hook refuses the shell form
 * (`src/cmux/supervisorWorkspace.ts`, `src/admit/cmuxSendSupervisorGuard.ts`): a spawned session's REPORT
 * typed into the owner's box reads as the owner's own words. Both refusals stand. This module is one narrow sender: it runs
 * only inside `talk relay --deliver-to-supervisor`, after the row is on the REAL board (the flag refuses
 * `--dir` and `--home`), and every line it types opens with the relay's own slug so the chair can check it
 * against `talk log`. The page's gate — the owner just spoke, and the voice's reading is dropped if anything
 * third-party reached it since — runs in the browser, so the verb cannot re-check it; what keeps a session's shell off this sender is the same
 * hook that guards `cmux send` (`src/admit/cmuxSendSupervisorGuard.ts`), which refuses the flag from every
 * session but the pinned supervisor. That is a tripwire, not a fence, exactly as the `cmux send` half is: a
 * flag built at run time still reaches this verb, and nothing a same-user shell reaches authenticates a
 * caller. What a `SLOPWEAVER_HOME` pointed elsewhere writes, the chair declines: it acts on a line only when
 * the real `talk log` lists its slug as delivered and it is not a repeat
 * (`skills/supervisor/reference/routing.md` § 3a′). A typed turn is attributable, never authenticated
 * (`.claude/rules/cross-session-messages.md`), and the line says where to verify it.
 *
 * ## The logistical nightmares, and the branch that answers each
 *
 * - **Which workspace, and whose session.** The supervisor is the session the pin record names
 *   (`../supervisor/authority.ts`, read through `./chairHost.ts`); cmux's pin flag and the `/slopweaver:supervisor`
 *   title are display and never pick a target. No record, and nothing is typed (`no-pinned-supervisor`), whatever
 *   cmux flags; a record that will not read types nothing either (`supervisor-record-unreadable`). A cmux record's
 *   workspace id LOCATES the workspace among the live ones (`supervisor-not-located` when cmux lists none), and the
 *   record's own session must then be seen running in it before a key is pressed, because a workspace id outlives the
 *   chair that ran in it and a restored workspace carries a fresh shell. A Claude Code record is seen by its pids
 *   joined to Claude Code's session registry. A Codex record is seen by a `codex` process in the workspace's tree that
 *   no Claude session started — a Claude session's own Codex review runs `codex` beneath it, and is never a Codex
 *   chair. The Codex half is weaker, and this is its residue: no registry here names a Codex thread by pid, so it
 *   proves a Codex session runs where the record says, never WHICH thread; another Codex thread resumed in that
 *   workspace would be typed into. A different session there, or one that cannot be looked for — a process tree or
 *   registry that will not read — is `supervisor-session-unconfirmed`. This is the cmux
 *   adapter only: a chair the desktop app hosts is never typed into from here — its relays are held for its own
 *   courier, which reaches it through the session harness (`./chairHost.ts`, `./appChairDelivery.ts`).
 * - **The owner's own half-typed words.** A paste into a composer holding the owner's unsent text splices the two together.
 *   The composer is read first; `typed` — or `unreadable`, since not knowing is not "empty" — types nothing.
 * - **A chair mid-turn.** Never interrupted: the line queues behind the running turn, and says so.
 * - **An Enter the paste swallowed.** `reachSession` reads the composer back and presses Enter once more;
 *   a line still sitting there is reported `stranded`, never `typed`.
 * - **A long steer losing its middle.** The line and its newline are bounded under `RELAY_INLINE_MAX_CHARS` here, the owner's
 *   words cut at the END with the cut stated; the turn record carries every word, and the row names it. Only the
 *   owner's words are cut: the picture's path, a dropped-reading notice, the triage verdict and the verify tail always
 *   survive, so the chair can open what the owner was looking at and never reads the owner's yes without the verdict
 *   it came under.
 * - **Typing it twice.** One delivery claim per turn is created with `O_EXCL` before anything is typed
 *   (`relayDeliveryClaim.claimDelivery`), so two runs of one turn racing each other type once; the outcome is then
 *   recorded on the turn (`relayStore.markDelivered`), so a retry reports the first delivery.
 * - **Keys inside the owner's words.** Control characters become spaces and the owner's quotes cannot close the quoted
 *   words ({@link relayTurnLine}), so no byte of the steer reaches the terminal as a keystroke.
 * - **A console started outside cmux.** It holds no capability token and cmux's `cmuxOnly` layer refuses it
 *   (`docs/cmux-client/socket-and-measured-facts.md` § 1). Every relay after a `docs-site.sh --refresh` run from
 *   outside cmux is refused that way. So the relay hands the turn to the pinned chair's
 *   courier, a process inside cmux (`./relayCourierStore.ts`), which types this same line with `via: "courier"`;
 *   no courier taking it is `failed` with `courier-unavailable`, the voice says plainly it is NOT in the chat, and
 *   `handover reconcile` names it every pass until it is acted on (`./relayIntake.ts`).
 * - **Why nothing was typed.** A `failed` or `skipped` delivery carries a closed {@link DeliveryRefusal}, so a
 *   reader branches on the class and shows `detail`, cmux's own words.
 */
import type { CmuxProcess, CmuxTarget, CmuxWorkspaceSummary } from "../cmux/client.js";
import { type ComposerReading, readComposer } from "../cmux/composer.js";
import type { ReachWaits } from "../cmux/reach.js";
import { readProcessStarts } from "../fleet/processStarts.js";
import type { CmuxHostReach, CmuxHostSurface } from "../sessionHarness/cmuxHost.js";
import { bareName } from "../sessions/coldProcessClass.js";
import { reportedTabPids } from "../sessions/liveInTab.js";
import type { SupervisorPinDisposition } from "../sessions/supervisorPinStore.js";
import { isSupervisorSession } from "../supervisor/authority.js";
import { claudeHomeDir } from "../supervisor/chairRead.js";
import { type ChairSessionIds, readBoundChairSessionIds } from "../supervisor/chairRecords.js";
import { supervisorSessionLabel, type VisibleSupervisorSession } from "../supervisor/session.js";
import { type ChairHost, chairHostOf } from "./chairHost.js";
import {
  composerRefusal,
  type Delivery,
  type DeliveryRefusal,
  type DeliveryVia,
  deliveryOfDisposition,
  listRefusalOf,
  sendFailureOf,
} from "./deliveryOutcome.js";
import { type RelayLineInput, relayTurnLine } from "./relayTurnLine.js";

/**
 * What a supervisor delivery reads and types through: the inventory, the located workspace's process tree (to see
 * which session runs there), the styled grid and the reach.
 */
export type SupervisorDeliveryHost = Pick<CmuxHostSurface, "listWorkspaces" | "readScreenGrid" | "workspaceTop"> &
  CmuxHostReach;

/**
 * The registered Claude sessions whose own process runs on one of a workspace's pids — `readBoundChairSessionIds` over
 * the real registry and process table in production ({@link realClaudeSessionsOn}), a plain fake in a test.
 */
export type ClaudeSessionsOn = (options: { pids: readonly number[] }) => ChairSessionIds;

/** Why a chair has no cmux workspace to type into before cmux is asked anything: the class and the sentence. */
interface ChairRouteRefusal {
  readonly refusal: Extract<
    DeliveryRefusal,
    "no-pinned-supervisor" | "supervisor-record-unreadable" | "supervisor-not-located"
  >;
  readonly why: string;
}

/** Where a relay would be typed — the located workspace and the recorded session it must be running — or why nowhere. */
export type SupervisorTarget =
  | {
      readonly kind: "located";
      readonly workspace: CmuxWorkspaceSummary;
      readonly session: VisibleSupervisorSession;
    }
  | ({ readonly kind: "none" } & ChairRouteRefusal);

/**
 * Why a chair cannot be typed into through cmux at all, decided off the pin record alone, so no cmux call is made for
 * it: no record is nobody, whatever cmux flags; a record that will not read is unresolved; an app chair is reached
 * only through its own courier.
 *
 * @param chair where the pin record says the chair is hosted (`./chairHost.ts`)
 * @returns the refusal, or `undefined` for a chair cmux hosts
 */
function chairRouteRefusal({ chair }: { chair: ChairHost }): ChairRouteRefusal | undefined {
  switch (chair.kind) {
    case "nobody":
      return {
        refusal: "no-pinned-supervisor",
        why: "no supervisor is recorded — the supervisor pin record is absent, so no workspace is the supervisor whatever cmux flags pinned",
      };
    case "unreadable":
      return {
        refusal: "supervisor-record-unreadable",
        why: `the supervisor pin record will not read (${chair.why}), so who the supervisor is is unresolved`,
      };
    case "app":
      return {
        refusal: "supervisor-not-located",
        why: `the recorded supervisor is a desktop app session (${chair.handle}), reached only through its own courier, never typed into through cmux`,
      };
    case "cmux":
      return undefined;
    default: {
      const never: never = chair;
      return never;
    }
  }
}

/**
 * The workspace the recorded supervisor sits in, located among every live one by the record's workspace id. The id
 * only LOCATES: the caller still has to see the record's session running there ({@link recordedSessionRefusal}).
 * cmux's pin flag and title are never read here.
 *
 * @param chair where the pin record says the chair is hosted
 * @param workspaces every workspace cmux listed
 * @returns the located workspace and the session it must be running, or why a relay has nowhere to be typed
 */
export function supervisorTargetOf({
  chair,
  workspaces,
}: {
  chair: ChairHost;
  workspaces: readonly CmuxWorkspaceSummary[];
}): SupervisorTarget {
  if (chair.kind !== "cmux") {
    // Every chair but a cmux one has a refusal, so this is never undefined.
    return { kind: "none", ...chairRouteRefusal({ chair })! };
  }
  const located = workspaces.find((workspace) => workspace.workspaceId === chair.workspaceId);
  if (located === undefined) {
    return {
      kind: "none",
      refusal: "supervisor-not-located",
      why: `the recorded supervisor's workspace (${chair.workspaceRef}) is not among cmux's live workspaces`,
    };
  }
  return { kind: "located", session: chair.session, workspace: located };
}

/** The sessions seen running in a located workspace, or why they could not be looked for. */
export type ObservedSessions =
  | { readonly kind: "observed"; readonly sessions: readonly VisibleSupervisorSession[] }
  | { readonly kind: "unobserved"; readonly why: string };

/**
 * Why a located workspace must not be typed into because the recorded supervisor's session is not seen in it, decided
 * by the one supervisor decision on each observed session — or `undefined` when the record names one of them.
 *
 * @param disposition the strict pin record the target was located from
 * @param observed the sessions seen running in the located workspace, or why none could be looked for
 * @param target the located workspace and the session the record names
 * @returns the `supervisor-session-unconfirmed` refusal, or `undefined` when the recorded session runs there
 */
export function recordedSessionRefusal({
  disposition,
  observed,
  target,
}: {
  disposition: SupervisorPinDisposition;
  observed: ObservedSessions;
  target: Extract<SupervisorTarget, { kind: "located" }>;
}): { readonly refusal: "supervisor-session-unconfirmed"; readonly why: string } | undefined {
  const recorded = supervisorSessionLabel({ session: target.session });
  const where = target.workspace.workspaceRef;
  if (observed.kind === "unobserved") {
    return {
      refusal: "supervisor-session-unconfirmed",
      why: `the recorded supervisor session (${recorded}) could not be looked for in ${where}: ${observed.why}`,
    };
  }
  if (observed.sessions.some((session) => isSupervisorSession({ disposition, session }))) {
    return undefined;
  }
  let seen = observed.sessions.map((session) => supervisorSessionLabel({ session })).join(", ");
  if (observed.sessions.length === 0) {
    seen =
      target.session.host === "codex" ? "no codex process outside a Claude session" : "no registered Claude session";
  }
  return {
    refusal: "supervisor-session-unconfirmed",
    why: `${where} is the recorded supervisor's workspace, but it runs ${seen}, not the recorded supervisor session (${recorded})`,
  };
}

/** A Codex session's program, by bare name. */
const CODEX_PROGRAM = "codex";

/** A Claude Code session's program, by bare name: a `codex` beneath it is that session's own tool, never a chair. */
const CLAUDE_PROGRAM = "claude";

/**
 * Whether a workspace's process trees hold a `codex` process no Claude session started. MEASURED: a Claude session
 * running a Codex pass holds `claude` → `zsh` → `node` → `node` → `codex`, so a `codex` anywhere in the tree would
 * take a Claude tab for a Codex chair; `ps -axo pid,ppid,comm | grep -i codex`, then walk each `ppid`, shows it.
 *
 * @param trees the workspace's process trees, as cmux reports them
 * @returns whether a Codex session runs there outside every Claude session
 */
function codexOutsideClaude({ trees }: { trees: readonly CmuxProcess[] }): boolean {
  return trees.some((node) => {
    const program = bareName({ name: node.name });
    if (program === CLAUDE_PROGRAM) {
      return false;
    }
    return program === CODEX_PROGRAM || codexOutsideClaude({ trees: node.children });
  });
}

/**
 * Which sessions run in a located workspace. A Claude Code record: the workspace's pids, as cmux reports them, joined
 * to Claude Code's session registry. A Codex record: the record's own thread when a `codex` process runs there outside
 * every Claude session, since no registry these seams read names a Codex thread by pid — the residue the module
 * header states.
 *
 * @param client the cmux host surface's process-tree read
 * @param claudeSessionsOn the registry join, bound to each pid's running process
 * @param target the located workspace and the session the record names
 * @returns the sessions seen, or why none could be looked for
 */
async function observedSessionsIn({
  client,
  claudeSessionsOn,
  target,
}: {
  client: Pick<SupervisorDeliveryHost, "workspaceTop">;
  claudeSessionsOn: ClaudeSessionsOn;
  target: Extract<SupervisorTarget, { kind: "located" }>;
}): Promise<ObservedSessions> {
  const top = await client.workspaceTop({ workspaceId: target.workspace.workspaceId });
  if (top.isErr()) {
    return { kind: "unobserved", why: `its process tree could not be read (${top.error.message})` };
  }
  if (target.session.host === "codex") {
    const seen = codexOutsideClaude({ trees: top.value.trees }) ? [target.session] : [];
    return { kind: "observed", sessions: seen };
  }
  const ids = claudeSessionsOn({ pids: [...reportedTabPids({ report: top.value })] });
  if (ids.kind === "unresolved") {
    return { kind: "unobserved", why: ids.why };
  }
  return {
    kind: "observed",
    sessions: ids.sessions.map(({ sessionId }): VisibleSupervisorSession => ({ host: "claude-code", id: sessionId })),
  };
}

/**
 * The registry join production delivery looks for the recorded session through: Claude Code's own session registry
 * under `claudeHomeDir()`, each record bound to the process running on its pid now (`../supervisor/chairRecords.ts`).
 *
 * @returns the join, reading the registry and the process table on each call
 */
export function realClaudeSessionsOn(): ClaudeSessionsOn {
  return ({ pids }) => readBoundChairSessionIds({ claudeHome: claudeHomeDir(), pids, readStarts: readProcessStarts });
}

/**
 * The delivery for a chair no cmux connection can reach — nobody recorded, a record that will not read, or an app
 * chair — so a caller records it without opening cmux at all.
 *
 * @param disposition the strict pin record
 * @param nowIso the clock, read once
 * @param via which process would have typed it
 * @returns the `skipped` delivery, or `undefined` for a chair cmux hosts
 */
export function deliveryWithoutCmux({
  disposition,
  nowIso,
  via,
}: {
  disposition: SupervisorPinDisposition;
  nowIso: () => string;
  via: DeliveryVia;
}): Delivery | undefined {
  const refused = chairRouteRefusal({ chair: chairHostOf({ disposition }) });
  if (refused === undefined) {
    return undefined;
  }
  return { atIso: nowIso(), detail: `not typed: ${refused.why}`, kind: "skipped", refusal: refused.refusal, via };
}

/**
 * Type one relay's line into the recorded supervisor's chat — or say, as a delivery, why nothing was typed.
 *
 * Never interrupts a running turn, and never throws: every failure is a `skipped` or `failed` delivery,
 * because the row is already on the board and the caller only has to report what happened.
 *
 * @param client the cmux host surface the line is typed through
 * @param disposition the strict pin record, which names the supervisor and locates its workspace
 * @param claudeSessionsOn the registry join that says which sessions run in the located workspace
 * @param turn the relay's slug and words
 * @param waits the reach's injected waits
 * @param nowIso the clock, read once per outcome
 * @param via which process is typing it: the relay's own, or the chair's courier
 * @returns what became of the line
 */
export async function deliverRelayToSupervisor({
  client,
  disposition,
  claudeSessionsOn,
  turn,
  waits,
  nowIso,
  via,
}: {
  client: SupervisorDeliveryHost;
  disposition: SupervisorPinDisposition;
  claudeSessionsOn: ClaudeSessionsOn;
  turn: RelayLineInput;
  waits: ReachWaits;
  nowIso: () => string;
  via: DeliveryVia;
}): Promise<Delivery> {
  return deliverLineToSupervisor({
    claudeSessionsOn,
    client,
    disposition,
    line: relayTurnLine({ turn }),
    nowIso,
    via,
    waits,
  });
}

/**
 * Type one fixed line into the recorded supervisor's chat, under every guard a relay's line gets: the session the pin
 * record names, seen running in the workspace the record locates; a composer the owner is not typing in; never an
 * interrupt; an Enter the paste swallowed pressed once more. The relay's line and the chair's wake
 * (`./chairWakeShell.ts`) are its two senders.
 *
 * @param client the cmux host surface: the inventory through the harness, the process tree, the screen and the
 *   never-interrupting reach
 * @param disposition the strict pin record, which names the supervisor and locates its workspace
 * @param claudeSessionsOn the registry join that says which sessions run in the located workspace
 * @param line the line, already made typeable and bounded by its sender
 * @param waits the reach's injected waits
 * @param nowIso the clock, read once per outcome
 * @param via which process is typing it
 * @returns what became of the line — never a throw
 */
export async function deliverLineToSupervisor({
  client,
  disposition,
  claudeSessionsOn,
  line,
  waits,
  nowIso,
  via,
}: {
  client: SupervisorDeliveryHost;
  disposition: SupervisorPinDisposition;
  claudeSessionsOn: ClaudeSessionsOn;
  line: string;
  waits: ReachWaits;
  nowIso: () => string;
  via: DeliveryVia;
}): Promise<Delivery> {
  const settled = deliveryWithoutCmux({ disposition, nowIso, via });
  if (settled !== undefined) {
    return settled;
  }
  const listed = await client.listWorkspaces();
  if (listed.isErr()) {
    return {
      atIso: nowIso(),
      detail: `cmux could not list workspaces: ${listed.error.message}`,
      kind: "failed",
      refusal: listRefusalOf({ error: listed.error }),
      via,
    };
  }
  const found = supervisorTargetOf({ chair: chairHostOf({ disposition }), workspaces: listed.value });
  if (found.kind === "none") {
    return { atIso: nowIso(), detail: `not typed: ${found.why}`, kind: "skipped", refusal: found.refusal, via };
  }
  const observed = await observedSessionsIn({ claudeSessionsOn, client, target: found });
  const elsewhere = recordedSessionRefusal({ disposition, observed, target: found });
  if (elsewhere !== undefined) {
    return { atIso: nowIso(), detail: `not typed: ${elsewhere.why}`, kind: "skipped", refusal: elsewhere.refusal, via };
  }
  const target: CmuxTarget = { workspaceId: found.workspace.workspaceId };
  const grid = await client.readScreenGrid({ target });
  const composer: ComposerReading = grid.isOk()
    ? readComposer({ grid: grid.value })
    : { kind: "unreadable", reason: grid.error.message };
  const refused = composerRefusal({ composer });
  if (refused !== undefined) {
    return { atIso: nowIso(), detail: `not typed: ${refused.why}`, kind: "skipped", refusal: refused.refusal, via };
  }
  const reached = await client.reachSession({ target, text: line, waits });
  if (reached.isErr()) {
    return sendFailureOf({ atIso: nowIso(), error: reached.error, via });
  }
  return deliveryOfDisposition({
    atIso: nowIso(),
    disposition: reached.value.disposition,
    targetLabel: found.workspace.workspaceRef,
    via,
  });
}
