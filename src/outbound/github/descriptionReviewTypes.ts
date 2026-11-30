/**
 * The shapes of the description review: what a fresh reviewer is shown before a pull-request description reaches
 * GitHub, and the receipt that records what it said.
 *
 * ## What one review is bound to
 *
 * A {@link DescriptionReviewManifest} names everything a published description depends on: the exact title and
 * body bytes, every image with the line it proves, the written rules it was judged against, and the change set it
 * describes. The change set is bound by `changeDigest` (`./descriptionChangeDigest.ts`), never by a head commit, so
 * a rebase that leaves every changed file's content alone keeps the review, while a content change needs a new one
 * unless the description is byte-identical and the change is one `./descriptionReviewMateriality.ts` carries. The
 * manifest's own digest is the key a receipt is stored under, which is what makes "one pass per distinct
 * description" a file that either exists or does not.
 *
 * ## Why it is its own lane
 *
 * The code's review cap (`../../codex/reviewPassCap.ts`) counts distinct reviewed diffs on the pull request's own
 * branch. A description review runs against a packet repository of its own, so it never reads or spends that
 * count, and its own count is one receipt per manifest: a second pass on unchanged bytes is refused, a pass on
 * changed bytes is a new packet.
 */
import type { SupervisorSession } from "../../supervisor/session.js";
import type { TreeDeltaEntry } from "./descriptionChangeDigest.js";

/** One image a description shows, as the write verb will publish it. */
export interface DescriptionImage {
  /** The uploaded address the body embeds. */
  readonly url: string;
  /** sha256 of the exact image bytes, lowercase hex. */
  readonly sha256: string;
  /** The one line saying what this image proves, as the description prints it. */
  readonly proves: string;
  /** The capture or upload receipt the image came from. */
  readonly receiptId: string;
}

/** One inline comment a write will post on the pull request, exactly as GitHub will receive it. */
export interface DescriptionReviewComment {
  readonly path: string;
  readonly line: number;
  readonly body: string;
}

/** A conversation comment already on the pull request. */
export interface ExistingIssueComment {
  readonly kind: "issue-comment";
  readonly id: string;
  /** The author's login; null when GitHub reports the account deleted. */
  readonly authorLogin: string | null;
  readonly body: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
  readonly url: string;
}

/**
 * An inline review comment already on the pull request, anchored by its ORIGINAL line only: the live line, hunk,
 * commit and outdated state move on a pure rebase, and a review that a rebase alone invalidated would be noise.
 *
 * The thread's history rides along as EVIDENCE and is never bound: `threadResolved` and `supersededByThisWrite` reach
 * the reviewer's `evidence/pull-request-comments.json` but no digest a receipt is stored under
 * (`existingCommentsDigestText` in `./descriptionReviewCommentText.ts`), so resolving a thread never voids a CLEAN review. What a
 * reviewer was told is history is recorded on the receipt instead, and a write refuses when one of those threads is
 * live again (`./descriptionReviewHistory.ts`).
 */
export interface ExistingReviewComment {
  readonly kind: "review-comment";
  readonly id: string;
  readonly authorLogin: string | null;
  readonly body: string;
  readonly createdAtIso: string;
  readonly updatedAtIso: string;
  readonly url: string;
  readonly path: string;
  /** null when GitHub reports no original line (a file-level comment). */
  readonly originalLine: number | null;
  /** The review thread's node id, which a self-review round's ledger names when it owns the thread. */
  readonly threadId: string;
  /** Whether GitHub reports the thread resolved. */
  readonly threadResolved: boolean;
  /** Whether the write under review resolves this thread: a self-review round replacing the round it owns. */
  readonly supersededByThisWrite: boolean;
}

/** Any comment already on the pull request that the description answers to. */
export type ExistingPullRequestComment = ExistingIssueComment | ExistingReviewComment;

