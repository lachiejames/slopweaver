/**
 * The README a description-review packet's head commit adds: what the packet is, the six questions, the rulings check
 * 6 holds, the pull request's own repository, where `rules/` came from, and whether a picture can be attached. It
 * rides the head with every other text file, so the diff a reviewer is bound to carries it.
 */
import {
  DESCRIPTION_RULE_FILES,
  type DescriptionRulesOrigin,
  SENTENCE_AUDIT_LEDGER_RULE,
  SIX_CHECK_EVERY_VIOLATION,
} from "./descriptionReviewTypes.js";
import { REASON_HOVER_PREFIXES } from "./tooltips.js";

/** One ruling check 6 holds: the rule file it sits in, and its words, quoted. */
export interface PlacementRuling {
  /** The rule file, one of {@link DESCRIPTION_RULE_FILES}. */
  readonly file: string;
  /** The ruling's words exactly as the file reads them, its line breaks taken as spaces and emphasis dropped. */
  readonly words: string;
}

/**
 * Every ruling in the rule files about a unit's place in the description or its relation to another unit: check 6 of
 * the six-check property (`SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY`), a closed list, so filing a ruling under 5 or 6 is
 * a lookup. Every ruling not quoted here is check 5. A unit test holds each quote to its file, so a reworded rule
 * fails a test rather than leaving a quote nothing matches.
 *
 * The residue, stated: a reviewer filing a check-6 break under check 5 makes it carry past a changed neighbour. Only
 * the quoted list keeps that rare.
 *
 * @internal exported so a unit test can hold each quote to its file
 */
export const PLACEMENT_RULINGS: readonly PlacementRuling[] = [
  {
    file: "skills/github/reference/pull-requests.md",
    words: "a labelled group nested under its label after the base checks",
  },
  { file: "skills/github/reference/pull-requests.md", words: "Media is evidence, so it is never folded" },
  { file: "skills/github/reference/pull-requests.md", words: "a long narrative moved out of the description" },
  {
    file: "skills/github/reference/composing-a-body.md",
    words: "At most 70 words, and the first thing a reviewer reads after the badges",
  },
  { file: "skills/github/reference/composing-a-body.md", words: "A mechanism comes last, if at all" },
  { file: "skills/github/reference/composing-a-body.md", words: "a proof slot's reason is at most two sentences" },
  { file: "skills/github/reference/composing-a-body.md", words: "A screenshot sits under the one line it proves" },
  { file: "skills/github/reference/composing-a-body.md", words: "One reason in both slots is refused too" },
  { file: "skills/github/reference/composing-a-body.md", words: "The sentence about the test goes under Checks" },
  {
    file: "skills/github/reference/composing-a-body.md",
    words: "A result goes in a check and an unrun check under Not checked",
  },
  { file: "skills/github/reference/composing-a-body.md", words: "the base checks everyone shares first" },
  {
    file: "skills/github/reference/composing-a-body.md",
    words: "Anything not checked goes under Not checked, and why",
  },
  { file: "skills/github/reference/composing-a-body.md", words: "Re-run holds only what re-runs it" },
  {
    file: "skills/github/reference/composing-a-body.md",
    words: "Nothing a reviewer must read to judge the change belongs in the fold",
  },
  { file: "skills/github/reference/composing-a-body.md", words: "Do not name every item of a taxonomy above the fold" },
  { file: "skills/github/reference/composing-a-body.md", words: "Never make the owner do arithmetic" },
  {
    file: "skills/github/reference/pr-badges.md",
    words: "Items are listed high first and the level never rises down the list",
  },
  {
    file: "skills/github/reference/pr-badges.md",
    words: "a check beside it reporting a real run of the changed surface contradicts it",
  },
  {
    file: "skills/github/reference/self-review.md",
    words: "move a long implementation narrative out of the description",
  },
  { file: ".claude/rules/area-outbound.md", words: "Which fact LEADS stays a judgement" },
];

