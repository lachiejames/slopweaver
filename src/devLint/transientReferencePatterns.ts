/**
 * The transient-references gate's criterion, one class per kind of reference that only means something to one
 * installation's history or store: what each of the fifteen classes matches, which regions of a file it reads,
 * and which class wins where two would match the same characters. Pure data and pure matching;
 * `transientReferences.ts` runs it, `transientReferenceSort.ts` sorts its candidates into counted and data,
 * and `transientReferenceSynthetic.ts` holds the synthetic forms reserved for a test's data.
 *
 * Every pattern is a factory, since a global regular expression carries `lastIndex` between scans.
 */

import {
  CALL_RECORD,
  callIdOf,
  HEX,
  isSyntheticCallId,
  isSyntheticChairCounter,
  isSyntheticRunSlug,
  isSyntheticStatePointer,
  isSyntheticStateRowId,
  isSyntheticTurnId,
  isSyntheticVoiceTurnId,
  RUN_SLUG,
} from "./transientReferenceSynthetic.js";

/** Every class of transient reference, in the order a report prints them. */
export const TRANSIENT_CLASSES = [
  "owner-pronoun",
  "date",
  "iso-date",
  "time-of-day",
  "commit-hash",
  "pr-number",
  "turn-id",
  "session-id",
  "call-id",
  "attributed-quote",
  "state-row-id",
  "state-pointer-id",
  "voice-turn-id",
  "chair-counter",
  "handover-id",
] as const;

/** A class of transient reference, as the debt list names it. */
export type TransientClass = (typeof TRANSIENT_CLASSES)[number];

/**
 * Which text a class reads. `prose` is a whole Markdown, YAML or shell file; `comment` a comment in TypeScript or
 * CSS; `string` a string, a template's literal text or JSX text in TypeScript, or a test's name; `fixture` any
 * other literal text under a `__tests__` segment, the data a test feeds in; `data` a whole JSON or JSONL file. A
 * class whose shape a program also uses as DATA (an ISO instant, a clock time, a hex digest, a UUID) reads no
 * `string`, so a schedule is never counted; a class only prose uses (a written date, a pull request, a turn, a
 * call, a quotation) reads strings too, since a refusal or a test's name is prose a reader sees. Only what names
 * one installation's store reads `fixture` and `data`: a knowledge row, a store pointer, a voice turn, a chair, a
 * cited handover run, an owner turn id and a named call record are that installation's wherever they are written,
 * and a fixture needs a synthetic one, never a real. A pattern can read more than its class (`call-id`'s named
 * record does; its Codex-pass label does not), so `reads` is carried per pattern.
 */
export type RegionKind = "comment" | "prose" | "string" | "fixture" | "data";

/** One pattern, and a check on its matched text the regex could state only slowly ("carries a digit and a letter"). */
interface ClassPattern {
  readonly regex: RegExp;
  /** `before` is the character preceding the match, `""` at the start of the file. */
  readonly keep?: (args: { text: string; before: string }) => boolean;
  /**
   * Whether the match is a synthetic form reserved only where a test's data is written, a fixture literal or a JSON
   * file (`transientReferenceSort.ts`). In prose, a comment or a string it is counted like any other match.
   */
  readonly reserved?: (args: { text: string }) => boolean;
  /**
   * The regions this one pattern reads, where it differs from its class's: a class can carry one pattern that
   * names an installation's record (read in a fixture and JSON too) beside others that only prose uses.
   */
  readonly reads?: readonly RegionKind[];
}

/** One class's rule: what it matches and where. */
interface ClassRule {
  readonly name: Exclude<TransientClass, "owner-pronoun">;
  readonly reads: readonly RegionKind[];
  /** A factory, since a global regular expression carries `lastIndex` between scans. */
  readonly patterns: () => readonly (RegExp | ClassPattern)[];
}

/** Whether a hex run carries a digit and a letter, so neither a number nor a hex-spelled word is a hash. */
const isMixedHex = ({ text }: { text: string }): boolean => /\d/u.test(text) && /[a-fA-F]/u.test(text);

