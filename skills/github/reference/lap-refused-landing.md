# A refused landing — what a green lap says when the merge still says no

Part of [the local lap](local-lap.md).

**A stack opened DURING the lap is seen only at the landing.** `--land` checks native-stack membership before the
first lane, but opening a pull request on this one's head branch joins it to a native stack after that check
ran, so the real merge refuses it after every lane went green. That refusal does not cost the lap. Once both refs
re-read unmoved and the merge refuses, a single `--land` prints one `not landed` line: the green stands at that
head over that base, and the same command with `--land-only` in place of `--land` re-tries the landing with no
lane (`src/cli/commands/github/lapRefusedLanding.ts`).

**The line reads the pull request again, right then.** It goes through the merge's own reader and never through
the child's output, since the merge runs as a child process answering only its exit code. A member is told to
take it out with `github stack remove` first, or, when its stack lands on a queued branch, to use `github
enqueue`, never `--land-only`. A pull request in no stack, or one whose read failed (the line says so), gets no
stack verb. A batch member and a `--land-only` landing print no such line.

**Residue, stated.** The re-read after a refused merge is a second observation, so a stack opened or removed
between the two can make the line describe the later state. The advice is advisory, and the merge printed its
own reasons above it.
