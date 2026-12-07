# Composing a C3 description

The SHAPE of a pull-request description is the C3 form, and the gates own it ([pull-requests](pull-requests.md)).
The SENTENCES are the half no gate decides, and this page is that half. `github stack push
--file-example`/`--form-example` and `github pr update --pull` print a short brief of it before you draft or recut
(`src/outbound/github/voiceBrief.ts`), the way `slack voice-rules` briefs a Slack draft.

## The test

Every cell earns its place against one sentence: a good PR shows the owner that there is a real problem, that this PR
makes code changes to solve it, with proof the owner can trust of how it did so, and that it takes little cognitive
effort to understand what the owner is looking at. A cell that does not help show the problem, the change or the
proof, quickly, comes out.

## Before you draft

Run `slopweaver slack voice-rules`. It prints the owner's response shape and the exact rules every above-fold cell is
already gated on. The brief does not copy that shape, because it lives in the owner's own profile, not this
repository.

**What carries from the owner's Slack voice:** lead with what, never the how. No riddles, say the thing. One fact per
sentence. One light hedge per claim, because a hedge is the owner's correctness guard. Plain words a reviewer does not
have to decode.

**What does not:** the Slack word ceiling (each cell has its own cap, which the door refuses past), drip-feeding,
one-message-per-channel, lowercase, and the `yo`/`hey` openers.

## Attribution

- **No first person and no first-person plural** in prose, titles, commit messages or captions; code and quotes
  aside. The subject is the change, the code or a named role: "the pin is the only reason it is vulnerable", never
  "we pinned it".
- **The owner is "the owner"**, every time. A one-off act (a sign-in, a live run, a screenshot) names "the owner" or
  "an agent", which is what `runBy` (on a screenshot or a quote) and `problemSeen.by` record, or `unrecorded`
  when nothing records who ran it;
  anything anyone can re-run names no actor. Never a
  model, session, thread or transcript id: installation state is never published.
