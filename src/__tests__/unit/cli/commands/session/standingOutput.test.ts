/**
 * What `session standing` publishes once a snapshot is built: a freshness transition onto the supervisor stream,
 * written into a throwaway home and read back, and only when the answer CHANGED. The snapshot itself is
 * `./standing.test.ts`'s.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import type { SessionStandingSnapshot } from "../../../../../cli/commands/session/standing.js";
import { publishTransitions } from "../../../../../cli/commands/session/standingOutput.js";
import { readSupervisorEventsTail } from "../../../../../events/store.js";
import { unwrap } from "../../../../../lib/result.js";
import { gradeStandingTree, standingSessionFreshness } from "../../../../../live/standing/freshness.js";
import { FABLE_CHAIR_REQUIREMENT } from "../../../../../supervisor/chairPolicy.js";
import { inMemorySupervisorEvents } from "../../../../supervisorEventFake.js";

const homes: string[] = [];

afterEach(() => {
  for (const dir of homes.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh, empty state home. */
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "standing-output-"));
  homes.push(dir);
  return dir;
}

/** The loop's folded freshness, so far behind on a sensitive path that it grades stale. */
const STALE_LOOP = standingSessionFreshness({
  session: "loop",
  trees: [
    gradeStandingTree({
      reading: { behind: 63, changedPaths: ["skills/loop/SKILL.md"], head: "923f6490", path: "/wt/x" },
      role: "bin",
    }),
  ],
});

/** A whole snapshot, the loop's freshness as given and nothing else measured. */
function snapshot({ loopFreshness }: { loopFreshness: SessionStandingSnapshot["loop"]["freshness"] }) {
  return {
    keepAlive: {
      candidates: [],
      cwd: undefined,
      duplicates: [],
      freshness: undefined,
      grade: undefined,
      live: false,
      queued: [],
      state: "unrecorded",
      watchId: undefined,
      why: "keep-alive: no record",
    },
    loop: { armId: "a1", cwd: "/wt/x", freshness: loopFreshness, grade: "stale", live: true, sessionKey: "k" },
    problems: [],
    supervisor: {
      binPath: undefined,
      chair: { cause: "no-chair", kind: "unresolved", why: "no record" },
      chairRequirement: FABLE_CHAIR_REQUIREMENT,
      freshness: undefined,
      grade: undefined,
      workspaceCwd: undefined,
    },
  } satisfies SessionStandingSnapshot;
}

describe("publishTransitions", () => {
  it("publishes a stale loop once, and not again while it stays stale", async () => {
    const dir = home();
    const { port } = inMemorySupervisorEvents();
    await publishTransitions({ events: port, home: dir, nowMs: 0, snapshot: snapshot({ loopFreshness: STALE_LOOP }) });
    await publishTransitions({
      events: port,
      home: dir,
      nowMs: 1000,
      snapshot: snapshot({ loopFreshness: STALE_LOOP }),
    });

    const events = unwrap(await readSupervisorEventsTail({ events: port, home: dir }));
    // Only a standing event carries `session`; narrowing in the callback keeps every other member out of the row.
    expect(events.map((event) => [event.kind, "session" in event ? event.session : "-", event.atIso])).toStrictEqual([
      ["stale", "loop", "1970-01-01T00:00:00.000Z"],
    ]);
  });

  it("publishes nothing when no session's freshness was measured", async () => {
    const dir = home();
    const { port } = inMemorySupervisorEvents();
    await publishTransitions({ events: port, home: dir, nowMs: 0, snapshot: snapshot({ loopFreshness: undefined }) });

    expect(unwrap(await readSupervisorEventsTail({ events: port, home: dir }))).toStrictEqual([]);
  });

  it("publishes nothing when the stream will not read, rather than reading every session as changed", async () => {
    const dir = home();
    const { port, ledger } = inMemorySupervisorEvents();
    ledger.failNext({ code: "storeUnavailable" });
    await publishTransitions({ events: port, home: dir, nowMs: 0, snapshot: snapshot({ loopFreshness: STALE_LOOP }) });

    expect(unwrap(await readSupervisorEventsTail({ events: port, home: dir }))).toStrictEqual([]);
  });
});