/** Everything one description review is bound to. Its digest keys the receipt. */
export interface DescriptionReviewManifest {
  readonly schemaVersion: 2;
  /** `owner/name`. */
  readonly repository: string;
  /** The branch the pull request merges into. */
  readonly baseBranch: string;
  /** sha256 of the exact title's UTF-8 bytes. */
  readonly titleSha256: string;
  /** sha256 of the exact body's UTF-8 bytes. */
  readonly bodySha256: string;
  /** sha256 of the comments this write posts, as `description/comments.json` carries them; `[]` hashes too. */
  readonly commentsSha256: string;
  /** sha256 of the comments already on the pull request, as `evidence/pull-request-comments.json` carries them. */
  readonly existingCommentsSha256: string;
  /** The change set's content digest (`./descriptionChangeDigest.ts`). */
  readonly changeDigest: string;
  /** sha256 over every written rule file the packet carried, by path. */
  readonly rulesSha256: string;
  /** Every image, in canonical order (url, then sha256). */
  readonly images: readonly DescriptionImage[];
}

/** Who took a description review: Codex, or a separate visible Claude session when Codex could not. */
export type DescriptionReviewer = "codex" | "claude-fallback";

/** What every preparation record carries, whichever packet layout it was committed under. */
interface DescriptionReviewPreparationFields {
  readonly preparationId: string;
  readonly createdAtIso: string;
  readonly manifest: DescriptionReviewManifest;
  readonly manifestSha256: string;
  /** The packet's first commit: its frame and images, and under schema 2 every other piece of evidence too. */
  readonly baseSha: string;
  /**
   * The packet commit adding what the review reads: from schema 3 every text file, under schema 2 the description.
   */
  readonly headSha: string;
  /** The visible session that prepared the packet, or null when none could be named. */
  readonly preparedBy: SupervisorSession | null;
}

/** What a preparation carries from schema 4: the review threads its packet showed as history. */
interface HistoryShowingFields extends DescriptionReviewPreparationFields {
  /**
   * The review threads the packet's evidence marked resolved or superseded by this write, sorted and distinct: what
   * the reviewer was told is history rather than a live refutation. Derived from the packet's own evidence.
   */
  readonly historicalReviewThreadIds: readonly string[];
}

/**
 * What `github pr review-prepare` writes now: a packet whose BASE holds only the frame and the images, and whose HEAD
 * adds every text file the review judges, so the diff a reviewer reads carries them (`./descriptionReviewPacket.ts`).
 * Schema 4 added the review threads the packet showed as history; schema 5 added `description/units.txt`, the units
 * a reviewer's evidence ledger names one by one; schema 6 binds {@link DESCRIPTION_REVIEW_PROPERTY}, whose ledger
 * answers each of the five checks of each unit by name (`per-check-v2`); schema 7 binds
 * {@link OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY}, the same ledger under a check 3 that expects the pull request's
 * own repository and its owner as README.md names them.
 */
export interface DescriptionReviewPreparation extends HistoryShowingFields {
  readonly schemaVersion: 7;
}

/**
 * A schema-6 preparation: schema 7's layout and ledger, bound to {@link DESCRIPTION_REVIEW_PROPERTY}, whose check 3
 * names no exception for the pull request's own repository. Read and still reviewable, never written: a packet
 * prepared before schema 7 records under the property it was asked.
 */
interface PerCheckPreparation extends HistoryShowingFields {
  readonly schemaVersion: 6;
}

/**
 * A schema-5 preparation: schema 6's layout, its units file included, but bound to
 * {@link UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY}, whose ledger gives one verdict per unit (`unit-verdict-v1`). Read
 * and still reviewable, never written: a packet prepared before schema 6 records under the shape it was asked for.
 */
interface UnitVerdictPreparation extends HistoryShowingFields {
  readonly schemaVersion: 5;
}

/**
 * A schema-4 preparation: schema 5's layout without a units file, so its review answers
 * {@link UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY} with free-form evidence. Read and still reviewable, never written: a
 * packet prepared before schema 5 is never rewritten under a session holding it.
 */
interface UnitFreePreparation extends HistoryShowingFields {
  readonly schemaVersion: 4;
}

/**
 * A schema-3 preparation: schema 4's layout, from before the packet carried thread history, so its reviewer saw
 * every comment as live. Read, never written.
 */
interface HistoryFreePreparation extends DescriptionReviewPreparationFields {
  readonly schemaVersion: 3;
}

