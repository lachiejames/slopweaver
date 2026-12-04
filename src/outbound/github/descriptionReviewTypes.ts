/**
 * The shapes of the description review: what a fresh reviewer is shown before a pull-request description reaches
 * GitHub, and the receipt that records what it said.
 *
 * ## What one review is bound to
 *
 * A {@link DescriptionReviewManifest} names everything a published description depends on: the exact title and
 * body bytes, every image with the line it proves, the written rules it was judged against, the change set it
 * describes, and from manifest schema 3 every evidence file the author cited. A write verb never sees that evidence,
 * so it builds the evidence-free {@link DescriptionWriteManifest} and the NEWEST receipt matching it decides. The change set is bound by `changeDigest` (`./descriptionChangeDigest.ts`), never by a head commit, so
 * a rebase that leaves every changed file's content alone keeps the review, while a content change needs a new one
 * unless the description is byte-identical and the change is one `./descriptionReviewMateriality.ts` carries, or the
 * same edit over a moved base (`./descriptionPatchEvidence.ts`). The manifest's own digest is the key a receipt is stored under, which is what makes "one pass per distinct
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
import type { DescriptionPatchEvidence } from "./descriptionPatchEvidence.js";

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
  /**
   * The node id of the GitHub review this comment was submitted in, or null when GitHub names none. Evidence, never
   * bound: it is how a later write recognises the whole round a receipt reviewed once that round is posted
   * (`./descriptionReviewPostedRound.ts`). Absent only on a comment copied before the read selected it, which no
   * round can then be recognised by.
   */
  readonly pullRequestReviewId?: string | null;
}

/** Any comment already on the pull request that the description answers to. */
export type ExistingPullRequestComment = ExistingIssueComment | ExistingReviewComment;