/** Title-case month names and their abbreviations, case-sensitive so the modal "may" and "march on" stay words. */
const MONTH = String.raw`(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|June?|July?|Aug(?:ust)?|Sep(?:t(?:ember)?)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)`;

/**
 * A year inside any installation's plausible lifetime. A worked example of a date FORMAT is written in another
 * century (1 Jan 2001) and stays outside the criterion; a history reference carries the year it happened in.
 */
const YEAR = String.raw`20[2-9]\d`;

/** A day of the month with an optional ordinal suffix. */
const DAY = String.raw`(?:[12]\d|3[01]|0?[1-9])(?:st|nd|rd|th)?`;

/** Whole against any letter, mark, digit or underscore, on the left. */
const LEFT = String.raw`(?<![\p{L}\p{M}\p{N}_])`;
/** Whole against any letter, mark, digit or underscore, on the right. */
const RIGHT = String.raw`(?![\p{L}\p{M}\p{N}_])`;

/** A pattern from source, global and Unicode-aware. */
const re = ({ source, flags = "gu" }: { source: string; flags?: string }): RegExp => new RegExp(source, flags);

/** A UUID's five groups, in either case. */
const UUID = String.raw`${HEX}{8}-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12}`;

/**
 * A key naming a session, transcript, call, turn or conversation record, in camelCase or snake_case and with any
 * qualifier before it: `sessionId`, `session_id`, `chairSessionId`, `previousCallId`, `conversation_id`. A UUID
 * held under one is a store pointer however it is quoted; a UUID under any other key (a message's `uuid`, a
 * provider object's `id`) is no installation's pointer, so a bare UUID is never one.
 */
const POINTER_KEY = String.raw`[A-Za-z]*(?:[sS]ession|[tT]ranscript|[cC]all|[tT]urn|[cC]onversation)(?:Id|_id)`;

/** Every region kind, for a class that reads an installation-state id wherever it is written. */
const EVERY_REGION: readonly RegionKind[] = ["prose", "comment", "string", "fixture", "data"];

/**
 * Every class but `owner-pronoun`, in PRIORITY order: where two match overlapping characters the earlier one is
 * the finding and the later one is dropped, so a session id is not also a commit hash and a timestamp is not also
 * a time of day. `attributed-quote` is a span over a whole quotation and claims nothing, so a date inside one is
 * still its own finding.
 */