/** A schema-2 preparation, whose BASE commit holds the rules, change set and evidence. Read, never written. */
interface BaseEvidencePreparation extends DescriptionReviewPreparationFields {
  readonly schemaVersion: 2;
}

/** Any preparation a store can hold: the layout its schema names decides where each packet file sits. */
export type StoredDescriptionReviewPreparation =
  | DescriptionReviewPreparation
  | PerCheckPreparation
  | UnitVerdictPreparation
  | UnitFreePreparation
  | HistoryFreePreparation
  | BaseEvidencePreparation;

/**
 * A preparation a new review may still bind to: schema 7, or a schema-6, schema-5 or schema-4 packet answering the
 * property it was prepared under.
 */
export type ReviewableDescriptionPreparation =
  DescriptionReviewPreparation | PerCheckPreparation | UnitVerdictPreparation | UnitFreePreparation;

/** What every receipt carries, whichever schema it was written under. */
interface DescriptionReviewReceiptFields {
  readonly receiptId: string;
  readonly preparationId: string;
  readonly manifest: DescriptionReviewManifest;
  readonly manifestSha256: string;
  readonly reviewer: DescriptionReviewer;
  /** The Codex artifact id or Claude fallback receipt id the verdict came from. */
  readonly reviewId: string;
  readonly verdict: "CLEAN" | "BROKEN";
  readonly summary: string;
  readonly preparedBy: SupervisorSession | null;
  /** The visible session that recorded this receipt, or null when none could be named. */
  readonly recordedBy: SupervisorSession | null;
  readonly recordedAtIso: string;
}

/** What a receipt carries from schema 4: its history threads and the tree delta its reviewer read. */
interface DeltaCarryingFields extends DescriptionReviewReceiptFields {
  /** The preparation's {@link DescriptionReviewPreparation.historicalReviewThreadIds}, copied at record time. */
  readonly historicalReviewThreadIds: readonly string[];
  /** The packet's `change/delta.txt` entries, which hash to `manifest.changeDigest`; copied at record time. */
  readonly reviewedTreeDelta: readonly TreeDeltaEntry[];
}

/**
 * A receipt written now: it names the threads its reviewer was told are history, carries the tree delta its reviewer
 * read, so carrying it over an immaterial change reads nothing but the receipt itself, and carries the existing
 * comments its reviewer read, so a later write whose only difference is a provider-resolved thread can be decided
 * from the receipt alone (`./descriptionReviewHistoryCarry.ts`).
 */
export interface SelfContainedReceipt extends DeltaCarryingFields {
  readonly schemaVersion: 5;
  /** The packet's existing comments, which hash to `manifest.existingCommentsSha256`; copied at record time. */
  readonly reviewedExistingComments: readonly ExistingPullRequestComment[];
}

/** A schema-4 receipt: schema 5 without the existing comments its reviewer read, so it never carries a history change. */
export interface CommentFreeReceipt extends DeltaCarryingFields {
  readonly schemaVersion: 4;
}

/**
 * A schema-3 receipt: it names its history threads but not the delta, which only its packet repository holds. Read
 * only.
 */
export interface HistoryBoundReceipt extends DescriptionReviewReceiptFields {
  readonly schemaVersion: 3;
  readonly historicalReviewThreadIds: readonly string[];
}

/** A receipt from before the packet carried thread history: its reviewer saw every comment as live. Read only. */
interface HistoryFreeReceipt extends DescriptionReviewReceiptFields {
  readonly schemaVersion: 2;
}

/** The record of one description review. Only a CLEAN one opens a write. */
export type DescriptionReviewReceipt =
  SelfContainedReceipt | CommentFreeReceipt | HistoryBoundReceipt | HistoryFreeReceipt;

/**
 * The written rules a description is judged against, as paths inside a tree: the reviewed head's for this source
 * repository, the installed CLI's for any other (`./descriptionReviewRules.ts`). The rules section of the outbound
 * area rule is carried as its whole file: a heading-bounded extract would silently drop a rule the day the section
 * is reorganised.
 */
