/**
 * The runtime home registers: the small singleton registers, the Codex sign-in observations, the retired cmux
 * state files, and the fleet and org-health registers — import-only files whose store rows are the authority.
 *
 * Spread second into `HOME_REGISTERS` (`../homeRegisters.ts`); a new row of this category goes here.
 */
import type { HomeRegister, HomeRegisterPathKey, HomeShape } from "../homeRegisters.js";

/**
 * One of the six hand-step files whose store home is one `singleton_register` row: imported once, then inert, still
 * measured while it is on disk.
 *
 * @param kind what a reader calls it
 * @param pathKey which `stateHomePaths()` field holds it
 * @param relativePath where it sits under the home, for display
 * @param shape how its records are counted
 * @param id the singleton row it is imported into
 * @returns the register row
 */
function handSingletonRegister({
  kind,
  pathKey,
  relativePath,
  shape,
  id,
}: {
  kind: string;
  pathKey: HomeRegisterPathKey;
  relativePath: string;
  shape: HomeShape;
  id: string;
}): HomeRegister {
  return {
    kind,
    measure: "walk",
    pathKey,
    relativePath,
    rowFilter: { column: "id", value: id },
    shape,
    table: "singleton_register",
    tier: "durable",
    unmirroredBecause: undefined,
  };
}

/** The hand-step files beside the register whose store home is a singleton row each (`../schema/singletonRegister.ts`). */
const HAND_SINGLETON_REGISTERS: readonly HomeRegister[] = [
  handSingletonRegister({
    id: "hand-push-state",
    kind: "hand-step push ledger",
    pathKey: "handPushedJsonl",
    relativePath: "hand-steps/pushed.jsonl",
    shape: "jsonl",
  }),
  handSingletonRegister({
    id: "hand-snoozes",
    kind: "hand-step snoozes",
    pathKey: "handSnoozesDir",
    relativePath: "hand-steps/snoozes",
    shape: "directory",
  }),
  handSingletonRegister({
    id: "hand-later-presses",
    kind: "hand-step Later presses",
    pathKey: "handLaterPressesDir",
    relativePath: "hand-steps/later",
    shape: "directory",
  }),
  handSingletonRegister({
    id: "hand-note-mutes",
    kind: "monitor note mutes",
    pathKey: "handNoteMutesDir",
    relativePath: "hand-steps/mutes",
    shape: "directory",
  }),
  handSingletonRegister({
    id: "hand-escalation-holds",
    kind: "escalation holds",
    pathKey: "handEscalationHoldsDir",
    relativePath: "hand-steps/escalations",
    shape: "directory",
  }),
  handSingletonRegister({
    id: "hand-fleet-health-shown",
    kind: "fleet-health note memory",
    pathKey: "fleetHealthShownJson",
    relativePath: "hand-steps/fleet-health-shown.json",
    shape: "file",
  }),
];

