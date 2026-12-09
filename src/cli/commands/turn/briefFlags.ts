/**
 * `turn brief`'s execution-context flags — `--mode` and `--host` — validated before anything is read or written,
 * so a typo is a usage error rather than a brief judged under rules nobody asked for.
 */
import type { TurnInvocationMode } from "../../../live/turn/judgement.js";
import { detectSupervisorSession, type VisibleSessionHost } from "../../../supervisor/session.js";
import { str, TURN_BRIEF_USAGE } from "./core.js";

/**
 * The `--mode` flag, validated rather than coerced — an unrecognised value is a usage error, never silently
 * defaulted, because a caller that typed `continous-drain` deserves to be told so rather than getting
 * `single-turn`'s admissibility rules by accident.
 *
 * @param values the parsed flag values
 * @returns the invocation mode (defaulting to `single-turn`), or the one reason the given value is invalid
 */
function invocationModeFromFlags({
  values,
}: {
  values: Readonly<Record<string, string | boolean>>;
}): { readonly mode: TurnInvocationMode } | { readonly error: string } {
  const raw = str({ key: "mode", values });
  if (raw === undefined) {
    return { mode: "single-turn" };
  }
  if (raw === "continuous-drain" || raw === "single-turn") {
    return { mode: raw };
  }
  return { error: `--mode must be \`continuous-drain\` or \`single-turn\`, but got \`${raw}\`` };
}

/**
 * The visible host actually judging this brief — `--host` overrides detection, for the rare case (or a
 * test) with no `CLAUDE_CODE_SESSION_ID`/`CODEX_THREAD_ID` set. `explicit` has no model behind it, so a
 * detected `explicit` session maps to Claude Code.
 *
 * @param values the parsed flag values
 * @returns the visible host, or the one reason neither the override nor detection resolved one
 */
function visibleSessionHostOfFlags({
  values,
}: {
  values: Readonly<Record<string, string | boolean>>;
}): { readonly host: VisibleSessionHost } | { readonly error: string } {
  const override = str({ key: "host", values });
  if (override !== undefined) {
    return override === "claude-code" || override === "codex"
      ? { host: override }
      : { error: `--host must be \`claude-code\` or \`codex\`, but got \`${override}\`` };
  }
  const detection = detectSupervisorSession({ env: process.env });
  if (detection.kind === "missing") {
    return {
      error:
        "turn brief: no visible supervisor session was found — start this command inside Claude Code or Codex, or pass --host explicitly",
    };
  }
  if (detection.kind === "ambiguous") {
    return {
      error:
        "turn brief: both a Claude Code and a Codex session variable are set, so the visible supervisor is ambiguous",
    };
  }
  return { host: detection.session.host === "codex" ? "codex" : "claude-code" };
}

/**
 * The `--mode`/`--host` pair, resolved together so `./brief.ts`'s `runTurnBriefWith` stays a flat sequence of
 * refusals.
 *
 * @param values the parsed flag values
 * @returns the invocation mode and visible host, or the first reason either did not resolve
 */
export function executionContextFromFlags({
  values,
}: {
  values: Readonly<Record<string, string | boolean>>;
}): { readonly mode: TurnInvocationMode; readonly host: VisibleSessionHost } | { readonly error: string } {
  const modeOutcome = invocationModeFromFlags({ values });
  if ("error" in modeOutcome) {
    return { error: `${modeOutcome.error}\n${TURN_BRIEF_USAGE}` };
  }
  const hostOutcome = visibleSessionHostOfFlags({ values });
  if ("error" in hostOutcome) {
    return { error: hostOutcome.error };
  }
  return { host: hostOutcome.host, mode: modeOutcome.mode };
}
