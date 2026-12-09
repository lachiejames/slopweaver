# `fseventsd-bloated`: the owner's root restart, never during a call

fseventsd once held 10.34 GB at about 110% CPU, and every hook on the machine queued behind it. Only a
restart clears that, and it needs root, so the card puts `sudo killall fseventsd` on the owner's pasteboard (read from
`WATCHED_DAEMONS`, `src/live/machine/daemonWatch.ts`). The line is 2 GiB, above `machine watch`'s 1 GB
investigate line, because this asks for an act with a cost. One card per balloon, keyed by fseventsd's pid: a restart
gives a new pid, and the next pass reads clear and settles the card.

- **Never during a call.** The restart itself stalled configd for about a minute while the new fseventsd rebuilt
  (measured once): watchdogd killed configd and the IPv4 routes dropped for about 370 ms, which dropped
  the owner's call. So while any console holds a live call lease (`src/desktop/callLeases.ts`, the same read the desktop
  install refuses on), the reading is `unmeasurable`. That posts nothing new and settles nothing, so a card already
  up stays, and its `where` says not during a call. A lease listing that could not be read is `unmeasurable` too,
  never "no call".
- **The first read over the line keeps the evidence.** The unified log ages out within hours (one
  balloon's stuck client was unnameable a day later), so that pass writes
  `<runtime>/fseventsd-onset/<pid>.log` in the home's runtime directory, gone with a reboot: fseventsd's own `log show` lines bar the
  `Resolve user group` flood, plus `ps` over every client pid they name. One file per pid, made with an exclusive
  create, and the capture runs during a call too, because it only reads. A failed `log` read or write goes to stderr
  and the next pass retries it; a failed `ps` is written into the capture beside the log and never retaken, because
  a later `ps` describes whatever holds those pids by then. It never changes the reading
  (`src/monitor/fseventsdOnset/`).
- **The card first, the evidence after.** The capture's `log` read may take its whole 120 s bound, which is the
  tick's whole budget for this reading, so the source defers it (`MonitorObservation.afterActions`,
  `src/monitor/types.ts`) and the pass runs it only once every reading of that pass has posted, settled or been
  refused. A fired `monitor check` runs it later still, after its fired stages, report and push and once its
  fired-pass lock is released: held, a 120 s read outlasted a second fired pass's 30 s wait, so that pass posted
  nothing until a later one. A pass killed during the `log` read has no card write left to make, which is not a promise of a card.
  It may have written none for this reading: a rehearsal writes none, a pass that lost its fired-pass lease before
  this reading writes nothing for it, an `unmeasurable` reading posts nothing new, and a post can be refused.
- **Not floating.** It was asked for as a hand step on the owner's queue, and every floating monitor cites a ruling asking
  for the note.
- **Two producers, the tick and the prune.** It is fired every `tick open` (`src/supervisor/scratch/tickCapture.ts`)
  and by every `worktree prune --apply` that stands down on a ballooned fseventsd
  (`src/cli/commands/worktree/fseventsdCard.ts`). The prune is the one that matters: it is hook-driven, while a chair
  on the last Claude plan has no timer sweep, and an eleven-hour balloon once went uncarded because no tick ran. The
  card is keyed by pid, so while it stays open an hourly stand-down on the same balloon posts nothing more; settled
  while the pid is still over the line, it posts again as `.2`, the lane's arrival rule.
- **Worse is bytes.** It declares `worsens` on the subject's `footprintBytes`, so its note offers **When it gets
  worse**: the push note stays down until a pass reads the same pid holding strictly more than it did at the owner's press
  ([snoozing](../../hand/reference/snoozing.md)).