/** The runtime registers, in the order `HOME_REGISTERS` reports them. */
export const RUNTIME_REGISTERS: readonly HomeRegister[] = [
  // The small registers share `singleton_register` with the identity roster (`./coreRegisters.ts`), one row each
  // keyed by `id`; each file is imported once and then inert (`src/store/singletonRegister.ts`), still measured
  // while on disk.
  {
    kind: "gmail triage rules",
    measure: "walk",
    pathKey: "gmailTriageRulesJson",
    relativePath: "gmail-triage-rules.json",
    rowFilter: { column: "id", value: "gmail-triage-rules" },
    shape: "file",
    table: "singleton_register",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    kind: "recorded browser profile",
    measure: "walk",
    pathKey: "browserJson",
    relativePath: "browser.json",
    rowFilter: { column: "id", value: "browser-profile" },
    shape: "file",
    table: "singleton_register",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    kind: "Alignment board projection",
    measure: "walk",
    pathKey: "alignmentBoardJson",
    relativePath: "alignment-board.json",
    rowFilter: { column: "id", value: "alignment-board-projection" },
    shape: "file",
    table: "singleton_register",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // `claude watch`'s rotation record and store identities: imported once (`src/claude/watchState.ts`), then inert.
    kind: "claude watch state",
    measure: "walk",
    pathKey: "claudeRotationStateImportJson",
    relativePath: "claude-accounts/rotation-state.json",
    rowFilter: { column: "id", value: "claude-watch-state" },
    shape: "file",
    table: "singleton_register",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // Every plan-limit reading the watch took: imported once by line (`src/claude/drawdownJournalStoreRows.ts`),
    // then the table is the authority, still measured while the retired file is on disk.
    kind: "claude drawdown journal",
    measure: "walk",
    pathKey: "claudeDrawdownImportJsonl",
    relativePath: "claude-accounts/drawdown.jsonl",
    shape: "jsonl",
    table: "claude_drawdown_event",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    kind: "stale-seat notices",
    measure: "walk",
    pathKey: "staleSeatNoticesJson",
    relativePath: "stale-seat-notices.json",
    rowFilter: { column: "id", value: "stale-seat-notices" },
    shape: "file",
    table: "singleton_register",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // The store rows are the authority; a file here is only what a row is imported from once, and is never
    // written (`src/codex/signInRecordStore.ts`), still measured because an install that predates the store holds it.
    kind: "Codex sign-in observations",
    measure: "walk",
    pathKey: "codexSignInDir",
    relativePath: "codex-signin",
    shape: "directory",
    table: "codex_sign_in_observation",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // Retired: nothing writes it. The first read on a home with no row imports it, with the cursor file
    // below, into the `session-watch` row (`src/cmux/eventState/`); still measured while it is on disk.
    kind: "cmux session-watch fold",
    measure: "walk",
    pathKey: "cmuxSessionActivityJson",
    relativePath: "cmux-session-activity.json",
    rowFilter: { column: "consumer", value: "session-watch" },
    shape: "file",
    table: "cmux_event_state",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // Retired the same way. It once served both verbs; each now imports it into its own row, so the
    // `cmux events` row is the one counted here and the fold above claims the other.
    kind: "cmux event cursor",
    measure: "walk",
    pathKey: "cmuxEventCursorJson",
    relativePath: "cmux-event-cursor.json",
    rowFilter: { column: "consumer", value: "cmux-events" },
    shape: "file",
    table: "cmux_event_state",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // The table is the authority: the register and its retirement sidecar are imported once, witnessed
    // (`src/hand/registerPort.ts`), and never read as the register again. Still measured, because a home that
    // predates the store holds them.
    kind: "hand-step register",
    measure: "walk",
    pathKey: "handStepsJsonl",
    relativePath: "hand-steps/steps.jsonl",
    shape: "jsonl",
    table: "hand_step_event",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // Import-only, as the fleet's journals are: the store rows are the authority from the first read or record on,
    // and nothing writes the file (`src/browser/breakGlassPort.ts`); still measured while it is on disk.
    kind: "browser break-glass grants",
    measure: "walk",
    pathKey: "browserBreakGlassJsonl",
    relativePath: "ledgers/browser-break-glass.jsonl",
    shape: "jsonl",
    table: "browser_break_glass_grant",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // The pictures the register names, imported once by digest (`src/hand/shotHomeImport.ts`) into the table that
    // commits each beside its posting; nothing writes the directory again.
    kind: "hand-step pictures",
    measure: "walk",
    pathKey: "handShots",
    relativePath: "hand-steps/shots",
    shape: "directory",
    table: "hand_step_shot",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  ...HAND_SINGLETON_REGISTERS,
  {
    // The courier's boot-refusal claims, one empty file per card: imported once by name into the keyed register
    // (`src/talk/bootRefusalClaimHomeImport.ts`), then the rows are the authority; nothing writes the directory again.
    kind: "talk boot-refusal claims",
    measure: "walk",
    pathKey: "talkBootRefusalClaims",
    relativePath: "talk/boot-refusals",
    rowFilter: { column: "register", value: "talk-boot-refusal-claims" },
    shape: "directory",
    table: "keyed_register",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // The three fleet registers are pre-store files: the store rows are the authority, the two journals imported once
    // and the capacity file never read, and nothing projects back (`src/fleet/port.ts`). Still measured, because a
    // home that predates the store holds them.
    kind: "fleet capacity",
    measure: "walk",
    pathKey: "fleetConfigJson",
    relativePath: "fleet/config.json",
    shape: "file",
    table: "fleet_config",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    kind: "fleet recovery journal",
    measure: "walk",
    pathKey: "fleetResumeJsonl",
    relativePath: "fleet/resume.jsonl",
    rowFilter: { column: "journal", value: "resume" },
    shape: "jsonl",
    table: "fleet_journal_event",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    kind: "cmux revive journal",
    measure: "walk",
    pathKey: "cmuxReviveJsonl",
    relativePath: "fleet/cmux-revive.jsonl",
    rowFilter: { column: "journal", value: "cmux-revive" },
    shape: "jsonl",
    table: "fleet_journal_event",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // The three org-health registers are IMPORT-ONLY files, as the fleet's are: the store rows are the authority from
    // the first read on, and nothing projects back (`src/orgHealth/port.ts`).
    kind: "incident snapshot",
    measure: "walk",
    pathKey: "orgHealthIncidentsJson",
    relativePath: "org-health/incidents.json",
    shape: "file",
    table: "org_health_incident",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    kind: "incident sightings",
    measure: "walk",
    pathKey: "orgHealthSightingsJson",
    relativePath: "org-health/sightings.json",
    shape: "file",
    table: "org_health_sighting",
    tier: "durable",
    unmirroredBecause: undefined,
  },
  {
    // The import marker shares the table, so only the presses are counted against the file's lines.
    kind: "incident acknowledgements",
    measure: "walk",
    pathKey: "orgHealthAcknowledgementsJsonl",
    relativePath: "org-health/acknowledgements.jsonl",
    rowFilter: { column: "kind", value: "acknowledgement" },
    shape: "jsonl",
    table: "org_health_acknowledgement",
    tier: "durable",
    unmirroredBecause: undefined,
  },
];
