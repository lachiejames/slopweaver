/**
 * `session close-done` with no cmux answering: "cmux lists nothing" and "cmux did not answer" are different facts, so
 * neither a cmux proven not running nor an unreachable socket ever drift-closes a cmux row — a dispatch worker's
 * included, whose closed row the chair's fill would otherwise seat a duplicate beside. The empty-list case is the
 * control: the same rows under an inventory that ANSWERED empty are drift-closed, so the two cases discriminate.
 */
import { afterEach, describe, expect, it } from "vitest";

import { closeDoneWithClient } from "../../../../../cli/commands/session/closeDone.js";
import type { CmuxClient } from "../../../../../cmux/client.js";
import { type CmuxError, CmuxErrors } from "../../../../../cmux/errors.js";
import { dispatchSessionName } from "../../../../../cmux/planNames.js";
import { err } from "../../../../../lib/result.js";
import { appendSessionEvent } from "../../../../../sessions/sessionStore.js";
import { fakeClient } from "./closeDoneFakeCmux.js";
import {
  deps,
  errorOf,
  home,
  openKeys,
  outcomesOf,
  reclaimOf,
  removeFixtureDirs,
  SPAWNED_AT,
  spawnedRow,
} from "./closeDoneHarness.js";

afterEach(removeFixtureDirs);

/** A dispatch worker's session key — the row the chair's fill reads as holding nobody once it is closed. */
const WORKER_KEY = dispatchSessionName({ askChannel: "C0AAA", askMessageTs: "1789046247.801199", role: "ask" });

/** A connect nobody listened to, with no other candidate socket: cmux is not running. */
const NOT_RUNNING = CmuxErrors.connectFailed({
  cause: Object.assign(new Error("connect ENOENT /tmp/cmux.sock"), { code: "ENOENT" }),
  connected: false,
  otherCandidateExists: false,
  socketPath: "/tmp/cmux.sock",
});

/** A socket that broke mid-answer: cmux may well be running, so nothing is known about its seats. */
const UNREACHABLE = CmuxErrors.socketUnavailable({ detail: "write EPIPE", socketPath: "/tmp/cmux.sock" });

/**
 * A state home holding one handover seat's open row and one dispatch worker's, neither named by any inventory.
 *
 * @returns the fixture
 */
function seatsFixture(): ReturnType<typeof home> {
  const fixture = home();
  spawnedRow({ home: fixture.home, slug: "a-doc", workspaceRef: "workspace:1" });
  appendSessionEvent({
    event: {
      branch: "live-loop",
      cwd: "/w/.claude/worktrees/live-loop",
      kind: "spawned",
      sessionKey: WORKER_KEY,
      surfaceRef: "surface:2",
      tsIso: SPAWNED_AT,
      workspaceRef: "workspace:2",
    },
    home: fixture.home,
  });
  return fixture;
}

/**
 * A fake cmux whose every inventory read fails with one error.
 *
 * @param error what each listing answers
 * @returns the client, and what it was asked to close
 */
function failingInventory({ error }: { error: CmuxError }): { client: CmuxClient; closed: readonly string[] } {
  const fake = fakeClient({ workspaces: [] });
  const fail = () => Promise.resolve(err(error));
  return {
    client: { ...fake.client, listWorkspaces: fail, listWorkspacesStrict: fail, topologyStrict: fail },
    closed: fake.closed,
  };
}

describe("session close-done with no cmux answering", () => {
  it("keeps every cmux row open, the dispatch worker's included, when no cmux is running", async () => {
    const fixture = seatsFixture();
    const quit = failingInventory({ error: NOT_RUNNING });
    const swept = await closeDoneWithClient({ deps: deps({ client: quit.client, fixture }) });

    expect(outcomesOf(swept)).toEqual([]);
    expect(reclaimOf(swept).refusal).toBe(
      "no cmux is running, so every cmux row is kept as it was (cmux control socket unavailable at /tmp/cmux.sock: connect ENOENT /tmp/cmux.sock)",
    );
    expect(openKeys({ home: fixture.home })).toEqual([WORKER_KEY, "a-doc"]);
    expect(quit.closed).toEqual([]);
  });

  it("refuses the sweep and keeps every cmux row open when the socket is unreachable", async () => {
    const fixture = seatsFixture();
    const down = failingInventory({ error: UNREACHABLE });
    const swept = await closeDoneWithClient({ deps: deps({ client: down.client, fixture }) });

    expect(errorOf(swept)).toBe(
      "the live cmux inventory could not be read — cmux control socket unavailable at /tmp/cmux.sock: write EPIPE",
    );
    expect(openKeys({ home: fixture.home })).toEqual([WORKER_KEY, "a-doc"]);
    expect(down.closed).toEqual([]);
  });

  it("drift-closes the same rows when cmux ANSWERED an empty list — the control the two cases above differ from", async () => {
    const fixture = seatsFixture();
    const empty = fakeClient({ workspaces: [] });
    const swept = await closeDoneWithClient({ deps: deps({ client: empty.client, fixture }) });

    expect(outcomesOf(swept).map((outcome) => outcome.kind)).toEqual(["drift-closed", "drift-closed"]);
    expect(openKeys({ home: fixture.home })).toEqual([]);
  });
});
