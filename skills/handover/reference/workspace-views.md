# Which workspace's view draws a row

The console's context switcher draws each row in exactly ONE workspace, `team` or `self`, read off a stated,
checkable fact of the row: its `workspace:` line, a declared `context=`, the pull requests it names, the Slack
destinations its action sends to — never its `repo:`, which is only the checkout the seat ran in
(`boardRowPlacement`, `site/lib/registerPlacement.ts`).

**What a row states is what the work is FOR, never its origin or the view it was said on.** Every card originates in
the fleet, so what produced it, which seat does the work and which console the owner was looking at decide nothing. A
row is `team` when the work is the organisation's: it reaches a person (a message, drafted or sent, a reply to a
review) or happens in a company repository, even when the card names this installation or its pull requests are this
installation's own. For an organisation that is one person, the team is that person's own life and work outside
Slopweaver: their mail, calendar, money and the people who write to them. A row is `self` when the work ends in
Slopweaver's own engineering: its code, its fleet and its store, a fix to this installation's code included when a
company pull request is what exposed the defect. A stated `team` over this installation's pull requests keeps its
"stated over a conflict" mark, naming the links it overrules.

**The one rule for a row none of those places, or whose facts name both workspaces: it is drawn in `self`, this
installation's own view, marked "placed by default", and never in the team's** (`DEFAULT_WORKSPACE`,
`site/lib/workspacePlacementContext.ts`). The mark is the workspace finding, and it names what the row rests on;
`handover set-workspace <slug> --workspace team|self --because "<why>"` settles it. The card's provenance glyph
reads the same placement (`queueProvenanceOf`, `site/lib/provenance.ts`), so a card and its glyph cannot disagree.

Why one view and not both: a team card drawn on the Slopweaver view and a stateless one drawn on both, where it read
as the team's, are one class of problem to fix, not two cards. A row drawn in both
contexts is claimed by both; one drawn in one, marked, is a claim the owner can correct.

Why `self` is the default and not `team`: a default places rows nobody stated, which are the fleet's own leftovers
far more often than a colleague's work, and the team's view is the one a stray row would put in front of someone
else. A producer that knows whose work a row is says so as it registers (`register --workspace`).

**The one exception** is a card stopping the owner's work, shown in both contexts on purpose
(`shownOnQueue`, [queue-focus](../../../docs/console/queue-focus.md)). On the view that is not its own, its row, its
open panel and the voice's item each say whose card it is and why it is here (`stoppingElsewhere`), so its glyph, mark
and deep link, which all name its own workspace, never read as that view's. A ranked row the board has not yet placed
is unplaced like any other, so the board's tiles fold it in `self` alone until the board reads (`AwaitingBoard`). A
hand step or act waits for the board in neither view (`placementWaits`): a wait, never a double draw. A relay over a finding states no workspace
of its own (`site/lib/relayWorkspace.ts`), so the dispatch row is placed by this same default rather than
inheriting a guess that would outlive the card's own fix.

**A relay over no card states nothing either, whichever console the owner is on.** Placed by the view, every such
relay landed in `self` because that is the view everything already sat in, and each later relay over one of those
cards inherited it. So the row is a marked finding, and the seat that reads its words states whose work it is:
`handover start` prints a NEXT line naming `set-workspace` for a row with no `workspace:`, or one whose reason is the
old view-placed line (`src/handover/workspaceJudgement.ts`).
