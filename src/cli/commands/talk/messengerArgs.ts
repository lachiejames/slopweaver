/**
 * Every `talk messenger` invocation, parsed — split from `./args.ts` for the reason `./logArgs.ts` is: one verb's
 * flag spec and parser beside each other, which the help-truth ratchet compares against the printed usage.
 *
 * No `--typed`: the Messenger is typed by definition. No `--test-instance`: the desktop test instance keeps
 * `talk offer --typed --test-instance e2e`, which is ChatGPT-only and can never open or reuse the owner's Claude card.
 */
import { err, ok, type Result } from "../../../lib/result.js";
import { type FlagSpec, parseFlags } from "../../parseFlags.js";
import { flagNames, stringOf } from "./flagValues.js";

/** The flags `talk messenger` accepts. */
const MESSENGER_FLAGS = {
  boolean: ["json"],
  string: ["home"],
} satisfies FlagSpec;

/** `--`-prefixed, for the help-truth ratchet. */
export const TALK_MESSENGER_FLAG_NAMES: readonly string[] = flagNames({ spec: MESSENGER_FLAGS });

/** A parsed `talk messenger` invocation. */
export interface MessengerArgs {
  /** The state home `--home` named, `undefined` for this machine's own. */
  readonly home: string | undefined;
  readonly json: boolean;
}

/**
 * Parse a `talk messenger` invocation.
 *
 * @param rest the argv after the verb
 * @returns the parsed arguments, or every usage problem found
 */
export function parseMessengerArgs({ rest }: { rest: readonly string[] }): Result<MessengerArgs> {
  const parsed = parseFlags({ args: rest, spec: MESSENGER_FLAGS });
  if (parsed.isErr()) {
    return err(parsed.error);
  }
  const { values } = parsed.value;
  return ok({ home: stringOf({ value: values["home"] }), json: values["json"] === true });
}