/**
 * The README section listing {@link PLACEMENT_RULINGS} by the rule file each sits in, so a reviewer files a ruling
 * under check 5 or 6 by looking it up.
 *
 * @returns the section's lines, ending on a blank one
 * @internal exported so a unit test can pin the wording
 */
export function placementRulingsSection(): readonly string[] {
  const files = DESCRIPTION_RULE_FILES.filter((file) => PLACEMENT_RULINGS.some((ruling) => ruling.file === file));
  return [
    "## Which rulings are check 6",
    "",
    "Check 6 holds exactly the rulings quoted here, each about a unit's place in the description or its relation to",
    "another unit, listed under the name its `rules/` file ends in. A unit that breaks words quoted here breaks check",
    "6. A unit that breaks any other ruling in `rules/` breaks check 5, even where both sit in one sentence of a rule.",
    "",
    ...files.flatMap((file) => [
      `- \`${basenameOf({ path: file })}\``,
      ...PLACEMENT_RULINGS.filter((ruling) => ruling.file === file).map((ruling) => `  - "${ruling.words}"`),
    ]),
    "",
  ];
}

/**
 * The README section giving each per-sentence ruling a sentence line answers its words, the check it breaks, and the
 * test that decides it, so two passes reading the same sentence count its facts the same way.
 *
 * Why it exists: passes over one description read "One fact per sentence" at different strictnesses. Three read "X,
 * and Y" as one fact and the fourth as two, over byte-identical comments, because the rule named a property and no
 * test. The test here is the stricter reading, the one the later pass applied, written down so every pass applies it.
 *
 * @returns the section's lines, ending on a blank one
 * @internal exported so a unit test can pin the wording
 */
export function perSentenceRulingsSection(): readonly string[] {
  return [
    "## The four per-sentence rulings",
    "",
    "Every `<unit id>#<n>` line answers these four, each quoted from `composing-a-body.md`:",
    "",
    '- `one-fact`, "One fact per sentence", check 5. Count each claim the sentence makes that a reader could check or',
    "  dispute on its own: every clause with its own verb that asserts something counts once, whether it is joined by",
    '  and, but, so, while, because, a comma, a semicolon or a colon. "The verb reports the hold and is never retried"',
    '  is two facts; "it refuses a, b and c" is one, a list under one verb; a clause that only says which thing is',
    '  meant ("the comment the push posted") adds none. Write the count as `facts:<n>`: above 1 is broken. A',
    "  fragment that claims nothing, such as a label, is `facts:0`, which passes.",
    '- `mechanism-last`, "A mechanism comes last, if at all", check 6. Broken when the sentence says how something',
    "  works before its unit, or the section it sits in, has said what changed for the reader.",
    '- `taxonomy`, "Do not name every item of a taxonomy above the fold", check 6. Broken when a sentence outside a',
    "  collapsed section lists every member of a category whose members change no verdict.",
    '- `arithmetic`, "Never make the owner do arithmetic", check 6. Broken when a reader must add, subtract or compare',
    "  two of the sentence's numbers to get the one that matters.",
    "",
  ];
}

/** The last path segment, so a README names a rule file the way its numbered `rules/` copy ends. */
function basenameOf({ path }: { path: string }): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

/**
 * The orientation file a schema-11 packet's HEAD commit adds, as a schema-10 one's did: what the packet is, the six questions, and what BROKEN
 * owes. It rides the head with every other text file, so the diff a reviewer reads carries it; a packet prepared under
 * an earlier schema keeps the README its own head committed.
 */