const CLASS_RULES: readonly ClassRule[] = [
  {
    // A store pointer: a talk, call, transcript or session record named by its UUID, a `--session` example, or a
    // UUID held under a session-like key.
    // Before `session-id`, so the whole anchor is the finding rather than its bare UUID.
    name: "state-pointer-id",
    // The flag first, so `--session <uuid>` is the finding rather than the `session <uuid>` inside it.
    patterns: () => [
      {
        keep: ({ text }) => !isSyntheticStatePointer({ text }),
        regex: re({ source: String.raw`(?<![\p{L}\p{N}_-])--session[ =]${UUID}${RIGHT}` }),
      },
      {
        keep: ({ text }) => !isSyntheticStatePointer({ text }),
        regex: re({ source: String.raw`${LEFT}(?:talk-call|talk|call|transcript|session)(?::| )${UUID}${RIGHT}` }),
      },
      {
        // A UUID held under a pointer key, `"sessionId": "<uuid>"` or `sessionId: "<uuid>"`: the UUID alone is the
        // finding, so it sits wholly inside a fixture string as well as a JSON file, and an escaped quote of JSON
        // held in a string is read too. The key is read by a lookbehind AFTER the UUID, so the pattern still opens
        // on a character class and V8's fast scan finds it; the quote the key requires is its left boundary.
        keep: ({ text }) => !isSyntheticStatePointer({ text }),
        regex: re({
          source: String.raw`${UUID}(?<=${POINTER_KEY}\\?["']?\s*[:=]\s*\\?["'\x60]${UUID})${RIGHT}`,
        }),
      },
    ],
    reads: EVERY_REGION,
  },
  {
    // A knowledge or proposal row of one installation's register, by its id or as `knowledge row <slug>`.
    name: "state-row-id",
    patterns: () => [
      {
        keep: ({ text }) => !isSyntheticStateRowId({ text }),
        regex: re({ source: String.raw`${LEFT}[lp]-[0-9a-f]{16}${RIGHT}` }),
      },
      re({ source: String.raw`${LEFT}knowledge row \x60?${RUN_SLUG}${RIGHT}` }),
    ],
    reads: EVERY_REGION,
  },
  {
    // One installation's voice turn, by its provider id.
    name: "voice-turn-id",
    patterns: () => [
      {
        keep: ({ text }) => !isSyntheticVoiceTurnId({ text }),
        regex: re({ source: String.raw`${LEFT}turn_[A-Za-z0-9]{21}${RIGHT}` }),
      },
    ],
    reads: EVERY_REGION,
  },
  {
    // One installation's supervisor chair, by its counter: `handoff-291`, `fresh-supervisor-handoff-291`, and the
    // directory or fixture named for it (`handoff-291/shell.txt`, `handoff-291-tick-288`). The whole number is the
    // match, so `handoff-9291-tick-288` is one synthetic counter rather than a real one inside it.
    name: "chair-counter",
    patterns: () => [
      {
        keep: ({ text }) => !isSyntheticChairCounter({ text }),
        regex: re({ source: String.raw`${LEFT}(?:(?:fresh-)?supervisor-)?handoff-[1-9]\d*${RIGHT}` }),
      },
    ],
    reads: EVERY_REGION,
  },
  {
    // A handover run or board row cited as provenance. Backticks, the word `handover` or `board row` beside the
    // name, or `handover resume`, and a slug of three parts at least, so `handover set-repo` is a verb, not one.
    name: "handover-id",
    patterns: () =>
      [
        String.raw`\x60${RUN_SLUG}\x60,? handover${RIGHT}`,
        String.raw`${LEFT}(?:handover|board row) \x60${RUN_SLUG}\x60`,
        String.raw`${LEFT}handover resume ${RUN_SLUG}${RIGHT}`,
      ].map((source): ClassPattern => ({ regex: re({ source }), reserved: isSyntheticRunSlug })),
    reads: EVERY_REGION,
  },
  {
    name: "session-id",
    patterns: () => [
      {
        keep: ({ before }) => !/[\p{L}\p{M}\p{N}_]/u.test(before),
        regex: re({ source: String.raw`${HEX}{8}-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12}${RIGHT}` }),
      },
    ],
    reads: ["prose", "comment"],
  },
  {
    name: "call-id",
    patterns: () => [
      // A talk or voice call, a Codex artifact, a transcript entry: a named record and its short hex id, which must
      // carry a digit and a letter of its own. A console call is written `talk-<hex>`, `talk:<hex>` or `talk <hex>`
      // as often as `talk-call <hex>`, so `talk` alone names one too, behind the same separators as every other name.
      // A whole UUID behind the name is consumed whole and judged whole, so a reserved one is never charged for its
      // first eight characters. This one pattern reads a fixture and JSON too: it names an installation's record.
      {
        keep: ({ text }) => isMixedHex({ text: callIdOf({ text }) }) && !isSyntheticCallId({ text }),
        reads: EVERY_REGION,
        regex: re({
          source: String.raw`${LEFT}${CALL_RECORD}[ :#-]+${HEX}{6,12}(?:-${HEX}{4}-${HEX}{4}-${HEX}{4}-${HEX}{12})?${RIGHT}`,
        }),
      },
      // A cmux relay by its file id: the instant it was written, compact, then twelve hex characters.
      re({ source: String.raw`${LEFT}${YEAR}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])T\d{6}Z-${HEX}{12}${RIGHT}` }),
      // A Codex pass by its own label: p1..p3 plans, r1..r9 reviews.
      re({ source: String.raw`${LEFT}Codex(?:'s)? (?:pass )?[pPrR]\d${RIGHT}` }),
      // A finding within one, cited without the name: `r3-31`.
      re({ source: String.raw`${LEFT}[pr]\d-\d{2}${RIGHT}` }),
    ],
    reads: ["prose", "comment", "string"],
  },
  {
    name: "iso-date",
    patterns: () => [
      re({
        source: String.raw`${LEFT}${YEAR}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?Z?)?${RIGHT}`,
      }),
    ],
    reads: ["prose", "comment"],
  },
  {
    name: "date",
    patterns: () => [
      // A date without a year counts, but never the day and month of one whose year is outside the installation
      // span: `1 Jan 2001` is a worked example of a format.
      re({ source: String.raw`${LEFT}${DAY} ${MONTH}\.?(?: ${YEAR})?${RIGHT}(?! \d{4})` }),
      re({ source: String.raw`${LEFT}${MONTH}\.? ${DAY}(?:,? ${YEAR})?${RIGHT}(?!,? \d{4})` }),
      re({ source: String.raw`${LEFT}${MONTH}\.? ${YEAR}${RIGHT}` }),
    ],
    reads: ["prose", "comment", "string"],
  },
  {
    name: "time-of-day",
    patterns: () => [
      re({
        source: String.raw`${LEFT}(?:[01]?\d|2[0-3]):[0-5]\d(?::[0-5]\d)?(?: ?(?:Z|UTC|AEST|AEDT|[ap]m))(?![\p{L}\p{N}_])`,
      }),
      re({ source: String.raw`${LEFT}(?:1[0-2]|0?[1-9])(?::[0-5]\d)? ?[ap]m${RIGHT}` }),
    ],
    reads: ["prose", "comment"],
  },
  {
    name: "pr-number",
    patterns: () => [
      // `#3774` or `owner/repo#3774`. Never after `&` (an HTML entity) or `#`, never before `-` (a Markdown
      // anchor), and two to five digits, so a step label `#1` and a six-digit colour are not pull requests.
      re({ source: String.raw`(?<![&#\p{N}])#\d{2,5}(?![\p{L}\p{M}\p{N}_-])` }),
      re({ flags: "giu", source: String.raw`${LEFT}(?:PRs?|pull requests?|issues?) #?\d{2,5}${RIGHT}` }),
      re({ source: String.raw`/(?:pull|issues)/\d+${RIGHT}` }),
    ],
    reads: ["prose", "comment", "string"],
  },
  {
    name: "turn-id",
    patterns: () => [
      // Named first, so its wider span is the finding: `owner 272-5`, `ruling 1-3`. Never the year and month of a
      // date (`STEER 2026-01-02`), which JSON reads with no date class to claim it first.
      {
        keep: ({ text }) => !isSyntheticTurnId({ text }),
        regex: re({
          flags: "giu",
          source: String.raw`${LEFT}(?:owner|turn|ruling|steer|pick) (?:turn |ruling |pick |ask |steer |word )?\d{1,4}-\d{1,3}${RIGHT}(?!-\d)`,
        }),
      },
      // An owner turn or ruling id written bare, `272-5`: a three-digit turn, a hyphen, the item within it. Never
      // part of a longer number or hyphenated run, so a date or a range of years is not one.
      {
        keep: ({ text }) => !isSyntheticTurnId({ text }),
        regex: re({ source: String.raw`(?<![\p{L}\p{N}_.:/-])\d{3}-\d{1,2}(?![\p{L}\p{N}_/-]|\.\d)` }),
      },
      // A turn id joined into a file or slug name, `owner-turn-318-44.txt`, `turn-322-7-ruling`: the word `turn`
      // then the id, hyphenated, never a longer number after it.
      {
        keep: ({ text }) => !isSyntheticTurnId({ text }),
        regex: re({ source: String.raw`${LEFT}turn-\d{1,4}-\d{1,3}(?![\p{L}\p{N}_]|-\d)` }),
      },
    ],
    // A turn id names one installation's conversation wherever it is written, a test's data included.
    reads: EVERY_REGION,
  },
  {
    // Seven to forty hex characters carrying a digit and a letter, whole, never one hex run's middle, never after
    // `#` (a colour) or `0x` (a literal), never a UUID's part (a hyphen on either side).
    name: "commit-hash",
    patterns: () => [
      {
        keep: ({ text, before }) => !/[\p{L}\p{N}_#-]/u.test(before) && isMixedHex({ text }),
        // The left boundary is `keep`'s, not a lookbehind's: a pattern opening on a lookbehind is tried at every
        // offset, one opening on a character class is found by V8's fast scan.
        regex: re({ source: String.raw`${HEX}{7,40}(?![\p{L}\p{N}_-])` }),
      },
    ],
    reads: ["prose", "comment"],
  },
  {
    name: "attributed-quote",
    patterns: () => [
      // A quotation followed by its attribution: `"..." (owner, 2 Nov)` or `_"..."_ (the owner`.
      re({ source: String.raw`["“][^"”\n]{12,}["”]_?\s*\((?:the )?owner${RIGHT}` }),
      // An attribution followed by its quotation: `owner: "..."`, `in their words, "..."`.
      re({
        flags: "giu",
        source: String.raw`${LEFT}(?:the owner|owner|(?:in )?(?:h(?:is|er)|their) words?)(?:'s words?)?(?:,[^:"“\n]{0,40})?[:,] _?["“][^"”\n]{12,}`,
      }),
    ],
    reads: ["prose", "comment", "string"],
  },
];

/** One match of one class, as a half-open span of the file's text. */
export interface ClassMatch {
  readonly name: Exclude<TransientClass, "owner-pronoun">;
  readonly start: number;
  readonly end: number;
  /** Whether the match is its pattern's reserved synthetic form, dropped in a fixture or JSON and counted elsewhere. */
  readonly reserved: boolean;
  /** The regions the pattern that matched reads: its own `reads`, else its class's. */
  readonly reads: readonly RegionKind[];
}

/** A region of a file's text a class may read. */
export interface TextRegion {
  readonly kind: RegionKind;
  readonly start: number;
  readonly end: number;
}

/**
 * Every match of every class across a WHOLE file, in priority order, regions not yet applied. Pure. Matching the
 * whole text once, rather than each region on its own, keeps a pattern's boundary checks reading the file's real
 * neighbouring characters, and lets a file with no candidate at all skip the parse that finds its regions.
 *
 * @param content the file's text
 * @returns each candidate, grouped by class in {@link CLASS_RULES}'s order
 */
export function candidateMatches({ content }: { content: string }): readonly ClassMatch[] {
  return candidatesOf({ content, rules: CLASS_RULES });
}

/**
 * Every match of only the patterns that read a JSON or JSONL file's `data` region, in priority order. Pure. A data
 * file is matched by these alone, since `classMatches` drops every other pattern's candidate there anyway, and
 * a large data file is mostly instants and digests. The choice is per PATTERN, not per class: `call-id` reads data
 * for a named record and never for a Codex pass label.
 *
 * @param content the data file's text
 * @returns each candidate of a pattern that reads `data`
 */
export function dataCandidateMatches({ content }: { content: string }): readonly ClassMatch[] {
  return candidatesOf({ content, onlyReading: "data", rules: CLASS_RULES });
}

/** Every match of the given rules across a whole text, grouped by rule in the given order. */
function candidatesOf({
  content,
  rules,
  onlyReading,
}: {
  content: string;
  rules: readonly ClassRule[];
  onlyReading?: RegionKind;
}): readonly ClassMatch[] {
  return rules.flatMap((rule) =>
    rule.patterns().flatMap((pattern) => {
      const {
        regex,
        keep,
        reserved,
        reads: own,
      }: ClassPattern = pattern instanceof RegExp ? { regex: pattern } : pattern;
      let reads = rule.reads;
      if (own !== undefined) {
        reads = own;
      }
      if (onlyReading !== undefined && !reads.includes(onlyReading)) {
        return [];
      }
      return [...content.matchAll(regex)]
        .filter(
          (match) =>
            keep === undefined || keep({ before: match.index === 0 ? "" : content[match.index - 1]!, text: match[0] }),
        )
        .map((match): ClassMatch => ({
          end: match.index + match[0].length,
          name: rule.name,
          reads,
          reserved: reserved?.({ text: match[0] }) === true,
          start: match.index,
        }));
    }),
  );
}
