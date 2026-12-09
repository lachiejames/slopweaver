/**
 * `slopweaver turn freeze` — turn a failed turn's own files into a committable REPLAY FIXTURE.
 *
 * A turn that went wrong has already left everything needed to re-run it: its ask-lifecycle rows, its brief,
 * its dispatch record, its reviewer's record and verdict, and the answer it composed. Nothing read any of
 * that, so every incident was re-litigated from a transcript and remembered rather than tested. This verb
 * freezes the set, redacts it through `../../../live/turn/freeze/redact.ts`'s allowlist, and writes a
 * fixture the replay lane points a real verb at — the lane is described in
 * `.claude/rules/testing.md` § the replay lane.
 *
 * ## It REFUSES rather than emitting a leaky fixture
 *
 * The output is git-tracked, so it is scanned by the public hygiene gate and the private denylist on every
 * push. This verb runs that exact scanner over everything it just wrote, and on any hit deletes the output
 * and exits non-zero. Discovering a leak at `git push` — after the bytes are already in a commit — is the
 * expensive version of the same finding.
 *
 * ## `--through` and `--not-after` are what make it a REPLAY fixture
 *
 * Frozen whole, a dispatch-orphan ask carries the `dispatch-failed` row the pre-fix code wrote,
 * and replaying today's sweep over it only proves the sweep can read a bad event. Frozen
 * `--through dispatched`, it is the state at the moment before the defect fired, and the real verb's
 * behaviour over THAT is the thing under test.
 *
 * `--not-after <iso>` is the same cut for a defect that fired BETWEEN two lifecycle events, where no kind
 * can name the moment before it. Measured on one ask: four lifecycle rows, and
 * the worker died 49 minutes after the third with two reviewer rounds behind it. `--through dispatched`
 * there closes the window before the worker's rounds and cuts off every round the turn actually spent — the exact records the
 * incident is about. The instant is also what a replay judges the fixture by, so a fixture cut at the moment
 * of death has a clock at the moment of death.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { logger } from "../../../lib/logger.js";
import { installedTreeRoot } from "../../../lib/pluginRoot.js";
import { err, ok, type Result } from "../../../lib/result.js";
import { parseAskArgument } from "../../../live/ask/askArgument.js";
import { type SelectedEvents, selectAskEvents } from "../../../live/turn/freeze/fixture.js";
import { stageTurnRecords } from "../../../live/turn/freeze/stage.js";
import { type TurnStores, turnStores } from "../../../live/turn/ports.js";
import { REGISTER_RELATIVE_PATH } from "../../../reflect/registerDoc.js";
import { loadRegister } from "../../../reflect/registerPages.js";
import { createFsReader } from "../../../reflect/substrate.js";
import { defineCommand } from "../../defineCommand.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../exitCodes.js";
import { resolveHome } from "../../optionParsers.js";
import { type ParsedFlags, parseFlags } from "../../parseFlags.js";
import { freezeSlug, requiredFreezeFlagProblems, str, TURN_FREEZE_FLAG_SPEC } from "./core.js";
import { writeScanned } from "./freezeWrite.js";
import { TURN_FREEZE_USAGE } from "./usage.js";

/** Where this verb's own arguments start in `process.argv`: `[node, cli, turn, freeze, …]`, so FOUR. */
const VERB_ARG_OFFSET = 4;

/**
 * Parse the verb's argv tail. Pure — no filesystem, no network, so a bad flag is refused before any effect.
 *
 * @param rest the argv tail after `turn freeze`
 * @returns the parsed flags, or the rejections
 */
export function parseTurnFreezeArgs({ rest }: { rest: readonly string[] }): Result<ParsedFlags> {
  return parseFlags({
    args: rest,
    spec: { boolean: [...TURN_FREEZE_FLAG_SPEC.boolean], string: [...TURN_FREEZE_FLAG_SPEC.string] },
  });
}

/**
 * Run the freeze verb.
 *
 * @param argv the FULL process argv — the router passes it whole, and the tail starts at {@link VERB_ARG_OFFSET}
 * @returns the process exit code
 */
export async function runTurnFreeze(argv: readonly string[]): Promise<number> {
  const rest = argv.slice(VERB_ARG_OFFSET);
  if (rest.includes("--help") || rest.includes("-h")) {
    logger.out({ line: TURN_FREEZE_USAGE });
    return EXIT_OK;
  }
  const parsed = parseTurnFreezeArgs({ rest });
  if (parsed.isErr()) {
    for (const error of parsed.error) {
      logger.error({ msg: error });
    }
    logger.error({ msg: TURN_FREEZE_USAGE });
    return EXIT_USAGE;
  }
  const values = parsed.value.values;
  const required = requiredFlags({ values });
  if (required === undefined) {
    return EXIT_USAGE;
  }
  const { identity, incident, out, slug } = required;
  const regresses = declaredClasses({ raw: str({ key: "regresses", values }) });
  if (regresses === undefined) {
    return EXIT_USAGE;
  }
  const notAfter = notAfterInstant({ raw: str({ key: "not-after", values }) });
  if (notAfter === undefined) {
    return EXIT_USAGE;
  }
  return freezeAsk({
    home: resolveHome({ named: str({ key: "home", values }) }),
    identity,
    incident,
    notAfter: notAfter.instant,
    out,
    regresses,
    slug,
    stores: turnStores(),
    through: str({ key: "through", values }),
  });
}