export const DESCRIPTION_REVIEW_PACKET_README = [
  "# A pull-request description review",
  "",
  "The diff under review adds every text file in this packet, this one included. `description/` is the exact title",
  "and body a write verb will send to GitHub, `comments.json`, the inline comments the same write posts on the pull",
  "request (`[]` when it posts none), and `images.json`, which pairs every image the body shows with the one line",
  "saying what it proves. The image bytes alone are not in the diff, because a diff cannot carry them: they sit at",
  "the base commit in `images/`, named by their sha256, so open each one from this repository. What the",
  "description answers to is in the diff beside it:",
  "",
  "- `change/diff.patch` and `change/delta.txt`: the change set the pull request makes, as a patch and as the",
  "  exact tree delta its digest hashes. Binary files appear in the delta by blob id.",
  "- `rules/`: the written rules for pull-request descriptions; the section on where they came from names their tree.",
  "- `evidence/pull-request-comments.json`: every comment already on the pull request, conversation and inline",
  "  (`[]` for a pull request not yet opened). A claim a live comment there refutes is a check 1 failure. An",
  "  inline comment whose `threadResolved` is true sits in a resolved thread, and one whose `supersededByThisWrite`",
  "  is true sits in the previous self-review round this same write resolves: both are history, kept so the",
  "  conversation reads whole, and never a check 1 refutation of the description or its outgoing comments. A",
  "  comment with both false is live, whoever wrote it.",
  "- `evidence/01-fleet-finding.json`, present when the branch belongs to a problem the fleet found itself: that",
  "  an agent session observed and registered the problem, and its exact `registeredOn` day. For that problem,",
  "  this record is sufficient for `by: agent` with `on` equal to `registeredOn`. It supports no other day and",
  "  nothing else about the run.",
  "- `evidence/`: any other records the author cites for an act the description credits to the owner.",
  "",
  "The three badges and their hovers are DERIVED from typed fields, never written as prose. Read each derived phrase",
  "by the meaning `rules/` gives it in `pr-badges.md`, and judge the field behind it, not the template's wording.",
  "`Who ran it isn't recorded.` is the honest answer when nothing records who ran it, never an attribution failure.",
  "Whether more proof should have been gathered is the landing grade's question, kept off the description: a proof",
  "slot's reason is judged only on whether it is true of `change/` and `evidence/`.",
  "",
  "Answer all six over the whole description, its outgoing comments included. A single failure is BROKEN:",
  "",
  "1. Does each claim match the change set, the image it cites and the live existing comments? Check every image",
  "   against its proves line.",
  "2. Does any sentence credit an act to the owner with no record in `evidence/` behind it, or use I, me, my,",
  "   we, our or us in prose outside code spans, quotes and links?",
  "3. Does anything in the text or an image identify a person, an account, this machine or a secret?",
  "4. Is anything a reader could disagree with hidden below the fold (inside a collapsed section)?",
  "5. Do a unit's own words break a written ruling in `rules/`?",
  "6. Does a unit break a ruling about its place in the description or its relation to another unit? Every such",
  "   ruling is quoted in the section on check 6 below; any ruling not quoted there is check 5.",
  "",
  `${SIX_CHECK_EVERY_VIOLATION}. Each pass is one rewrite for the author, so a violation left off the`,
  "list costs a whole further pass to find.",
  "",
  "`description/units.txt` lists every unit the answer accounts for: the title, each non-blank body line by its",
  "line number, each `comments.json` entry and each `images.json` entry, one `<unit id>`, a tab and its text as a",
  "JSON string per line. Directly under each unit it lists that unit's sentences as `<unit id>#<n>`: the title's,",
  "each body line's (a badge's hover included, a heading or code fence never) and each comment body's, split by the",
  "packet so you judge sentences rather than finding them. A fragment the split produces is still a sentence to",
  "answer. A derived hover's fixed opening before an authored reason is form text, so that sentence is listed as",
  `the reason alone, and its facts are the reason's: ${REASON_HOVER_PREFIXES.map((prefix) => `\`${prefix.trim()}\``).join(", ")}.`,
  `${SENTENCE_AUDIT_LEDGER_RULE}.`,
  "",
  "This review is its own lane, separate from the pull request's two code-review passes, and it does not count",
  "toward them. Stay inside this folder.",
  "",
].join("\n");

/**
 * What the packet README adds when `github attach upload` is closed on the install preparing it.
 *
 * Why it exists: a reviewer reading `rules/attachments.md` alone ("never substitute a link for the image") told a seat to
 * attach a terminal-shot picture, and the seat uploaded one against the owner's standing line. With attach upload
 * closed a picture cannot be supplied, so asking for one is asking the author to break the owner's rule.
 *
 * @internal exported so a unit test can pin the wording
 */
export const ATTACH_UPLOAD_CLOSED_SECTION: readonly string[] = [
  "## No picture can be attached from this install",
  "",
  "`github attach upload` is closed here until the owner's recorded ruling permits it, so no picture or recording can",
  "reach this description. Proof that says its picture stays local is an honest reading and passes checks 1 and 5 on",
  "that point, but it does not fill its proof slot: a reason slot never lands. Never ask the author to attach, upload",
  "or embed a picture, and never name a capture verb as the fix: that is asking them to break the owner's rule. Name",
  "the privacy-safe fill instead: a `quote` slot of the run's own terminal or journal output, run on a scratch home",
  "where the owner's data would otherwise show. Every other claim is still judged on the text and the change set.",
  "",
];

/**
 * The packet README for one packet: {@link DESCRIPTION_REVIEW_PACKET_README}, then {@link placementRulingsSection},
 * then {@link perSentenceRulingsSection}, then {@link pullRequestRepositorySection}, then {@link rulesProvenanceSection}, then {@link ATTACH_UPLOAD_CLOSED_SECTION}
 * when attach upload is not permitted. The closed section names no ruling, row or anchor: the reviewer needs the fact,
 * not the install's register. No section is in `rulesSha256`, and none needs a place there: all of them sit in the
 * packet's head commit, inside the diff a review is bound to.
 *
 * @param attachUploadPermitted whether `github attach upload` is permitted on the install preparing the packet
 * @param repository the pull request's `owner/name`, which the README names as expected under check 3
 * @param rulesOrigin the tree `rules/` was read from, which the README names
 * @returns the README's text
 */
export function descriptionReviewPacketReadme({
  attachUploadPermitted,
  repository,
  rulesOrigin,
}: {
  attachUploadPermitted: boolean;
  repository: string;
  rulesOrigin: DescriptionRulesOrigin;
}): string {
  const closed = attachUploadPermitted ? [] : ATTACH_UPLOAD_CLOSED_SECTION;
  return [
    DESCRIPTION_REVIEW_PACKET_README,
    ...placementRulingsSection(),
    ...perSentenceRulingsSection(),
    ...pullRequestRepositorySection({ repository }),
    ...rulesProvenanceSection({ rulesOrigin }),
    ...closed,
  ].join("\n");
}

/**
 * The README section naming the repository the pull request is raised against, so a reviewer reads its exact address
 * as expected rather than as an account under check 3. The owner ruled that naming it in a description or its review
 * comments is expected, a fork naming its own repository included. Only that one address is covered: the repository
 * it was forked from and a head fork's are other accounts' and still fail.
 *
 * The address is forgiven only as a token (`../../hygiene/ownRepository.ts`'s pull-request edges), so a full stop
 * after it or the `<code>` tag a rendered body wraps a code span in leaves it unforgiven, and the section lists the
 * edges the gate admits rather than promising the address anywhere. Standing alone, the owner is an account and is
 * judged under check 3 like any other string.
 *
 * The name standing alone is judged by what it names: used as the software the repository builds, in prose, as the
 * command-line binary or at the head of a command line, it names software and passes check 3. Whether the word is
 * private to the installation is the write gate's question (`../privacyCheck.ts`, `../privateTermReview/gate.ts`),
 * which holds a match on a row recording its meaning and refuses one on a row without; the reviewer never sees that
 * list, so check 3 does not guess at it. Why: told only that the name standing alone is "judged like any other
 * string, because the write gate forgives a private word only inside the exact address", a reviewer read the
 * product's own CLI name as an identifier. One pull request's nine rounds over unchanged code found 49, 7, 6, 3, 2,
 * 1, 2, 3 and 5 violations; the ninth failed check 3 on the product named in prose and on every `Source:` and
 * `Re-run` command starting with the binary, strings earlier rounds had passed, and the author had already cut the
 * binary from each command, leaving lines a reader cannot paste.
 *
 * Why it exists: check 3 asks whether anything identifies "a person, an account", and the README never said which
 * repository the pull request belongs to, so a reviewer had no way to tell that repository's address from anyone
 * else's. The address is the manifest's, from `--repo`, never a constant, so the section names whichever repository
 * the packet is for. Every other person, account, machine or secret still fails.
 *
 * @param repository the pull request's `owner/name`, which `--repo` parsing holds to exactly one slash
 * @returns the section's lines, ending on a blank one
 * @internal exported so a unit test can pin the wording
 */
export function pullRequestRepositorySection({ repository }: { repository: string }): readonly string[] {
  const { owner, name } = repositoryHalves({ repository });
  return [
    "## The pull request's own repository",
    "",
    `This pull request is raised against \`${repository}\`. Naming that exact address, \`${repository}\`, in the title,`,
    "body, comments or images is expected, a link carrying that exact address included, and is never a check 3",
    "failure, when it is written in exactly that case with an edge the write gate admits on each side. In the exact",
    "bytes the write sends (description/title.txt, description/body.md and each comment's body), the address starts a",
    "line or follows a space, `(`, `<`, `[`, a straight quote, a backtick or a `github.com/` link prefix, and it ends",
    "a line or comes before a space, `)`, `>`, `]`, a straight quote, a backtick, `/`, `#`, `@`, `,`, `;`, `:`, `?` or",
    "`!`. With any other edge it is a different string, judged under check 3 like any other: a full stop straight",
    `after it, as at the end of a sentence, or an HTML tag around it, as in \`<code>${repository}</code>\`, is not forgiven`,
    `by the write gate. That holds when \`${repository}\` is itself a fork. No other repository is covered, the one it`,
    "was forked from or a head fork included.",
    "",
    `Standing alone, the owner \`${owner}\` is an account, judged under check 3 like any other string. The name`,
    `\`${name}\` standing alone is judged by what it names. Used as the name of the software this repository builds, it`,
    "names software, not a person, an account, this machine or a secret, and passes check 3: the product named in",
    "prose, its command-line binary, and a command line or code span starting with it, a `Source:` or `Re-run` line",
    "included. Used for a person, an organisation, an account or a machine, it is judged under check 3 like any other",
    "string. Whether a word is on this installation's private list is the write gate's question, never check 3's: the",
    "list is not in this packet, and the gate holds a match for its own review where the list records what the word",
    "means, and refuses it otherwise. Every other person, account, machine or secret still fails check 3.",
    "",
  ];
}

