/*
 * Removing a train's branch over plain seams: a scripted tip read, a delete that is logged, and a teardown registry
 * that only hands the teardown back. What is pinned is that the branch is deleted only at the tested commit and read
 * back gone, that a moved or surviving branch is named, and that the held removal runs once, throws to a drain, and
 * answers lines to the train's own flow.
 */
import { describe, expect, it } from "vitest";

import { holdTrainBranch, removeTrainBranch } from "../../../../../cli/commands/github/lapTrainBranch.js";
import { toIngestError } from "../../../../../lib/ingestError.js";
import { err, errAsync, ok, okAsync, type Result } from "../../../../../lib/result.js";

const TESTED = "a".repeat(40);
const MOVED = "b".repeat(40);
const BRANCH = `train/${TESTED}`;
const AT = { branch: BRANCH, owner: "o", repo: "r" };

/** Remove the branch over scripted tip reads, the last repeating, and a delete answering `deleted`. */
async function removeOver({
  tips,
  deleted = ok(undefined),
}: {
  tips: readonly (string | undefined | "unreadable")[];
  deleted?: Result<void>;
}): Promise<{ readonly lines: readonly string[]; readonly deletes: number; readonly out: readonly string[] }> {
  let read = 0;
  let deletes = 0;
  const out: string[] = [];
  const lines = await removeTrainBranch({
    api: {
      branchTip: () => {
        const tip = tips[Math.min(read, tips.length - 1)];
        read += 1;
        if (tip === "unreadable") {
          return errAsync(toIngestError({ error: new Error("the read timed out"), operation: "branchTip" }));
        }
        return okAsync(tip);
      },
    },
    at: AT,
    deleteThroughDoor: async () => {
      deletes += 1;
      return deleted;
    },
    deps: { out: (line) => out.push(line) },
    tested: TESTED,
  });
  return { deletes, lines, out };
}

describe("removeTrainBranch", () => {
  it("deletes a branch standing at the tested commit and reads it back gone", async () => {
    const outcome = await removeOver({ tips: [TESTED, undefined] });
    expect(outcome.deletes).toBe(1);
    expect(outcome.lines).toEqual([]);
    expect(outcome.out).toEqual([`github lap: deleted ${BRANCH}`]);
  });

  it("deletes nothing and says nothing when the branch is not there", async () => {
    const outcome = await removeOver({ tips: [undefined] });
    expect(outcome.deletes).toBe(0);
    expect(outcome.lines).toEqual([]);
  });

  it("leaves a branch that moved off the tested commit standing, and names it", async () => {
    const outcome = await removeOver({ tips: [MOVED] });
    expect(outcome.deletes).toBe(0);
    expect(outcome.lines).toEqual([
      `${BRANCH} now points at ${MOVED}, not the tested ${TESTED}, so it was left standing`,
    ]);
  });

  it("deletes nothing when the branch cannot be read first", async () => {
    const outcome = await removeOver({ tips: ["unreadable"] });
    expect(outcome.deletes).toBe(0);
    expect(outcome.lines).toEqual([
      `${BRANCH} could not be read to delete it (the read timed out); delete it once checked`,
    ]);
  });

  it("says every line of a delete the door refused or GitHub failed", async () => {
    const outcome = await removeOver({ deleted: err(["the door refused it"]), tips: [TESTED] });
    expect(outcome.lines).toEqual([`${BRANCH} was not deleted — the door refused it`]);
  });

  it("names a branch still standing after its delete, and one whose read-back failed", async () => {
    expect((await removeOver({ tips: [TESTED, MOVED] })).lines).toEqual([
      `${BRANCH} still stands at ${MOVED} after its delete`,
    ]);
    expect((await removeOver({ tips: [TESTED, "unreadable"] })).lines).toEqual([
      `${BRANCH} was deleted, but reading it back failed (the read timed out); check it is gone`,
    ]);
  });
});

/** Hold a removal answering `survives`, keeping the teardown the registry was handed so a test can drain it. */
function holdOver({ remove }: { remove: () => Promise<readonly string[]> }): {
  readonly removal: () => Promise<readonly string[]>;
  readonly drain: () => Promise<void>;
  readonly labels: readonly string[];
} {
  const labels: string[] = [];
  let registered: (() => Promise<void>) | undefined;
  const removal = holdTrainBranch({
    branch: BRANCH,
    deps: {
      registerTeardown: ({ label, dispose }) => {
        labels.push(label);
        // Runs the teardown on the first call only, as the lap's registry does, answering that one run after.
        let calls = 0;
        let started = Promise.resolve();
        registered = () => {
          calls += 1;
          if (calls === 1) {
            started = dispose();
          }
          return started;
        };
        return registered;
      },
    },
    remove,
  });
  return { drain: () => registered!(), labels, removal };
}

describe("holdTrainBranch", () => {
  it("registers the removal under the branch's name, and answers no lines once the branch is gone", async () => {
    const held = holdOver({ remove: async () => [] });
    expect(held.labels).toEqual([`the train branch ${BRANCH}`]);
    expect(await held.removal()).toEqual([]);
  });

  it("throws a surviving branch to a drain, and answers the same lines to the train without throwing", async () => {
    let removals = 0;
    const survivor = `${BRANCH} now points at ${MOVED}, not the tested ${TESTED}, so it was left standing`;
    const held = holdOver({
      remove: async () => {
        removals += 1;
        return [survivor];
      },
    });
    await expect(held.drain()).rejects.toThrow(survivor);
    expect(await held.removal()).toEqual([survivor]);
    expect(removals).toBe(1);
  });

  it("says a removal that threw before naming the branch's state, rather than reading it as gone", async () => {
    const held = holdOver({
      remove: () => Promise.reject(new Error("the door ledger could not be written")),
    });
    expect(await held.removal()).toEqual([
      `its removal threw before it could say whether ${BRANCH} is gone: the door ledger could not be written`,
    ]);
  });
});