/** What every manifest binds, whichever schema: the description a write sends and what it is judged against. */
interface DescriptionManifestFields {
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

/**
 * The manifest of what a write SENDS, with no cited evidence: the one a write verb can build, because the evidence
 * files are inputs to `review-prepare` alone. Two roles, one shape: the projection a write matches receipts by
 * (`./descriptionReviewWriteMatch.ts`), and the manifest a packet prepared before evidence was bound
 * stored, whose receipt still opens the write it covers.
 */
export interface DescriptionWriteManifest extends DescriptionManifestFields {
  readonly schemaVersion: 2;
}

/**
 * Everything one review is bound to: what the write sends, plus every evidence file the packet committed under
 * `evidence/` for the author (`evidenceSha256`). Its digest keys the receipt, so a packet whose only change is its
 * evidence is a new packet, and a unit carry carries a check that reads `evidence/` only from a source over it.
 */
export interface EvidenceBoundManifest extends DescriptionManifestFields {
  readonly schemaVersion: 3;
  /** sha256 over each cited evidence file's packet path and bytes, in commit order (`./descriptionReviewEvidenceDigest.ts`). */
  readonly evidenceSha256: string;
}

/** Any manifest a preparation or receipt holds: evidence-bound since schema 3, evidence-free before it. */
export type DescriptionReviewManifest = DescriptionWriteManifest | EvidenceBoundManifest;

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
 * own repository and its owner as README.md names them; schema 8 binds {@link SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY},
 * which splits the rules check in two, a ruling broken by a unit's own words (check 5) and a ruling about a unit's
 * place or its relation to another unit (check 6), so a review can carry a unit's verdict on the checks that read the
 * unit alone (`./descriptionReviewUnitCarry.ts`); schema 9 binds
 * {@link EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY}, the same six checks with check 3 expecting only the
 * repository's exact address, the one thing the outbound privacy check forgives; schema 10 binds
 * {@link SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY}, the same six checks with each sentence the units file lists
 * answering the per-sentence rulings by name (`./descriptionReviewSentences.ts`).
 */
export interface DescriptionReviewPreparation extends HistoryShowingFields {
  readonly schemaVersion: 10;
}

/**
 * A schema-9 preparation: schema 10's layout without sentence units, its six-check ledger under
 * {@link EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY}. Read and still reviewable, never written: a packet
 * prepared before schema 10 records under the property it was asked.
 */
interface ExactAddressPreparation extends HistoryShowingFields {
  readonly schemaVersion: 9;
}

/**
 * A schema-8 preparation: schema 9's layout and six-check ledger under {@link SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY},
 * whose check 3 expects the repository's owner or name standing alone. Read and still reviewable, never written: a
 * packet prepared before schema 9 records under the property it was asked.
 */
interface SixCheckPreparation extends HistoryShowingFields {
  readonly schemaVersion: 8;
}

/**
 * A schema-7 preparation: schema 8's layout under {@link OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY}, five checks with
 * one rules check. Read and still reviewable, never written: a packet prepared before schema 8 records under the
 * property it was asked, and its review carries no unit's verdict.
 */
interface OwnRepositoryPreparation extends HistoryShowingFields {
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
  | ExactAddressPreparation
  | SixCheckPreparation
  | OwnRepositoryPreparation
  | PerCheckPreparation
  | UnitVerdictPreparation
  | UnitFreePreparation
  | HistoryFreePreparation
  | BaseEvidencePreparation;

/**
 * A preparation a new review may still bind to: schema 10, or a schema-9, schema-8, schema-7, schema-6, schema-5 or
 * schema-4 packet answering the property it was prepared under.
 */
export type ReviewableDescriptionPreparation =
  | DescriptionReviewPreparation
  | ExactAddressPreparation
  | SixCheckPreparation
  | OwnRepositoryPreparation
  | PerCheckPreparation
  | UnitVerdictPreparation
  | UnitFreePreparation;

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
 * A receipt over a packet prepared before schema 8, still written for one: it names the threads its reviewer was told
 * are history, carries the tree delta its reviewer read, so carrying it over an immaterial change reads nothing but
 * the receipt itself, and carries the existing comments its reviewer read, so a later write whose only difference is a
 * provider-resolved thread, or the reviewed round posted, can be decided from the receipt alone
 * (`./descriptionReviewCommentCarry.ts`).
 */
export interface SelfContainedReceipt extends DeltaCarryingFields {
  readonly schemaVersion: 5;
  /** The packet's existing comments, which hash to `manifest.existingCommentsSha256`; copied at record time. */
  readonly reviewedExistingComments: readonly ExistingPullRequestComment[];
}

/** One check's status on one unit. */
export type UnitCheckStatus = "ok" | "broken";

/** One unit as a receipt stores it: its effective checks, after any carry. */
export interface ReviewedDescriptionUnit {
  readonly id: string;
  readonly text: string;
  /** Checks 1 to n, in order. */
  readonly checks: readonly UnitCheckStatus[];
}

/** One fresh verdict a carry overrode, kept so an over-carry is findable afterwards. */
export interface CarriedDescriptionUnit {
  readonly unitId: string;
  /** The receipt whose effective ledger held the same text. */
  readonly fromReceiptId: string;
  /** The 1-based checks turned from broken to ok. */
  readonly carriedChecks: readonly number[];
  readonly freshChecks: readonly UnitCheckStatus[];
  readonly freshReason: string;
}

/**
 * What a receipt over a six-check packet (schema 8 or 9) carries, whichever of its two schemas it was written under:
 * {@link SelfContainedReceipt}'s fields, plus the effective per-unit ledger, so a later review of the same evidence can
 * carry an unchanged unit's verdict check by check (`./descriptionReviewUnitCarry.ts`). `verdict` is the effective
 * one, after any carry; `freshVerdict` is what the reviewer itself said, and `carriedUnits` names every check a carry
 * turned from broken to ok, with the reason it replaced.
 */
interface UnitLedgerFields<PreparationSchema extends 8 | 9 | 10> extends DeltaCarryingFields {
  /** The packet's existing comments, which hash to `manifest.existingCommentsSha256`; copied at record time. */
  readonly reviewedExistingComments: readonly ExistingPullRequestComment[];
  /**
   * The packet schema the review answered, which a later carry must share: it names the property the review was
   * asked, so a receipt's own layout stays one schema while the property it answered moves.
   */
  readonly preparationSchemaVersion: PreparationSchema;
  /** sha256 of the packet's README.md at its head commit, which a later carry must share. */
  readonly packetReadmeSha256: string;
  /** The verdict the reviewer gave, before any carry. */
  readonly freshVerdict: "CLEAN" | "BROKEN";
  /** Every unit in the packet's units file, in order, with its effective checks. */
  readonly reviewedUnitLedger: readonly ReviewedDescriptionUnit[];
  /** Every fresh verdict a carry overrode; empty when nothing carried. */
  readonly carriedUnits: readonly CarriedDescriptionUnit[];
}

/**
 * The receipt a review of a schema-8, schema-9 or schema-10 packet is written as: the unit ledger, plus the evidence of
 * the patch its reviewer read, so a later carry can tell a rebase that moved only the base under the same edit from a
 * changed edit (`./descriptionPatchEvidence.ts`). A schema-10 ledger stores its units alone; its sentence lines were
 * held to their units at record and stay in the review's own artifact.
 */
export interface UnitLedgerReceipt extends UnitLedgerFields<8 | 9 | 10> {
  readonly schemaVersion: 7;
  /** The identity and binary paths of the packet's `change/diff.patch`, read at record time. */
  readonly reviewedPatch: DescriptionPatchEvidence;
}

/**
 * A unit-ledger receipt bound to its change digest alone, carrying no patch evidence. Read only: its evidence must
 * match the fresh review's change digest byte for byte.
 */
export interface DigestBoundUnitLedgerReceipt extends UnitLedgerFields<8> {
  readonly schemaVersion: 6;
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
  | UnitLedgerReceipt
  | DigestBoundUnitLedgerReceipt
  | SelfContainedReceipt
  | CommentFreeReceipt
  | HistoryBoundReceipt
  | HistoryFreeReceipt;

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
 * Check 3 as schemas 7 and 8 ask it, kept byte for byte for a packet already prepared under either: the same clause,
 * with the pull request's own repository expected. Schema 9 narrows it ({@link EXACT_OWN_REPOSITORY_ADDRESS_CHECK_3}).
 * The address comes from README.md, whose section names the manifest's `--repo` (`pullRequestRepositorySection`), so
 * this sentence stays one constant that every packet shares while the repository it means is each packet's own.
 *
 * Why it exists: the README told the reviewer that repository is expected while the property it answers still
 * forbade identifying any account, so an exact review of that property had to fail a body naming the repository
 * the pull request is raised against.
 */
const OWN_REPOSITORY_CHECK_3 =
  `${UNQUALIFIED_CHECK_3}, except that naming the pull request's own repository, its owner or its name, ` +
  "as README.md names them, is expected where it refers to that repository or its owner, and the same string " +
  "naming another account still fails";

/** The unit-free property with schema 7's check 3, which schemas 7 and 8 both build on. */
const OWN_REPOSITORY_UNIT_FREE_PROPERTY =
  UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY.split(UNQUALIFIED_CHECK_3).join(OWN_REPOSITORY_CHECK_3);

/**
 * The claim a schema-7 description review answers: the unit-free property with check 3 expecting the pull request's own
 * repository, then the per-check ledger. Kept by name and byte for byte so a schema-7 packet already prepared records
 * against the property it was asked.
 */
export const OWN_REPOSITORY_DESCRIPTION_REVIEW_PROPERTY = `${OWN_REPOSITORY_UNIT_FREE_PROPERTY}. ${PER_CHECK_LEDGER_RULE}`;

/** How schemas 4 to 7 count their checks, word for word in the property and in what BROKEN owes. */
const FIVE_CHECKS = "all five checks";

/** How schema 8 counts them. */
const SIX_CHECKS = "all six checks";

/** The one rules check as schemas 4 to 7 ask it, word for word inside {@link UNIT_FREE_DESCRIPTION_REVIEW_PROPERTY}. */
const ONE_RULES_CHECK = "and no ruling in rules/ is broken";

/**
 * The rules check as schema 8 asks it, split in two: a ruling a unit's own words break (check 5), and a ruling about a
 * unit's place in the description or its relation to another unit (check 6), which README.md lists word for word.
 */
const TWO_RULES_CHECKS =
  "no ruling in rules/ is broken by a unit's own words; and no ruling in rules/ about a unit's place in the " +
  "description or its relation to another unit is broken, README.md listing word for word which rulings those are";

/**
 * What a BROKEN schema-8 review owes: {@link DESCRIPTION_REVIEW_EVERY_VIOLATION} over six checks. Shared word for word
 * by the property and the packet README.
 *
 * @internal exported so a unit test can pin the wording both texts carry
 */
export const SIX_CHECK_EVERY_VIOLATION = DESCRIPTION_REVIEW_EVERY_VIOLATION.split(FIVE_CHECKS).join(SIX_CHECKS);

/**
 * What the evidence field of a schema-8 review must be: {@link PER_CHECK_LEDGER_RULE} over six checks
 * (`six-check-v3`), with where a ruling is filed looked up in README.md rather than judged. Shared word for word by the
 * property and the packet README.
 *
 * Why it exists: a review that does not converge failed units unchanged since an earlier pass that held them, every
 * measured flip on the one rules check. That check mixed rulings on a unit's own words with rulings on its place or
 * its neighbours, so no check could be carried past an edit to another line. Split, the first kind reads the unit
 * alone and can carry (`./descriptionReviewUnitCarry.ts`); the second never carries past a changed unit.
 *
 * @internal exported so a unit test can pin the wording both texts carry
 */
export const SIX_CHECK_LEDGER_RULE =
  "The evidence field is a ledger and nothing else: exactly one line for EVERY unit id in description/units.txt, " +
  "in any order, each answering all six checks in order, as `<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok`. Write each " +
  "check the unit breaks as `<n>:broken` and end that line with ` -- <why>`, as in " +
  "`body:7 1:ok 2:ok 3:ok 4:ok 5:broken 6:ok -- two facts in one sentence`; a line whose checks are all ok carries " +
  "no reason, and no other line is allowed. Ask each check of each unit on its own: `ok` claims that check was tried " +
  "on that unit and held, so finding one violation is never a reason to wave the rest through. A ruling README.md " +
  "lists for check 6 is broken under 6 and every other ruling in rules/ under 5, so where a ruling is filed is looked " +
  "up, never judged. A unit breaks a check when it breaks it alone or with another unit; verdict BROKEN exactly when " +
  "some check on some line is broken. An answer whose ledger misses, repeats or invents a unit, or misses, repeats or " +
  "reorders a check, is INCOMPLETE, and is no verdict at all";

/**
 * The one falsifiable claim a schema-8 description review attacks: schema 7's property with the rules check split into
 * checks 5 and 6, then the six-check ledger.
 */
export const SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY = `${OWN_REPOSITORY_UNIT_FREE_PROPERTY.split(FIVE_CHECKS)
  .join(SIX_CHECKS)
  .split(ONE_RULES_CHECK)
  .join(TWO_RULES_CHECKS)}. ${SIX_CHECK_LEDGER_RULE}`;

/**
 * Check 3 as schema 9 asks it: the same clause, with only the pull request's own repository's exact address expected.
 * The address comes from README.md (`pullRequestRepositorySection`), as schema 7's does.
 *
 * Why it exists: schema 7's and 8's check 3 expected the repository's owner or its name standing alone, while the
 * outbound privacy check every write crosses forgives a private term only wholly inside that exact address
 * (`../privacyCheck.ts`, `../../hygiene/ownRepository.ts`'s `ownAddressRanges`). On an installation whose private terms
 * list its owner, a body the reviewer was told is fine was then refused at the write, so an author could not cite the
 * reviewer's own instructions as proof. The gate forgives the address only between the token edges README.md lists,
 * so the clause defers to that list: a full stop after the address, or a `<code>` tag around it, is not covered. The
 * reviewer now expects exactly what the gate admits, and the gate is unchanged.
 */
const EXACT_OWN_REPOSITORY_ADDRESS_CHECK_3 =
  `${UNQUALIFIED_CHECK_3}, except that naming the pull request's own repository by the exact owner/name address ` +
  "README.md names, in that case and with an edge README.md lists on each side, is expected, a link carrying that " +
  "exact address included; its owner and its name are covered only as the two halves of that address, and either " +
  "one standing alone, or the address with any other edge, is judged like any other string";

/**
 * The one falsifiable claim a schema-9 description review attacks: {@link SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY} with
 * check 3 expecting only the pull request's own repository's exact address.
 */
export const EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY = SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY.split(
  OWN_REPOSITORY_CHECK_3,
).join(EXACT_OWN_REPOSITORY_ADDRESS_CHECK_3);

/**
 * What the evidence field of a schema-10 review must be: {@link SIX_CHECK_LEDGER_RULE} for each unit, plus one line
 * for each of its sentences the units file lists as `<unit id>#<n>`, answering the four per-sentence rulings README.md
 * quotes after counting the sentence's facts (`sentence-audit-v4`). Shared word for word by the property and the packet
 * README.
 *
 * Why it exists: three walkthrough comments, unchanged in bytes, were all-ok in three passes and failed "One fact per
 * sentence" in the fourth. One `5:ok` answered every sentence of a unit at once, so a sentence never read looked
 * exactly like one read and passed, and how strictly "one fact" was read was sampled per pass. A line per sentence, a
 * fact count and a test README.md states make each sentence its own answer.
 *
 * @internal exported so a unit test can pin the wording both texts carry
 */
export const SENTENCE_AUDIT_LEDGER_RULE =
  "The evidence field is a ledger and nothing else: exactly one line for EVERY id in description/units.txt, in any " +
  "order. An id without `#` is a unit: its line answers all six checks in order, as " +
  "`<unit id> 1:ok 2:ok 3:ok 4:ok 5:ok 6:ok`, each check the unit breaks written `<n>:broken` and that line ending " +
  "` -- <why>`. An id `<unit id>#<n>` is the n-th sentence of that unit: its line counts the facts the sentence " +
  "states, then answers the four per-sentence rulings README.md quotes, as " +
  "`<unit id>#<n> facts:1 one-fact:ok mechanism-last:ok taxonomy:ok arithmetic:ok`, each ruling it breaks written " +
  "`<ruling>:broken` and that line ending ` -- <why>`. one-fact is broken exactly when facts is above 1; a broken " +
  "one-fact breaks its unit's check 5, and a broken mechanism-last, taxonomy or arithmetic its unit's check 6. A line " +
  "whose answers are all ok carries no reason, and no other line is allowed. Ask each check of each unit, and each " +
  "ruling of each sentence, on its own: `ok` claims it was tried there and held, so finding one violation is never a " +
  "reason to wave the rest through. A ruling README.md lists for check 6 is broken under 6 and every other ruling in " +
  "rules/ under 5, so where a ruling is filed is looked up, never judged. A unit breaks a check when it breaks it " +
  "alone or with another unit; verdict BROKEN exactly when some check on some unit line is broken. An answer whose " +
  "ledger misses, repeats or invents an id, misses, repeats or reorders a check or ruling, or whose sentence line " +
  "disagrees with its fact count or its unit's line, is INCOMPLETE, and is no verdict at all";

/**
 * The one falsifiable claim a schema-10 description review attacks:
 * {@link EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY} with its ledger rule widened to a line per listed
 * sentence ({@link SENTENCE_AUDIT_LEDGER_RULE}).
 */
export const SENTENCE_AUDIT_DESCRIPTION_REVIEW_PROPERTY =
  EXACT_OWN_REPOSITORY_ADDRESS_DESCRIPTION_REVIEW_PROPERTY.split(SIX_CHECK_LEDGER_RULE).join(
    SENTENCE_AUDIT_LEDGER_RULE,
  );

/**
 * What an earlier verdict on one check must share with the fresh review before it may carry
 * (`./descriptionReviewUnitCarry.ts`):
 *
 * - `always-fresh`: never carries; the fresh verdict always stands.
 * - `same-rules-unit`: the source was judged under the same rules, and the unit is unchanged — the same id and bytes,
 *   or, from a source that also read the same evidence, the same kind and bytes at any line.
 * - `same-rules-description`: the source was judged under the same rules, and no unit changed at all.
 * - `same-evidence-unit`: the source read the same evidence, and the unit's kind and bytes are unchanged.
 * - `same-evidence-description`: the source read the same evidence, and no unit changed at all.
 */
export type UnitCarryDependency =
  "always-fresh" | "same-rules-unit" | "same-rules-description" | "same-evidence-unit" | "same-evidence-description";

/**
 * What each check of {@link SIX_CHECK_DESCRIPTION_REVIEW_PROPERTY} depends on, checks 1 to 6 in order:
 *
 * 1. claims against the change set, images and live comments, which another unit's edit can reframe;
 * 2. an act credited to the owner, which reads `evidence/`;
 * 3. an identifying detail: privacy is ALWAYS judged fresh, so a fresh finding on old text is never overridden;
 * 4. the fold, a unit's place;
 * 5. a ruling the unit's own words break, read against the rules alone, so it survives a moved change set or evidence;
 * 6. a ruling about a unit's place or neighbours, which no other unit's edit may have moved.
 */
export const SIX_CHECK_CARRY_DEPENDENCIES: readonly UnitCarryDependency[] = [
  "same-evidence-description",
  "same-evidence-unit",
  "always-fresh",
  "same-evidence-description",
  "same-rules-unit",
  "same-rules-description",
];

/** Where a packet's `rules/` were read from: the reviewed head's commit, or the installed CLI's tree. */
export type DescriptionRulesOrigin =
  { readonly kind: "head"; readonly headRef: string; readonly headSha: string } | { readonly kind: "installed" };
