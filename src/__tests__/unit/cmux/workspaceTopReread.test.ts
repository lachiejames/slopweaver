/**
 * The cmux client's re-reads of `system.top`: an empty sample cmux itself calls incomplete is asked for again, paused
 * apart, up to three reads in all, and nothing else is. Against a recording fake socket that answers each call from a
 * script, in order, and a pause that records itself in the same log and resolves at once.
 */
import { describe, expect, it } from "vitest";

import { cmuxClientOver } from "../../../cmux/client.js";
import { CmuxErrors } from "../../../cmux/errors.js";
import type { CmuxSocket } from "../../../cmux/socket.js";
import { workspaceTopOver } from "../../../cmux/workspaceTopRead.js";
import { err, ok, unwrap, unwrapErr } from "../../../lib/result.js";

/** One socket call or pause, in the order the client made them. */
type Event = "system.top" | "pause" | "other";

/**
 * A fake socket that answers the Nth `system.top` call with the Nth scripted reply — a call past the
 * script's end gets cmux's typed unknown-method failure — and a pause that resolves at once. Not a mock: plain objects
 * implementing the two seams, logging every call and pause into one list so their order is assertable.
 */
function scriptedSeams({ script }: { script: readonly unknown[] }): {
  socket: CmuxSocket;
  topRereadPause: () => Promise<void>;
  events: Event[];
} {
  const events: Event[] = [];
  let tops = 0;
  const socket: CmuxSocket = {
    call: ({ method, params = {} }) => {
      const asked = method === "system.top" && params["include_processes"] === true && params["workspace_id"] === "U1";
      events.push(asked ? "system.top" : "other");
      const index = tops;
      tops += 1;
      if (!asked || index >= script.length) {
        return Promise.resolve(
          err(CmuxErrors.callFailed({ cmuxCode: "method_not_found", message: "Unknown method", method })),
        );
      }
      return Promise.resolve(ok(script[index]));
    },
    close: () => undefined,
  };
  const topRereadPause = (): Promise<void> => {
    events.push("pause");
    return Promise.resolve();
  };
  return { events, socket, topRereadPause };
}

/**
 * The two process reads over {@link scriptedSeams}, built by `workspaceTopOver` itself.
 *
 * @returns the reads and the shared log of calls and pauses
 */
function scriptedClient({ script }: { script: readonly unknown[] }): {
  client: ReturnType<typeof workspaceTopOver>;
  events: Event[];
} {
  const { events, socket, topRereadPause } = scriptedSeams({ script });
  const client = workspaceTopOver({
    call: ({ method, params }) => socket.call({ method, params }),
    pause: topRereadPause,
  });
  return { client, events };
}

const CLAUDE = { children: [], name: "claude", pid: 4242 };

/** One workspace whose single surface carries `processes`, with the sample's enumeration flag. */
const topReply = ({ processes, complete }: { processes: unknown; complete: boolean }): unknown => ({
  sample: { enumeration_complete: complete },
  windows: [{ workspaces: [{ id: "U1", panes: [{ surfaces: [{ processes }] }] }] }],
});

const emptyIncomplete = topReply({ complete: false, processes: [] });
const wholeWithClaude = topReply({ complete: true, processes: [CLAUDE] });
const INCOMPLETE_REFUSAL =
  "cmux system.top replied with an unusable shape: cmux says its process enumeration was incomplete, so an empty tab in it may be a running one";

describe("cmuxClientOver system.top re-read", () => {
  it("reads an empty, incomplete sample again after a pause and returns the next reply's read, for both readings", async () => {
    const top = scriptedClient({ script: [emptyIncomplete, wholeWithClaude] });
    const trees = scriptedClient({ script: [emptyIncomplete, wholeWithClaude] });

    const read = await top.client.workspaceTop({ workspaceId: "U1" });
    const treeRead = await trees.client.processTree({ workspaceId: "U1" });

    expect(unwrap(read)).toEqual({ surfaces: 1, trees: [CLAUDE], ttys: [], unattributedTtyPids: [] });
    expect(unwrap(treeRead)).toEqual([CLAUDE]);
    expect(top.events).toEqual(["system.top", "pause", "system.top"]);
    expect(trees.events).toEqual(["system.top", "pause", "system.top"]);
  });

  it("re-reads through the client too, with the pause the client was built with", async () => {
    const { events, socket, topRereadPause } = scriptedSeams({ script: [emptyIncomplete, wholeWithClaude] });

    const read = await cmuxClientOver({ socket, topRereadPause }).processTree({ workspaceId: "U1" });

    expect(unwrap(read)).toEqual([CLAUDE]);
    expect(events).toEqual(["system.top", "pause", "system.top"]);
  });

  it("reads a third time when the second sample is empty and incomplete too", async () => {
    const { client, events } = scriptedClient({ script: [emptyIncomplete, emptyIncomplete, wholeWithClaude] });

    const read = await client.processTree({ workspaceId: "U1" });

    expect(unwrap(read)).toEqual([CLAUDE]);
    expect(events).toEqual(["system.top", "pause", "system.top", "pause", "system.top"]);
  });

  it("refuses after a third empty, incomplete sample, and never asks a fourth time", async () => {
    const { client, events } = scriptedClient({
      script: [emptyIncomplete, emptyIncomplete, emptyIncomplete, wholeWithClaude],
    });

    const read = await client.workspaceTop({ workspaceId: "U1" });

    expect(unwrapErr(read).message).toBe(INCOMPLETE_REFUSAL);
    expect(events).toEqual(["system.top", "pause", "system.top", "pause", "system.top"]);
  });

  it("reads a whole sample once, with no pause", async () => {
    const { client, events } = scriptedClient({ script: [wholeWithClaude, emptyIncomplete] });

    const read = await client.processTree({ workspaceId: "U1" });

    expect(unwrap(read)).toEqual([CLAUDE]);
    expect(events).toEqual(["system.top"]);
  });

  it("never re-reads a reply that will not decode, whatever its sample says of the enumeration", async () => {
    const replies = [
      topReply({ complete: true, processes: "not a list" }),
      topReply({ complete: false, processes: "not a list" }),
    ];
    const runs = replies.map((reply) => scriptedClient({ script: [reply, wholeWithClaude] }));

    const reads = await Promise.all(runs.map(({ client }) => client.workspaceTop({ workspaceId: "U1" })));

    expect(reads.map((read) => unwrapErr(read).message)).toEqual([
      "cmux system.top replied with an unusable shape: a pane, surface, process, child, tty pid list or tty in the tab would not decode",
      "cmux system.top replied with an unusable shape: a pane, surface, process, child, tty pid list or tty in the tab would not decode",
    ]);
    expect(runs.map(({ events }) => events)).toEqual([["system.top"], ["system.top"]]);
  });

  it("never re-reads an incomplete sample that still reports a pid, since that read stands", async () => {
    const incompleteWithClaude = topReply({ complete: false, processes: [CLAUDE] });
    const { client, events } = scriptedClient({ script: [incompleteWithClaude, emptyIncomplete] });

    const read = await client.workspaceTop({ workspaceId: "U1" });

    expect(unwrap(read).trees).toEqual([CLAUDE]);
    expect(events).toEqual(["system.top"]);
  });

  it("never re-reads a failed call", async () => {
    const { client, events } = scriptedClient({ script: [] });

    const read = await client.workspaceTop({ workspaceId: "U1" });

    expect(unwrapErr(read).code).toBe("CALL_FAILED");
    expect(events).toEqual(["system.top"]);
  });
});
