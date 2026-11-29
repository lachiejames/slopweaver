import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  endCallLease,
  type LiveCallLeaseSeams,
  removeCallLease,
  settleLiveCallLease,
  writeCallLease,
  writeLiveCallLease,
} from "../../lib/callLeaseFile";

const dirs: string[] = [];

afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh hold directory. */
function holdDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "slopweaver-call-lease-"));
  dirs.push(dir);
  return dir;
}

describe("writeCallLease", () => {
  it("replaces a lease with its whole new contents and leaves only the final file", async () => {
    const dir = holdDir();
    await writeCallLease({ dir, lease: { callId: "c1", untilMs: 1 } });
    await writeCallLease({ dir, lease: { callId: "c1", untilMs: 2 } });
    expect(JSON.parse(readFileSync(join(dir, "calls", "c1.json"), "utf8"))).toEqual({ callId: "c1", untilMs: 2 });
    expect(readdirSync(join(dir, "calls"))).toEqual(["c1.json"]);
  });

  it("lets concurrent beats for one call all land, each staged under its own name", async () => {
    const dir = holdDir();
    await Promise.all(
      Array.from({ length: 40 }, (_, beat) => writeCallLease({ dir, lease: { callId: "c1", untilMs: beat } })),
    );
    expect(JSON.parse(readFileSync(join(dir, "calls", "c1.json"), "utf8"))).toMatchObject({ callId: "c1" });
    expect(readdirSync(join(dir, "calls"))).toEqual(["c1.json"]);
  });

  it("removes its staged file when the rename fails, and leaves the target as it was", async () => {
    const dir = holdDir();
    const occupied = join(dir, "calls", "c1.json");
    mkdirSync(occupied, { recursive: true });
    writeFileSync(join(occupied, "keep"), "x");
    await expect(writeCallLease({ dir, lease: { callId: "c1", untilMs: 1 } })).rejects.toThrow();
    expect(readdirSync(join(dir, "calls"))).toEqual(["c1.json"]);
    expect(readdirSync(occupied)).toEqual(["keep"]);
  });

  it("clears a hang-up marker under the same id, since a mint starts the call's life", async () => {
    const dir = holdDir();
    await endCallLease({ callId: "c1", dir });
    await writeCallLease({ dir, lease: { callId: "c1", untilMs: 7 } });
    expect(readdirSync(join(dir, "calls"))).toEqual(["c1.json"]);
    expect(JSON.parse(readFileSync(join(dir, "calls", "c1.json"), "utf8"))).toEqual({ callId: "c1", untilMs: 7 });
  });
});

describe("removeCallLease", () => {
  it("removes the lease and leaves no hang-up marker, for a mint that never opened", async () => {
    const dir = holdDir();
    await writeCallLease({ dir, lease: { callId: "c1", untilMs: 1 } });
    await removeCallLease({ callId: "c1", dir });
    expect(readdirSync(join(dir, "calls"))).toEqual([]);
  });
});

/**
 * Plain seams over a scripted sequence of marker reads, recording every effect in the order it ran.
 *
 * @param endedReads what each successive `ended()` answers
 * @param writeFails whether the lease write rejects
 * @returns the seams, and the log of what they did
 */
function scripted({ endedReads, writeFails = false }: { endedReads: readonly boolean[]; writeFails?: boolean }): {
  seams: LiveCallLeaseSeams;
  log: string[];
} {
  const log: string[] = [];
  const reads = [...endedReads];
  return {
    log,
    seams: {
      ended: async () => {
        const answer = reads.shift()!;
        log.push(`ended:${String(answer)}`);
        return answer;
      },
      removeLease: async () => {
        log.push("remove");
      },
      writeLease: async () => {
        log.push("write");
        if (writeFails) {
          throw new Error("disk full");
        }
      },
    },
  };
}

describe("settleLiveCallLease", () => {
  it("writes nothing for a call already hung up", async () => {
    const { seams, log } = scripted({ endedReads: [true] });
    expect(await settleLiveCallLease({ seams })).toBe("ended");
    expect(log).toEqual(["ended:true"]);
  });

  it("writes the lease and keeps it while the call is live", async () => {
    const { seams, log } = scripted({ endedReads: [false, false] });
    expect(await settleLiveCallLease({ seams })).toBe("written");
    expect(log).toEqual(["ended:false", "write", "ended:false"]);
  });

  it("takes its own lease back down when the hang-up landed while it was writing", async () => {
    const { seams, log } = scripted({ endedReads: [false, true] });
    expect(await settleLiveCallLease({ seams })).toBe("ended");
    expect(log).toEqual(["ended:false", "write", "ended:true", "remove"]);
  });

  it("lets a failed write throw rather than report the call ended", async () => {
    const { seams, log } = scripted({ endedReads: [false, false], writeFails: true });
    await expect(settleLiveCallLease({ seams })).rejects.toThrow("disk full");
    expect(log).toEqual(["ended:false", "write"]);
  });
});

describe("endCallLease and writeLiveCallLease", () => {
  it("leaves exactly the hang-up marker where the lease stood, naming the server that wrote it", async () => {
    const dir = holdDir();
    expect(await writeLiveCallLease({ dir, lease: { callId: "c1", untilMs: 1 } })).toBe("written");
    await endCallLease({ callId: "c1", dir });
    expect(readdirSync(join(dir, "calls"))).toEqual(["c1.ended"]);
    expect(readFileSync(join(dir, "calls", "c1.ended"), "utf8")).toBe(`${String(process.pid)}\n`);
  });

  it("writes no lease for a live beat that lands after the hang-up", async () => {
    const dir = holdDir();
    await writeLiveCallLease({ dir, lease: { callId: "c1", untilMs: 1 } });
    await endCallLease({ callId: "c1", dir });
    expect(await writeLiveCallLease({ dir, lease: { callId: "c1", untilMs: 2 } })).toBe("ended");
    expect(readdirSync(join(dir, "calls"))).toEqual(["c1.ended"]);
  });

  it("leaves no lease whichever of a racing live beat and hang-up finishes first", async () => {
    const dir = holdDir();
    await writeLiveCallLease({ dir, lease: { callId: "c1", untilMs: 1 } });
    await Promise.all([
      ...Array.from({ length: 20 }, (_, beat) => writeLiveCallLease({ dir, lease: { callId: "c1", untilMs: beat } })),
      endCallLease({ callId: "c1", dir }),
    ]);
    expect(readdirSync(join(dir, "calls"))).toEqual(["c1.ended"]);
  });

  it("ends one call without touching another call's lease", async () => {
    const dir = holdDir();
    await writeLiveCallLease({ dir, lease: { callId: "c1", untilMs: 1 } });
    await writeLiveCallLease({ dir, lease: { callId: "c2", untilMs: 2 } });
    await endCallLease({ callId: "c1", dir });
    expect(readdirSync(join(dir, "calls")).toSorted()).toEqual(["c1.ended", "c2.json"]);
  });
});
