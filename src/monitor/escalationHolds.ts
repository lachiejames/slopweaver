/**
 * "WHEN IT GETS WORSE", REMEMBERED — one entry per subject whose note the owner asked to keep down until it reads worse,
 * kept in the `hand-escalation-holds` register (`./kindAnswerStore.ts`) and keyed by the card's occurrence base so a
 * re-cut `.2` of the same subject is the same hold.
 *
 * A hold is TYPED: it is offered only where the monitor declares `worsens` (`./registry.ts`), and it carries the
 * number it is held against. The owner's press cannot know that number — the note is drawn, not measured — so a press
 * writes a `pending` hold and the next fired pass that reads the subject records its measure as the baseline,
 * making it `holding`. From then a pass reading the subject STRICTLY worse raises its note and forgets the hold
 * (`./escalationStage.ts`); a pass reading the monitor clear forgets it, since the subject it held is gone.
 *
 * Fail closed, like the mutes (`./noteMutes.ts`): an entry that stands keeps the note down, read or not. This module
 * owns the record's shape and the read of the retired `hand-steps/escalations/` directory, which the register's one-time
 * import is the only caller of.
 */
import { isRecord } from "../lib/parsers.js";
import { err, ok, type Result } from "../lib/result.js";
import { stateHomePaths } from "../stateHome.js";

import { type KindAnswerFileError, MonitorErrors } from "./errors.js";
import { type KindAnswerRead, readRetiredKindAnswers } from "./kindAnswerFiles.js";
import { isMonitorId } from "./registry.js";
import type { MonitorId } from "./types.js";

/** Where a hold stands: waiting for its first measure, or held against one. */
type EscalationState =
  { readonly kind: "pending" } | { readonly kind: "holding"; readonly baseline: number; readonly measuredIso: string };

/** One escalation hold, as the store keeps it. */
export interface EscalationHold {
  /** The card's occurrence base, `mon-<prefix>-<key>` — the subject held. */
  readonly base: string;
  readonly monitorId: MonitorId;
  /** The step whose note the owner pressed it on. */
  readonly stepId: string;
  /** When the owner pressed it, ISO 8601. */
  readonly pressedIso: string;
  readonly state: EscalationState;
}

/**
 * Every hold the retired `hand-steps/escalations/` directory holds, and every file there that would not read — the
 * `hand-escalation-holds` register's one-time import source, and nothing else's.
 *
 * @param home the state home
 * @returns the holds, sorted by subject
 */
export function readEscalationHolds({ home }: { home: string }): KindAnswerRead<EscalationHold> {
  return readRetiredKindAnswers({
    dir: stateHomePaths({ home }).handEscalationHoldsDir,
    label: "monitor escalation hold",
    parse: parseEscalationHold,
  });
}

/**
 * Check one hold record — a retired file's, or an entry of the `hand-escalation-holds` store row
 * (`./kindAnswerStore.ts`). A record naming a subject other than its key is refused.
 *
 * @param object what the record held
 * @param key the occurrence base its file name or entry key says
 * @param path where the record sits, named in a refusal
 * @returns the hold, or why it would not read
 */
export function parseEscalationHold({
  object,
  key,
  path,
}: {
  object: Record<string, unknown>;
  key: string;
  path: string;
}): Result<EscalationHold, KindAnswerFileError> {
  const { base, monitorId, stepId, pressedIso, state } = object;
  const refuse = ({ cause }: { cause: string }): Result<EscalationHold, KindAnswerFileError> =>
    err(MonitorErrors.kindAnswerStore({ cause, path }));
  if (base !== key) {
    return refuse({ cause: `the record names subject ${String(base)}, not its file's ${key}` });
  }
  if (typeof monitorId !== "string" || !isMonitorId(monitorId)) {
    return refuse({ cause: `"${String(monitorId)}" is not a declared monitor` });
  }
  if (typeof stepId !== "string" || stepId.length === 0) {
    return refuse({ cause: "the record names no step" });
  }
  if (typeof pressedIso !== "string" || Number.isNaN(Date.parse(pressedIso))) {
    return refuse({ cause: "the record's press instant is not a date" });
  }
  const checked = escalationStateOf({ state });
  if (checked === undefined) {
    return refuse({ cause: "the record's state is neither pending nor holding against a number" });
  }
  return ok({ base: key, monitorId, pressedIso, state: checked, stepId });
}

/**
 * A stored state, checked.
 *
 * @param state the record's `state` field as parsed
 * @returns the state, or undefined when it is neither shape
 */
function escalationStateOf({ state }: { state: unknown }): EscalationState | undefined {
  if (!isRecord(state)) {
    return undefined;
  }
  const { kind, baseline, measuredIso } = state;
  if (kind === "pending") {
    return { kind: "pending" };
  }
  const measured = typeof measuredIso === "string" && !Number.isNaN(Date.parse(measuredIso));
  if (kind === "holding" && typeof baseline === "number" && Number.isFinite(baseline) && measured) {
    return { baseline, kind: "holding", measuredIso };
  }
  return undefined;
}