- **An opinion carries "probably", "likely" or "unverified".** Nothing about the owner's circumstances.
- **Naming who ran an act and keeping an account out are two rules, and both hold.** "The owner ran the backfill"
  is attribution, never a circumstance. What the run read off the owner's own account is: that account's figures
  (how many chats, rows or messages it holds) never appear. A count of what code or a review did (requests per
  run, review passes on a pull request, a fixture's rows) is not an account's figure, and the number that sells
  the change comes from there: "every run listed the whole history before reading one chat", never "listed all
  1,204 chats".

## The explainer

At most 70 words, and the first thing a reviewer reads after the badges. **Its first two sentences, between them,
name what broke and for whom, and carry the one number that sells it when there is one.** "Whom" is the role the
change affects ("people exporting widgets"), never an event the evidence does not record ("an author waiting on last
night's run"). Each sentence still holds one fact, so the number may sit in the second sentence. Then what this
changes, in plain sentences. A mechanism comes last, if at all, after those two sentences, because a mechanism is what
a reader has to translate into a reason to care.

> People exporting widgets got short reports. **1 report in 40** lost its last entry. This keeps that entry when a
> sheet ends on a blank line.

Five of the owner's calls on the explainer and title are refused at the door and in CI, in a layout-2 or layout-3 body:
Slopweaver's own words (seat, handoff, chain, seed, register, door, lap, row, relay, projection) outside a code run
(`TEAMMATE_WORDS`; a table "row" is refused too, a false positive the owner accepted); an opening on "Anyone",
"Any install" or "Everyone" rather than on the role it hits (`AUDIENCE_UNNAMED`); bold that is not a figure of at most
four words (`BOLD_NOT_A_FIGURE`); a file name, flag, variable or `slopweaver`/`yarn` command as plain text
(`CODE_UNFORMATTED`, every cell); and a bare commit id rather than a link (`COMMIT_UNLINKED`, every cell).

## The cells the badges read

The three hovers are built from cells you write, so write those cells to be read in a hover of at most 200
characters, plain text.

- **A risk item's `worst` is an outcome a reader pictures** ("an export refuses a sheet it used to read"), never a
  property of the change ("a parser branch is unreachable"). The TOP item's `worst` and its check, or why nobody
  checked, ARE the risk hover: `Worst case <worst>. <check>.`. Pick the item's KIND of worst case, which sets the
  level ([pr-badges](pr-badges.md)); the kind is never printed, only the level it implies.
- **The problem's seen line** (`what`) is the problem hover after `Seen <day>:`. Lead with what was seen, in words a
  teammate reads without the fleet's vocabulary: "the nightly export was one row short", never a file path or a verb
  name first. A problem nobody can re-observe on demand is still seen, on the day it was observed.
- **A proof slot's reason is quoted by the proof hover** when that slot has no screenshot, so a proof slot's reason
  is at most two sentences: why there is no screenshot, then where the proof is instead. The second is optional ("The
  checks below are the proof."), points at the checks or a linked record, and never names a test or test cases as
  the proof (`PROOF_IS_TEST_SENTENCE`, below). Each sentence is one fact, and a reader accepts both without opening
  anything.
  A result goes in a check and an unrun check under Not checked; a third sentence is refused as
  `PROOF_REASON_SENTENCES` before any review. The reason is judged on whether it is true of the change, never on
  whether a capture should have been gathered. A reason is a drafting state only: no landing verb lands a slot
  left one ([pull requests](pull-requests.md)), so replace it with a screenshot or a quote before landing.

## The proof slots and checks

- **A screenshot sits under the one line it proves**, at most 25 words, starting from where it was taken: "On this
  branch, `widgets export` keeps the last row." Proof of the problem is the product itself failing on screen; a
  vendor's doc can be linked as cause, never as proof.
- **A proof slot holds a capture, never a sentence about a test.** Where the console shows the change, photograph
  it with `slopweaver browser console-shot`, the one capture verb attach admits. A reason that talks about a
  test is refused: its common shapes, "the unit cases below" included, before any review (`PROOF_IS_TEST_SENTENCE`),
  and the rest by the review. One reason in both slots is refused too (`REASON_REPEATED`). The sentence about the
  test goes under Checks. A slot with a reason renders its heading as `Proof of the problem: not shown`, and is held
  at landing.
- **Where the evidence is text, quote it.** A failing CI job or a command's output is proved by its own lines, not a
  screenshot of a terminal: a `quote` slot carries them verbatim, folded, under the line they prove and a source
  (the job log's link or the command). Paste the real output, never a retyping; quote only the lines that prove it.
  A linked log's quote is its exact lines, and a command's quote is the exact output of the command or pipeline its
  source names. Where that output would show this machine's state (a workspace ref, a socket or home path, a session
  id) or an email or IP address, re-run it on a scratch home with example inputs and quote that run. Where one line
  it needs runs past the quote's width cap, put `fold -w <n>` in the command source, so the wrapped lines are still
  that command's output. A placeholder, an ellipsis, a hand wrap or a cut inside a quoted line is a retyping.
  A check or proof line over its word cap is refused (`WORD_CAP`), and the refusal says output is never trimmed into
  one: it goes verbatim in the quote. A check too long for the fold is over its cap too, so that gate says the same.
- **A check is one sentence with no screenshot**: what was checked and what it showed, under `## Checks` as a list.
  A second sentence is a second check, so a check, a grouped check, a risk item's check and why a risk item was not
  checked each carry exactly one, refused as `CHECK_SENTENCES` before any review with the remedy "split it into two
  checks". The above-the-fold gate names the same split for a packed check, never "make them two sentences".
  A group of checks is a label with its checks nested under it, the base checks everyone shares first
  (`checkGroups`; in an authoring file, a `- <label>` bullet with ` -` bullets under it). Lint, typecheck or a gate
  passing, or work left to CI, is CI's own check list and is refused (`CI_WORK`). Anything not checked goes under
  Not checked, and why, as a short phrase and a reason; that reason is the artifact a reviewer can disagree with.
- **Re-run holds only what re-runs it**: commands, test lists, a short note. Nothing a reviewer must read to judge the
  change belongs in the fold.

## The title

A conventional commit, and the words after the colon say the outcome, never only the mechanism
([pr-titles](pr-titles.md)). `dx(ABC-840): show the integration suite's logs when a test fails`, not
`[ABC-840] lift the integration suite silent logger`. The title also derives the kind labels.

## Composing every cell

- **The fact that most changes a reviewer's verdict goes in the explainer's opening two sentences**
  ([the explainer](#the-explainer)), not the chronology or the biggest
  number: "the pin is the only reason this is vulnerable" on one measured pull request, "none of the vulnerable call
  sites exist in this code" on another. Both were once below the fold, one four folds down.
- **One fact per sentence.** Splitting took the worst measured sentence from 36 words to 14. Length is not the
  target: one rewrite came out a word LONGER and read far better.
- **Do not name every item of a taxonomy above the fold.** Three vulnerability kinds cost 14 words that changed no
  verdict.
- **Never make the owner do arithmetic.** "knip flagged 428 and 117 were kept" beats "cut 428. 117 came back", which
  leaves the reader to subtract.

There is no gate behind which fact leads. That stays a judgement, as
[area-outbound](../../../.claude/rules/area-outbound.md) says; the attribution rule is the one part a scan refuses
where it can be computed.