/**
 * {@link parseRegresses}, with its rejections already printed.
 *
 * Split out so {@link runTurnFreeze} stays one straight line of flag reads — the print-then-fail loop is the
 * same three lines every other flag here would need, and inlining it pushed that function over the
 * cognitive-complexity ceiling.
 *
 * @param raw the flag's comma-separated value, or `undefined` when it was not given
 * @returns the declared class names, or `undefined` once the rejections have been reported
 */
function declaredClasses({ raw }: { raw: string | undefined }): readonly string[] | undefined {
  const parsed = parseRegresses({ raw });
  if (parsed.isOk()) {
    return parsed.value;
  }
  for (const error of parsed.error) {
    logger.error({ msg: error });
  }
  return undefined;
}

/**
 * Read `--regresses` into the register class names it declares, refusing one the register does not carry.
 *
 * A class name is checked because the field exists to JOIN two registers, and a typo would produce a fixture
 * that silently regresses nothing — the `register-bindings` gate would then refuse every later run over a
 * defect committed here. Refusing at the freeze is the cheaper end.
 *
 * It fails OPEN when any page of the register reads with a problem — absent, opening the wrong section,
 * unlisted, or holding a row the parser could not read. Freezing is the time-critical act during an
 * incident — `.claude/rules/testing.md` says to freeze BEFORE anything cleans the record set up — so an
 * unreadable doc must not be what stops it, and checking against the pages that did read would reject a real
 * class whose page is the absent or misread one. The gate is where an unjoinable value is caught for good.
 *
 * An empty value is the same as omitting the flag, rather than its own refusal. `--regresses ""` says the
 * turn regresses no named class, which is what omitting it says, and the field is optional either way — so a
 * second failure message here would buy nothing and would grow this directory's plain-error-shape count.
 *
 * @param raw the flag's comma-separated value, or `undefined` when it was not given
 * @returns the declared class names, or every rejection
 */
function parseRegresses({ raw }: { raw: string | undefined }): Result<readonly string[]> {
  if (raw === undefined) {
    return ok([]);
  }
  const names = raw
    .split(",")
    .map((name) => name.trim())
    .filter((name) => name.length > 0);
  if (names.length === 0) {
    return ok([]);
  }
  const registerPath = join(installedTreeRoot({ importMetaUrl: import.meta.url }), REGISTER_RELATIVE_PATH);
  const register = loadRegister({ parentPath: registerPath, reader: createFsReader() });
  if (register.unread.length > 0) {
    logger.error({ msg: `--regresses not checked: the register reads with problems on ${register.unread.join(", ")}` });
    return ok(names);
  }
  const unknown = names.filter((name) => !register.doc.classes.some((c) => c.name === name));
  if (unknown.length > 0) {
    return err(unknown.map((name) => `--regresses names \`${name}\`, which ${REGISTER_RELATIVE_PATH} does not carry`));
  }
  return ok(names);
}

/**
 * The three flags a freeze cannot run without, with every rejection already printed.
 *
 * One function rather than three checks inline, for the reason {@link declaredClasses} gives: a
 * print-then-fail branch per flag is what pushed {@link runTurnFreeze} over the cognitive-complexity
 * ceiling, and its flag reads are meant to be one straight line each. Every missing or empty flag is named in
 * one pass rather than the first one aborting, because a caller fixing them one at a time pays a run per flag.
 *
 * @param values the parsed flag values
 * @returns the three flags, with `--ask` already split and `--out`'s own directory name, or `undefined` once the
 *   rejections are reported
 */
function requiredFlags({ values }: { values: Readonly<Record<string, string | boolean>> }):
  | {
      readonly identity: { channel: string; messageTs: string };
      readonly incident: string;
      readonly out: string;
      readonly slug: string;
    }
  | undefined {
  const ask = str({ key: "ask", values });
  const out = str({ key: "out", values });
  const incident = str({ key: "incident", values });
  const problems = requiredFreezeFlagProblems({ ask, incident, out });
  if (ask === undefined || out === undefined || incident === undefined || problems.length > 0) {
    logger.error({ msg: problems.join("\n") });
    logger.error({ msg: TURN_FREEZE_USAGE });
    return undefined;
  }
  const identity = parseAskArgument({ ask });
  if (identity === undefined) {
    logger.error({ msg: `--ask must read <channel>/<messageTs>, got ${ask}` });
    return undefined;
  }
  const slug = freezeSlug({ incident, out, slug: str({ key: "slug", values }) });
  if (slug.isErr()) {
    logger.error({ msg: slug.error.join("; ") });
    return undefined;
  }
  return { identity, incident, out, slug: slug.value };
}

