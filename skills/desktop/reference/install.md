# An install from a seat the app hosts

`slopweaver desktop install` quits the running app before it swaps the new build in. The desktop app ends every
hosted session's process group when it quits, SIGTERM then SIGKILL five seconds later
(`desktop/src/sessionProcessGroup.ts`). So an install run in place from a seat the app hosts would be killed with that
seat, after the build and before the swap and the reopen. That leaves the old app installed and the app closed.

MEASURED once: the install exited 137 after its `built:` line, and the supervisor chair stayed
down for about 14.5 hours. The app's own Update was never exposed, because the app launches `desktop update` detached.

## What the verb does instead

When `SLOPWEAVER_APP_SESSION_ID` is set (any value, blank included), `desktop install` does three things in the seat:

1. It refuses a live voice call (`CALL_LIVE`), or a call lease it cannot read, so that refusal reaches the seat that
   asked.
2. It makes `~/Library/Application Support/Slopweaver/updates/`, beside the app's own update logs.
3. It starts `<code root>/bin/slopweaver desktop install --home <home>` in a new process group, with output appended
   to `desktop-install-<UTC instant>-<pid>.log` in that folder. Then it prints the `detached:` line and exits 0.

The code root is the tree whose code is running the verb, found from the module, not the working directory. It is
the plugin root or `SLOPWEAVER_CLI_DIR` that `bin/slopweaver` picked. The child runs that same code, because
`SLOPWEAVER_CLI_DIR` is pinned to it. It runs from the checkout the caller stands in, so it builds the same
`desktop/` an install run in place would. It runs without the app's
session key, so it installs in place and never detaches again. It is the only process that takes the
`desktop-install` lock, so two hand-offs still take turns: the second writes `INSTALL_IN_PROGRESS` to its own log. It
checks for a live call again, and a call begun since the seat's check is refused into the log, with the old app left
running.

The code is in `src/cli/commands/desktop/installDetach.ts`. The detached launch is shared with the unasked worktree
prune, in `src/lib/detachedProcess.ts`.

## Reading what happened

The `detached:` line is not the install. Your seat ends when the install quits the app, so the session that reads the
outcome is usually the next one, a Recovery chair or a reseated seat.

- The log path is in the `detached:` line. If that line is lost, the newest `desktop-install-*.log` in
  `~/Library/Application Support/Slopweaver/updates/` is the one to read.
- It finished when the log has an `installed:` line and an `opened:` line. Any other last line is the error that
  stopped it, with the same codes and messages as an install run in place (the skill's failure list).
- The installed build is in `/Applications/Slopweaver.app/Contents/Info.plist`, under `CFBundleVersion` and
  `SlopweaverBuildSha`.

## What can still leave the app closed

- The child is killed after it quits the app, by the owner, the OS or a power loss. The new process group protects
  it from the app's quit, and from nothing else.
- A failure after the swap whose rollback also cannot reopen the previous app. `ROLLED_BACK` reopens it;
  a rollback that fails reports why and leaves recovery to the next install.
- A first install has no previous app to put back.
- The launcher vanishes between the seat's check and the child's exec. The error lands in the log, and the old app
  was never quit.