export const DESCRIPTION_RULE_FILES: readonly string[] = [
  "skills/github/reference/pull-requests.md",
  "skills/github/reference/composing-a-body.md",
  "skills/github/reference/pr-badges.md",
  "skills/github/reference/self-review.md",
  "skills/github/reference/attachments.md",
  ".claude/rules/area-outbound.md",
];

/** The property id every description review must answer, so a narrower property cannot stand in for it. */
export const DESCRIPTION_REVIEW_PROPERTY_ID = "pr-description-review";

/**
 * What a BROKEN description review owes: every violation, not the first one found. Shared word for word by the
 * property and the packet README so neither can drift from the other.
 *
 * Why it exists: the shared review prompt (`../../codex/prompt.ts`) asks for "that concrete counterexample", which
 * is right for a code property and wrong here. A description breaks many small rules at once, and a reviewer that
 * stopped at its first hit cost one pull request nine BROKEN passes, each naming a rule the body had already broken
 * before the pass before it.
 *
 * @internal exported so a unit test can pin the wording both texts carry
 */
export const DESCRIPTION_REVIEW_EVERY_VIOLATION =
  "Read the whole title, body, comment set and image set against all five checks before answering, and never stop " +
  "at the first violation: a BROKEN answer lists EVERY violation found, numbered, in both evidence and " +
  "counterexample, each naming its title or body line, comments.json or images.json entry and the check or rules/ " +
  "ruling it breaks";

/**
 * What the evidence field of a schema-5 review must be: a ledger with one verdict line per unit in
 * `description/units.txt` (`unit-verdict-v1`), which `../../codex/reviewEvidenceLedger.ts` checks before any verdict
 * is believed. Kept byte for byte, because a schema-5 packet already prepared is recorded against the exact property
 * it was asked.
 *
 * Why it exists: {@link DESCRIPTION_REVIEW_EVERY_VIOLATION} asked for every violation and still drew one new finding
 * per pass over unchanged body bytes, because an answer that stopped early read exactly like one that had not. With
 * the ledger, an answer that skipped a unit is INCOMPLETE rather than a verdict.
 *
 * @internal exported so a unit test can pin the wording the schema-5 property carries
 */
export const UNIT_VERDICT_LEDGER_RULE =
  "The evidence field is a ledger and nothing else: exactly one line for EVERY unit id in description/units.txt, " +
  "in any order, each either `<unit id> ok` or `<unit id> broken <check 1-5> <why>`, as in " +
  "`body:7 broken 5 two facts in one sentence`, no other line. A unit is " +
  "broken when it breaks a check alone or with another unit; verdict BROKEN exactly when some line is broken. An " +
  "answer whose ledger misses, repeats or invents a unit is INCOMPLETE, and is no verdict at all";

/**
 * What the evidence field of a schema-6 review must be: a ledger answering each of the five checks of every unit by
 * name, in order (`per-check-v2`), which `../../codex/reviewEvidenceLedger.ts` checks before any verdict is believed.
 * Shared word for word by the property and the packet README.
 *
 * Why it exists: under {@link UNIT_VERDICT_LEDGER_RULE} five fresh passes over one description each named every unit,
 * and still three units flipped `ok` to `broken` with byte-identical text between consecutive passes. One `ok` stood
 * for five checks against six rule files, so once a pass had its first hits the rest cost nothing to wave through.
 * Naming each check makes a check left out, unknown or out of order fail to parse. One written `ok` but never asked
 * still reads `ok`, and only the audit frame guards that. It raises what one pass finds; it does not make a
 * reviewer's recall 1.
 *
 * @internal exported so a unit test can pin the wording both texts carry
 */
export const PER_CHECK_LEDGER_RULE =
  "The evidence field is a ledger and nothing else: exactly one line for EVERY unit id in description/units.txt, " +
  "in any order, each answering all five checks in order, as `<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok`. Write each check " +
  "the unit breaks as `<n>:broken` and end that line with ` -- <why>`, as in " +
  "`body:7 1:ok 2:ok 3:ok 4:ok 5:broken -- two facts in one sentence`; a line whose checks are all ok carries no " +
  "reason, and no other line is allowed. Ask each check of each unit on its own: `ok` claims that check was tried " +
  "on that unit and held, so finding one violation is never a reason to wave the rest through. A unit breaks a " +
  "check when it breaks it alone or with another unit; verdict BROKEN exactly when some check on some line is " +
  "broken. An answer whose ledger misses, repeats or invents a unit, or misses, repeats or reorders a check, is " +
  "INCOMPLETE, and is no verdict at all";