/**
 * Read `--not-after`, with its rejection already printed.
 *
 * Wrapped rather than inlined for the same reason {@link declaredClasses} is: a print-then-fail branch
 * inside {@link runTurnFreeze} pushes that function over the cognitive-complexity ceiling, and the flag
 * reads there are meant to be one straight line each.
 *
 * @param raw the flag's value, or `undefined` when it was not given
 * @returns the instant to use — `undefined` INSIDE the wrapper when the flag was absent, and the wrapper
 *   itself `undefined` once a rejection has been reported
 */
function notAfterInstant({ raw }: { raw: string | undefined }): { readonly instant: string | undefined } | undefined {
  if (raw === undefined) {
    return { instant: undefined };
  }
  if (Number.isNaN(Date.parse(raw))) {
    logger.error({ msg: `--not-after must read as an ISO instant, got ${raw}` });
    return undefined;
  }
  return { instant: raw };
}

/**
 * The ask's own lifecycle lines, cut by `--through` and `--not-after`, with the refusal already printed when the
 * ledger will not read or holds none for the ask.
 *
 * @param home the live state home the ask ledger is read under
 * @param identity the ask's channel and addressing timestamp
 * @param notAfter the instant the window closes at, or `undefined` to keep the whole log
 * @param stores the ask ledgers the lifecycle is read from
 * @param through the last lifecycle kind to keep, or `undefined` to keep the whole log
 * @returns the selected lines, or `undefined` once a refusal was printed
 */
async function keptAskEvents({
  home,
  identity,
  notAfter,
  stores,
  through,
}: {
  home: string;
  identity: { channel: string; messageTs: string };
  notAfter: string | undefined;
  stores: TurnStores;
  through: string | undefined;
}): Promise<SelectedEvents | undefined> {
  const log = await stores.askLedgers.asks.readAll({ home });
  if (log.isErr()) {
    logger.error({ msg: `turn freeze: ${log.error.message}` });
    return undefined;
  }
  const selected = selectAskEvents({
    channel: identity.channel,
    messageTs: identity.messageTs,
    notAfter,
    text: log.value,
    through,
  });
  if (selected.kept.length === 0) {
    logger.error({ msg: `no lifecycle events for ${identity.channel}/${identity.messageTs} in ${home}'s store` });
    return undefined;
  }
  return selected;
}

/**
 * Freeze one ask: read, redact, scan, write.
 *
 * @param home the live state home to read the record set from
 * @param identity the ask's channel and addressing timestamp, as they appear on disk
 * @param incident what went wrong, in the freezer's own words
 * @param notAfter the instant the record set's window closes at, or `undefined` to derive it from the log
 * @param out the directory to write the fixture into
 * @param slug the fixture's own name
 * @param stores the turn records and the ask ledgers the record set is read from
 * @param through the last lifecycle kind to keep, or `undefined` to keep the whole log
 * @returns the process exit code
 */
async function freezeAsk({
  home,
  identity,
  incident,
  notAfter,
  out,
  regresses,
  slug,
  stores,
  through,
}: {
  home: string;
  identity: { channel: string; messageTs: string };
  incident: string;
  notAfter: string | undefined;
  out: string;
  regresses: readonly string[];
  slug: string;
  stores: TurnStores;
  through: string | undefined;
}): Promise<number> {
  const selected = await keptAskEvents({ home, identity, notAfter, stores, through });
  if (selected === undefined) {
    return EXIT_ERROR;
  }
  const recordSet = mkdtempSync(join(tmpdir(), "sw-freeze-"));
  try {
    const skipped: string[] = [];
    const staged = await stageTurnRecords({
      askIdentity: identity,
      home,
      into: recordSet,
      skipped,
      turnRecords: stores.turnRecords,
    });
    if (staged.isErr()) {
      logger.error({ msg: `turn freeze: ${staged.error.message}` });
      return EXIT_ERROR;
    }
    return writeScanned({
      home,
      identity,
      incident,
      notAfter,
      out,
      recordSet,
      regresses,
      selected,
      skipped,
      slug,
      through,
    });
  } finally {
    rmSync(recordSet, { force: true, recursive: true });
  }
}

export const turnFreezeCommand = defineCommand({ run: runTurnFreeze });
