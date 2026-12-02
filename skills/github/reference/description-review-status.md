# Description review status — does the receipt still carry?

After a rebase or a rule change, ask before writing. `pr update --dry-run` stops before the review check and a
no-op update runs none, so neither answers it; this verb does, and writes nothing:

```bash
slopweaver github pr review-status --repo <owner/name> --number <n> [--head <ref>] [--cwd <dir>] [--json]
```

It reads the pull request ONCE (title, body, head, every comment) and judges it with the gate's own decision
(`assessDescriptionReview`, `src/outbound/github/descriptionReviewGate.ts`), so it cannot disagree with the write.
Before the gate it matches each screenshot to its upload receipt exactly as the write's own check does
(`makeDescriptionReviewCheck`, `src/cli/commands/github/descriptionReviewCheck.ts`), so a missing one exits 1
here because the write refuses on it too. A live body no C3 form can be recovered from (a hand edit on GitHub)
exits 1 at that step, before the gate: no write sends such a body, so there is no receipt question to answer. It
names the receipt that decision used: the matched one, or the nearest when none covers it. Each bound field
(repository and base, title, body, outgoing comments, existing comments, images, rules, change set) gets the
receipt's value, the live one and `match`, `differs` or `no-receipt`. A retired schema-1 receipt file the carries'
store read passed over is listed among the reasons as `skipped <path>: …`, beside the verdict and never in place of
one.

| Exit | Meaning                                                                                         |
| ---- | ----------------------------------------------------------------------------------------------- |
| 0    | an exact or carried CLEAN review covers it: the review gate opens the write                     |
| 3    | no review covers it, a history thread a CLEAN review read as resolved live again included       |
| 1    | the review of these exact bytes is BROKEN, a read failed, or a screenshot has no upload receipt |
| 2    | a usage problem                                                                                 |

It leaves no pending packet, no door record and nothing on GitHub. `--head` names a rebased local commit, so a
session can ask before force-pushing it; `--cwd` names the checkout holding it.

**Four limits, stated:**

- It judges a write posting NO inline comments. Once a push posted the round a receipt reviewed, it still carries
  that receipt when the round is on GitHub byte for byte ([history](description-review-history.md)); a write
  carrying a NEW round binds different outgoing comments, so it can still miss where this says the receipt carries.
  A write that posts the reviewed round again, after it is already on GitHub, still owes a review: the second copy
  is not what the review read.
- `origin/<base>` is read as it stands, with no fetch. Fetch first when it may be stale, or the change set is judged
  against an old merge base.
- A push or an edit after its one read is not seen. Ask again after anything moves.
- "Writes nothing" means nothing of its own. Its change-set reads are the gate's own `git` reads, so in a partial
  clone git may fetch a missing object into `.git`, exactly as the write's check would.

Back to [the description review](description-review.md).
