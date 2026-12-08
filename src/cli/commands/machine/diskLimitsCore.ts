/**
 * `machine disk-limits`'s argv parser and flag list. Pure, so every invalid invocation is refused before the volume
 * or the setting is read, and the help-truth ratchet reads the flag list without importing the command.
 */
import { err, ok, type Result } from "#lib/result.js";

import { checkLimitPair } from "../../../live/machine/diskLimits.js";
import { type FlagSpec, parseFlags } from "../../parseFlags.js";

const DISK_LIMITS_STRINGS = ["hold-gb", "home", "reclaim-gb"] as const;
const DISK_LIMITS_BOOLEANS = ["json"] as const;
const DISK_LIMITS_FLAGS: FlagSpec = { boolean: DISK_LIMITS_BOOLEANS, string: DISK_LIMITS_STRINGS };

/** `--`-prefixed `disk-limits` flags, sorted, for the help-truth ratchet. */
export const MACHINE_DISK_LIMITS_FLAG_NAMES: readonly string[] = [...DISK_LIMITS_STRINGS, ...DISK_LIMITS_BOOLEANS]
  .map((name) => `--${name}`)
  .toSorted();

/**
 * What one invocation asks for.
 *
 * @internal
 */
export type DiskLimitsAction =
  | { readonly kind: "clear" }
  | { readonly kind: "read" }
  | { readonly kind: "set"; readonly holdGb: number; readonly reclaimGb: number };

/** A parsed `disk-limits` invocation. */
export interface DiskLimitsArgs {
  readonly action: DiskLimitsAction;
  /** The `--home` given, or `undefined` for the ambient state home. */
  readonly home: string | undefined;
  readonly json: boolean;
}

/** Why an invocation was refused before anything was read; `problems` holds every line to print. */
export type DiskLimitsArgsError =
  | { readonly code: "FLAGS_INVALID"; readonly problems: readonly string[] }
  | { readonly code: "TOO_MANY_SUBCOMMANDS"; readonly problems: readonly string[] }
  | { readonly code: "NUMBERS_OUTSIDE_SET"; readonly problems: readonly string[] }
  | { readonly code: "UNKNOWN_SUBCOMMAND"; readonly problems: readonly string[]; readonly subcommand: string }
  | { readonly code: "SET_NEEDS_BOTH"; readonly problems: readonly string[] }
  | { readonly code: "PAIR_INVALID"; readonly problems: readonly string[] };

/** The one way each {@link DiskLimitsArgsError} is built. */
export const DiskLimitsArgsErrors = {
  flagsInvalid: ({ problems }: { problems: readonly string[] }): DiskLimitsArgsError => ({
    code: "FLAGS_INVALID",
    problems,
  }),
  numbersOutsideSet: (): DiskLimitsArgsError => ({
    code: "NUMBERS_OUTSIDE_SET",
    problems: ["--hold-gb and --reclaim-gb belong to set"],
  }),
  pairInvalid: ({ problems }: { problems: readonly string[] }): DiskLimitsArgsError => ({
    code: "PAIR_INVALID",
    problems,
  }),
  setNeedsBoth: (): DiskLimitsArgsError => ({
    code: "SET_NEEDS_BOTH",
    problems: ["set needs both --hold-gb <n> and --reclaim-gb <n>"],
  }),
  tooManySubcommands: ({ count }: { count: number }): DiskLimitsArgsError => ({
    code: "TOO_MANY_SUBCOMMANDS",
    problems: [`name at most one subcommand, got ${String(count)}`],
  }),
  unknownSubcommand: ({ subcommand }: { subcommand: string }): DiskLimitsArgsError => ({
    code: "UNKNOWN_SUBCOMMAND",
    problems: [`unknown subcommand ${subcommand} — set or clear`],
    subcommand,
  }),
} as const;

/** A whole-number flag value as a number, or the raw text when it is not one, so the pair check names it. */
function gbValue({ text }: { text: string }): number | string {
  return /^\d+$/u.test(text) ? Number(text) : text;
}

/**
 * Parse `machine disk-limits`'s argv: no subcommand reads, `set` takes both numbers together, `clear` takes neither.
 *
 * @param rest the argv after the verb
 * @returns the invocation, or why it was refused
 */
export function parseMachineDiskLimitsArgs({
  rest,
}: {
  rest: readonly string[];
}): Result<DiskLimitsArgs, DiskLimitsArgsError> {
  const parsed = parseFlags({ allowPositionals: true, args: rest, spec: DISK_LIMITS_FLAGS });
  if (parsed.isErr()) {
    return err(DiskLimitsArgsErrors.flagsInvalid({ problems: parsed.error }));
  }
  const { positionals, values } = parsed.value;
  const home = typeof values["home"] === "string" ? values["home"] : undefined;
  if (home === "") {
    // `--home=` names no directory; refused here, before df or the setting file is read against an empty path.
    return err(DiskLimitsArgsErrors.flagsInvalid({ problems: ["--home needs a directory, got an empty value"] }));
  }
  const json = values["json"] === true;
  const holdText = values["hold-gb"];
  const reclaimText = values["reclaim-gb"];
  const anyNumber = typeof holdText === "string" || typeof reclaimText === "string";
  if (positionals.length > 1) {
    return err(DiskLimitsArgsErrors.tooManySubcommands({ count: positionals.length }));
  }
  const sub = positionals[0];
  if (sub === undefined || sub === "clear") {
    if (anyNumber) {
      return err(DiskLimitsArgsErrors.numbersOutsideSet());
    }
    return ok({ action: { kind: sub === "clear" ? "clear" : "read" }, home, json });
  }
  if (sub !== "set") {
    return err(DiskLimitsArgsErrors.unknownSubcommand({ subcommand: sub }));
  }
  if (typeof holdText !== "string" || typeof reclaimText !== "string") {
    return err(DiskLimitsArgsErrors.setNeedsBoth());
  }
  const holdGb = gbValue({ text: holdText });
  const reclaimGb = gbValue({ text: reclaimText });
  const pair = checkLimitPair({ holdGb, reclaimGb });
  if (pair.isErr()) {
    return err(DiskLimitsArgsErrors.pairInvalid({ problems: pair.error }));
  }
  return ok({ action: { holdGb: Number(holdGb), kind: "set", reclaimGb: Number(reclaimGb) }, home, json });
}