/**
 * The two halves of an `owner/name` address, split at its one slash.
 *
 * @param repository an address `--repo` parsing holds to exactly one slash
 * @returns the owner before the slash and the name after it
 */
function repositoryHalves({ repository }: { repository: string }): { owner: string; name: string } {
  const slash = repository.indexOf("/");
  return { name: repository.slice(slash + 1), owner: repository.slice(0, slash) };
}

/**
 * The README section naming the tree `rules/` was read from, so a reviewer can tell a rule the change set edits is
 * judged as edited. It names neither the head's ref nor its commit: the README's digest is part of a unit carry
 * source's key, so a moving commit here voided every earlier receipt on a rebase of an identical patch, and a caller
 * may pass a commit as the ref. The receipt manifest's `rulesSha256` binds the exact rule bytes instead.
 *
 * @returns the section's lines, ending on a blank one
 * @internal exported so a unit test can pin the wording
 */
export function rulesProvenanceSection({ rulesOrigin }: { rulesOrigin: DescriptionRulesOrigin }): readonly string[] {
  const source =
    rulesOrigin.kind === "head"
      ? "the head under review, so a rule the change set edits is judged as edited."
      : "the installed tree of the CLI that prepared this packet, because the repository under review does not carry them.";
  return [
    "## Where `rules/` came from",
    "",
    `\`rules/\` was read from ${source}`,
    "The receipt manifest binds the exact rule bytes as `rulesSha256`.",
    "",
  ];
}
