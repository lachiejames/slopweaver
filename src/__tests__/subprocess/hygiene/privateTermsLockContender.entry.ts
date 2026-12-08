/**
 * One contender in the private-terms lock race (`privateTermsLockRace.test.ts`): spins until a shared start instant,
 * then tries the lock in a tight loop until it holds it once or the deadline passes. Holding it, it busy-waits the
 * hold, records `entered <pid> <enterMs> <leaveMs>`, and EXITS WITHOUT RELEASING, so its lock is left naming a pid
 * that has just died and every handoff in the race is a stale-lock clear contended by every contender still
 * spinning. A contender that never got in records `starved <pid> <last refusal>`. It carries its own pid because
 * `tsx` is a shim whose pid is not the node process's. Not a test file: it is the process the race test spawns.
 */
import { writeFileSync } from "node:fs";

import { processPidAlive, takePrivateTermsLock } from "../../../hygiene/privateTermsLock.js";

const [lockPath, outcomeFile, startAtMs, holdMs, deadlineMs] = process.argv.slice(2);
if (
  lockPath === undefined ||
  outcomeFile === undefined ||
  startAtMs === undefined ||
  holdMs === undefined ||
  deadlineMs === undefined
) {
  throw new Error("usage: privateTermsLockContender <lockPath> <outcomeFile> <startAtMs> <holdMs> <deadlineMs>");
}

while (Date.now() < Number(startAtMs)) {
  // A clock barrier: whatever of the tsx start-up skew happened before this instant is absorbed here.
}

let lastRefusal = "never tried";
let entered = false;
while (!entered && Date.now() < Number(deadlineMs)) {
  const result = takePrivateTermsLock({ path: lockPath, pidAlive: processPidAlive });
  if (result.isOk()) {
    entered = true;
    const enteredAt = Date.now();
    const leaveAt = enteredAt + Number(holdMs);
    while (Date.now() < leaveAt) {
      // Hold long enough for any second holder to overlap it visibly.
    }
    writeFileSync(outcomeFile, `entered ${String(process.pid)} ${String(enteredAt)} ${String(Date.now())}\n`);
  } else {
    lastRefusal = result.error.kind === "held" ? result.error.why : `io ${String(result.error.cause)}`;
  }
}
if (!entered) {
  writeFileSync(outcomeFile, `starved ${String(process.pid)} ${lastRefusal}\n`);
}