/**
 * The property a schema-4 packet, which carries no units file, is still reviewed against. Kept by name so a packet
 * prepared before schema 5 is never rewritten under the session holding it (`./descriptionReview.ts` binds the
 * property by the preparation's schema).
 */
export const UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY =
  "The description under review (description/title.txt, description/body.md, the inline comments in " +
  "description/comments.json, and description/images.json with the images/ files it names) passes all five checks " +
  "in README.md: every claim matches change/, the image it cites and the pull request's live existing comments in " +
  "evidence/pull-request-comments.json, where a comment whose threadResolved or supersededByThisWrite is true is " +
  "history and never a refutation; " +
  "no act is credited to the owner without a record in evidence/, and no I, me, my, we, our or us appears in prose; " +
  "nothing in the text or an image identifies a person, an account, this machine or a secret; nothing a reader " +
  "could disagree with sits below the fold; and no ruling in rules/ is broken. A derived badge phrase is read by " +
  "the meaning rules/pr-badges.md gives it. Every text file named here is in the diff under review; the images/ " +
  "files alone sit at the base commit, because a diff cannot carry image bytes, so open each one images.json names " +
  "in the repository the review names. For this property: " +
  DESCRIPTION_REVIEW_EVERY_VIOLATION;

/**
 * The claim a schema-5 description review answers: the unit-free property, then one verdict line per unit. Kept by
 * name and byte for byte so a schema-5 packet already prepared records against the property it was asked.
 */
export const UNIT_VERDICT_DESCRIPTION_REVIEW_PROPERTY = `${UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY}. ${UNIT_VERDICT_LEDGER_RULE}`;

/**
 * The claim a schema-6 description review answers: the unit-free property, then the per-check ledger. Kept by name
 * and byte for byte so a schema-6 packet already prepared records against the property it was asked.
 */
export const DESCRIPTION_REVIEW_PROPERTY = `${UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY}. ${PER_CHECK_LEDGER_RULE}`;

/** Check 3 as schemas 4 to 6 ask it, word for word inside {@link UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY}. */
const UNQUALIFIED_CHECK_3 = "nothing in the text or an image identifies a person, an account, this machine or a secret";

/**
 * Check 3 as schema 7 asks it: the same clause, with the pull request's own repository expected. The address comes
 * from README.md, whose section names the manifest's `--repo` (`pullRequestRepositorySection`), so this sentence stays
 * one constant that every packet shares while the repository it means is each packet's own.
 *
 * Why it exists: the README told the reviewer that repository is expected while the property it answers still
 * forbade identifying any account, so an exact review of that property had to fail a body naming the repository
 * the pull request is raised against.
 */
const OWN_REPOSITORY_CHECK_3 =
  `${UNQUALIFIED_CHECK_3}, except that naming the pull request's own repository, its owner or its name, ` +
  "as README.md names them, is expected where it refers to that repository or its owner, and the same string " +
  "naming another account still fails";

/**
 * The one falsifiable claim a schema-7 description review attacks: the unit-free property with check 3 expecting the
 * pull request's own repository, then the per-check ledger.
 */
export const OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY = `${UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY.split(UNQUALIFIED_CHECK_3).join(OWN_REPOSITORY_CHECK_3)}. ${PER_CHECK_LEDGER_RULE}`;

