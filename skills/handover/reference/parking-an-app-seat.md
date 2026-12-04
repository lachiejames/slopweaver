# Parking a seat the desktop app hosts

`handover park` closes a seat through the harness it runs on — cmux or the desktop app — and never through the other
one. cmux's control socket refuses any process cmux did not start, so an app-hosted seat asking it was refused with
nothing written, and idled open instead of parking. The rest of the park — the hatches, the own-landing refusal, the
journal-before-close order, the wake — is [parking a seat](parking-a-seat.md), unchanged.

## Which harness is the run's, never the caller's

The session ledger's newest row for the slug decides: `app` when it records the desktop app, cmux when it records
cmux or predates the field. Only a run with NO row asks whether the caller is app-hosted. This is the rule `handover
wake` reseats by, so a seat parks and wakes on one harness (`src/cli/commands/handover/parkHarnessChoice.ts`).

Nothing falls back. A ledger line that may be the run's and will not read refuses with nothing written; so does a
caller's app claim that will not stand, wherever that claim is read — never on a run recorded on cmux, whose park goes
through cmux whatever the caller's environment says. A failure on the chosen harness never tries the other one: the
two place a session in different places on the owner's screen, so a close aimed at the wrong inventory is the defect.

## What the app's half does

`src/cli/commands/handover/parkAppSeat.ts` answers the same three asks cmux's screen does:

0. **Vouch** for the caller first. Its environment's app claim is only a claim, and a seat counted as the caller's
   own skips the mid-turn refusal and closes with force, so the app must confirm it (`verifyAppSessionOrigin`)
   before anything is listed. A claim the app will not vouch for refuses the park with nothing written.
1. **Choose** by the same rule (`selectParkWorkspace`, `src/handover/parkPolicy.ts`) over the app's session list:
   `--workspace` among the run's seats, else the one session standing in the run's tree.
2. **Judge** on one fresh read of the app's word on its lifecycle. Its own seat passes, since it is running the park;
   a foreign one the app reads `running` or `starting` is refused through `SLOPWEAVER_ALLOW_PARK_RUNNING_SEAT`; one it
   reads `failed` or gone is refused before the journal. The checkpoint's `screenTail` is what the agent last said.
3. **Close** through the recorder and the open-pull-request guard: forced for its own seat or a hatch-forced one, else
   only on two idle looks. The app ends the session's whole process group itself, so nothing is reaped.

Residue, stated: the app's `state` moves only on a turn the app itself submitted, so a foreign seat woken another way
can read `idle` while it runs tool calls, and the app's protocol carries no composer, so a line queued for a seat
parking itself is closed with it.