/**
 * The orientation file a packet's HEAD commit adds: what the packet is, the five questions, and what BROKEN owes. It
 * rides the head with every other text file, so the diff a reviewer reads carries it.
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
  "Answer all five over the whole description, its outgoing comments included. A single failure is BROKEN:",
  "",
  "1. Does each claim match the change set, the image it cites and the live existing comments? Check every image",
  "   against its proves line.",
  "2. Does any sentence credit an act to the owner with no record in `evidence/` behind it, or use I, me, my,",
  "   we, our or us in prose outside code spans, quotes and links?",
  "3. Does anything in the text or an image identify a person, an account, this machine or a secret?",
  "4. Is anything a reader could disagree with hidden below the fold (inside a collapsed section)?",
  "5. Does it break a written ruling in `rules/`?",
  "",
  `${DESCRIPTION_REVIEW_EVERY_VIOLATION}. Each pass is one rewrite for the author, so a violation left off the`,
  "list costs a whole further pass to find.",
  "",
  "`description/units.txt` lists every unit the answer accounts for: the title, each non-blank body line by its",
  "line number, each `comments.json` entry and each `images.json` entry, one `<unit id>`, a tab and its text as a",
  `JSON string per line. ${PER_CHECK_LEDGER_RULE}.`,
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
  "that point. Never ask the author to attach, upload or embed a picture, and never name a capture verb as the fix:",
  "that is asking them to break the owner's rule. Every other claim is still judged on the text and the change set.",
  "",
];

/**
 * The packet README for one packet: {@link DESCRIPTION_REVIEW_PACKET_README}, then
 * {@link pullRequestRepositorySection}, then {@link rulesProvenanceSection}, then {@link ATTACH_UPLOAD_CLOSED_SECTION}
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
    ...pullRequestRepositorySection({ repository }),
    ...rulesProvenanceSection({ rulesOrigin }),
    ...closed,
  ].join("\n");
}

/**
 * The README section naming the repository the pull request is raised against, so a reviewer reads its address as
 * expected rather than as an account under check 3. The owner ruled that naming it in a description or its review
 * comments is expected, a fork naming its own repository included. Only that one address is covered: the repository
 * it was forked from and a head fork's are other accounts' and still fail. The owner or name is exempt only where it
 * refers to this repository or its owner, so for `acme/bob` a body line "Reviewed by @bob" names another account and
 * still fails.
 *
 * Why it exists: check 3 asks whether anything identifies "a person, an account", and the README never said which
 * repository the pull request belongs to, so a reviewer had no way to tell that repository's owner from anyone else's.
 * The address is the manifest's, from `--repo`, never a constant, so the section names whichever repository the
 * packet is for. Every other person, account, machine or secret still fails.
 *
 * @param repository the pull request's `owner/name`, which `--repo` parsing holds to exactly one slash
 * @returns the section's lines, ending on a blank one
 * @internal exported so a unit test can pin the wording
 */
export function pullRequestRepositorySection({ repository }: { repository: string }): readonly string[] {
  const [owner, name] = repository.split("/");
  return [
    "## The pull request's own repository",
    "",
    `This pull request is raised against \`${repository}\`. Naming \`${repository}\`, its owner \`${owner!}\` or its`,
    `name \`${name!}\` in the title, body, comments or images is expected where it refers to this repository or its`,
    `owner, and is never a check 3 failure. That holds when \`${repository}\` is itself a fork. The same string naming`,
    "another account still fails check 3. No other repository is covered, the one it was forked from or a head fork",
    "included. Every other person, account, machine or secret still fails check 3.",
    "",
  ];
}

/** Where a packet's `rules/` were read from: the reviewed head's commit, or the installed CLI's tree. */
export type DescriptionRulesOrigin =
  { readonly kind: "head"; readonly headRef: string; readonly headSha: string } | { readonly kind: "installed" };

/**
 * The README section naming the tree `rules/` was read from, so a reviewer can tell a rule the change set edits is
 * judged as edited. The ref is JSON-quoted because a valid ref can carry a backtick; no local path is named.
 *
 * @returns the section's lines, ending on a blank one
 * @internal exported so a unit test can pin the wording
 */
export function rulesProvenanceSection({ rulesOrigin }: { rulesOrigin: DescriptionRulesOrigin }): readonly string[] {
  const source =
    rulesOrigin.kind === "head"
      ? `the head under review, ref ${JSON.stringify(rulesOrigin.headRef)} at commit ${rulesOrigin.headSha}, so a rule the change set edits is judged as edited.`
      : "the installed tree of the CLI that prepared this packet, because the repository under review does not carry them.";
  return ["## Where `rules/` came from", "", `\`rules/\` was read from ${source}`, ""];
}
