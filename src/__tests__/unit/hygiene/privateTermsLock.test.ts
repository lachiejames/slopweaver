/**
 * The private-terms lock over a throwaway directory: taken with an owner token, refused while a live pid holds it,
 * a dead holder's lock cleared under a clearing marker named for its bytes, a live lock taken while a stale one was
 * being judged left in place, every marker state (live, dead, empty, swapped, vanished, malformed) judged, and
 * release never removing a lock another process holds.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { releasePrivateTermsLock, takePrivateTermsLock } from "../../../hygiene/privateTermsLock.js";
import { sha256Hex } from "../../../lib/hash.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { force: true, recursive: true });
  }
});

function lockPathIn(): string {
  const directory = mkdtempSync(join(tmpdir(), "private-terms-lock-"));
  directories.push(directory);
  return join(directory, "private-terms.tsv.lock");
}

/** What the directory holding the lock contains, sorted. */
function siblings({ path }: { path: string }): string[] {
  return readdirSync(join(path, "..")).toSorted();
}

/** The clearing marker a clear of these dead bytes takes, derived here rather than through the module: the FULL
 * digest, all 64 hex characters. */
function markerFor({ path, judged }: { path: string; judged: string }): string {
  return `${path}.clearing-${sha256Hex({ bytes: judged })}`;
}

/** Seat a marker owned by one token, as a clear that is running (or crashed) leaves it. */
function seatMarker({ marker, token, body }: { marker: string; token: string; body: string }): void {
  mkdirSync(marker);
  writeFileSync(join(marker, token), body);
}

const DEAD = "4242 0123456789ab\n";

describe("takePrivateTermsLock", () => {
  it("writes this process's pid and a token, and release removes exactly that lock", () => {
    const path = lockPathIn();
    const lock = unwrap(takePrivateTermsLock({ path, pidAlive: () => false }));
    expect(readFileSync(path, "utf8")).toBe(lock.token);
    expect(lock.token.startsWith(`${String(process.pid)} `)).toBe(true);
    // Staged then linked into place: the staged copy is gone once the lock is held.
    expect(siblings({ path })).toStrictEqual(["private-terms.tsv.lock"]);
    releasePrivateTermsLock({ lock });
    expect(existsSync(path)).toBe(false);
  });

  it("refuses while a live pid holds it, leaving that lock in place and nothing staged", () => {
    const path = lockPathIn();
    writeFileSync(path, "4242\n");
    const refusal = unwrapErr(takePrivateTermsLock({ path, pidAlive: () => true }));
    expect(refusal).toStrictEqual({ kind: "held", why: "pid 4242 holds it and is running" });
    expect(readFileSync(path, "utf8")).toBe("4242\n");
    expect(siblings({ path })).toStrictEqual(["private-terms.tsv.lock"]);
  });

  it("clears a dead holder's lock and takes it, leaving no marker or candidate behind", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    const lock = unwrap(takePrivateTermsLock({ path, pidAlive: () => false }));
    expect(readFileSync(path, "utf8")).toBe(lock.token);
    expect(siblings({ path })).toStrictEqual(["private-terms.tsv.lock"]);
    releasePrivateTermsLock({ lock });
    expect(siblings({ path })).toStrictEqual([]);
  });

  it("leaves the lock a second judge cleared and took while this one judged the same dead lock", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    let second: string | undefined;
    // The liveness check runs between reading the dead lock and clearing it: in that window another process clears
    // the same dead lock and takes its own, exactly the interleaving that once let both believe they held it.
    const secondJudgeFirst = ({ pid }: { pid: number }): boolean => {
      if (pid === process.pid) {
        return true;
      }
      second = unwrap(takePrivateTermsLock({ path, pidAlive: () => false })).token;
      return false;
    };
    const refusal = unwrapErr(takePrivateTermsLock({ path, pidAlive: secondJudgeFirst }));
    expect(refusal).toStrictEqual({ kind: "held", why: `pid ${String(process.pid)} holds it and is running` });
    expect(readFileSync(path, "utf8")).toBe(second);
    expect(siblings({ path })).toStrictEqual(["private-terms.tsv.lock"]);
  });

  it("leaves a third take that landed after the judged holder released, never removing it", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    const theirs = "5151 fedcba987654\n";
    const releaseThenThirdTake = ({ pid }: { pid: number }): boolean => {
      if (pid === 5151) {
        return true;
      }
      rmSync(path);
      writeFileSync(path, theirs);
      return false;
    };
    const refusal = unwrapErr(takePrivateTermsLock({ path, pidAlive: releaseThenThirdTake }));
    expect(refusal).toStrictEqual({ kind: "held", why: "pid 5151 holds it and is running" });
    expect(readFileSync(path, "utf8")).toBe(theirs);
    expect(siblings({ path })).toStrictEqual(["private-terms.tsv.lock"]);
  });
});

describe("the clearing marker", () => {
  it("leaves the judged bytes in place when their pid runs again by the time the marker is held", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    let asked = 0;
    // Judged dead, then the same bytes are a live holder under a reused pid before the clear re-reads them.
    const reusedPid = (): boolean => {
      asked += 1;
      return asked > 1;
    };
    const refusal = unwrapErr(takePrivateTermsLock({ path, pidAlive: reusedPid }));
    expect(refusal).toStrictEqual({ kind: "held", why: "pid 4242 holds it and is running" });
    expect(readFileSync(path, "utf8")).toBe(DEAD);
    expect(siblings({ path })).toStrictEqual(["private-terms.tsv.lock"]);
  });

  it("re-reads the lock after its last liveness question, never removing one that landed during it", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    const theirs = "5151 fedcba987654\n";
    let asked = 0;
    // The second question about 4242 is the one the clear asks under its marker: a live lock replaces the dead one
    // while it is being answered, and only a re-read after it can see that.
    const replaceDuringRecheck = ({ pid }: { pid: number }): boolean => {
      if (pid === 5151) {
        return true;
      }
      asked += 1;
      if (asked === 2) {
        rmSync(path);
        writeFileSync(path, theirs);
      }
      return false;
    };
    const refusal = unwrapErr(takePrivateTermsLock({ path, pidAlive: replaceDuringRecheck }));
    expect(refusal).toStrictEqual({ kind: "held", why: "pid 5151 holds it and is running" });
    expect(readFileSync(path, "utf8")).toBe(theirs);
  });

  it("writes a 128-bit token, so a reused pid never mints a dead holder's bytes", () => {
    const lock = unwrap(takePrivateTermsLock({ path: lockPathIn(), pidAlive: () => false }));
    expect(lock.token).toMatch(new RegExp(`^${String(process.pid)} [0-9a-f]{32}\\n$`));
  });

  it("refuses while a live clear owns the marker, leaving the dead lock and that marker untouched", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    const marker = markerFor({ judged: DEAD, path });
    seatMarker({ body: "7777\n", marker, token: "7777-1.abc" });
    const refusal = unwrapErr(takePrivateTermsLock({ path, pidAlive: ({ pid }) => pid === 7777 }));
    expect(refusal).toStrictEqual({ kind: "held", why: "another edit is clearing a stale lock: pid 7777 is running" });
    expect(readFileSync(path, "utf8")).toBe(DEAD);
    expect(readdirSync(marker)).toStrictEqual(["7777-1.abc"]);
    expect(siblings({ path })).toStrictEqual([basename(path), basename(marker)].toSorted());
  });

  it("reclaims a dead clear's marker, clears the dead lock and takes it", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    seatMarker({ body: "7777\n", marker: markerFor({ judged: DEAD, path }), token: "7777-1.abc" });
    const lock = unwrap(takePrivateTermsLock({ path, pidAlive: () => false }));
    expect(readFileSync(path, "utf8")).toBe(lock.token);
    releasePrivateTermsLock({ lock });
    expect(siblings({ path })).toStrictEqual([]);
  });

  it("takes over an empty marker a crash left behind, so the lock is never wedged", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    mkdirSync(markerFor({ judged: DEAD, path }));
    const lock = unwrap(takePrivateTermsLock({ path, pidAlive: () => false }));
    releasePrivateTermsLock({ lock });
    expect(siblings({ path })).toStrictEqual([]);
  });

  it("never removes a live clear that replaced the dead one's marker while it was being judged", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    const marker = markerFor({ judged: DEAD, path });
    seatMarker({ body: "7777\n", marker, token: "7777-1.abc" });
    const swapMarker = ({ pid }: { pid: number }): boolean => {
      if (pid === 7777) {
        rmSync(marker, { recursive: true });
        seatMarker({ body: "8888\n", marker, token: "8888-1.def" });
      }
      return pid === 8888;
    };
    const refusal = unwrapErr(takePrivateTermsLock({ path, pidAlive: swapMarker }));
    expect(refusal).toStrictEqual({ kind: "held", why: "another edit is clearing a stale lock: pid 8888 is running" });
    expect(readdirSync(marker)).toStrictEqual(["8888-1.def"]);
    expect(readFileSync(path, "utf8")).toBe(DEAD);
  });

  it("goes round when the dead clear's marker vanishes while it is being judged, then takes the lock", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    const marker = markerFor({ judged: DEAD, path });
    seatMarker({ body: "7777\n", marker, token: "7777-1.abc" });
    const vanish = ({ pid }: { pid: number }): boolean => {
      if (pid === 7777) {
        rmSync(marker, { recursive: true });
      }
      return false;
    };
    const lock = unwrap(takePrivateTermsLock({ path, pidAlive: vanish }));
    releasePrivateTermsLock({ lock });
    expect(siblings({ path })).toStrictEqual([]);
  });

  it("refuses a marker holding two entries as a fault, touching nothing", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    const marker = markerFor({ judged: DEAD, path });
    seatMarker({ body: "7777\n", marker, token: "7777-1.abc" });
    writeFileSync(join(marker, "8888-1.def"), "8888\n");
    const refusal = unwrapErr(takePrivateTermsLock({ path, pidAlive: () => false }));
    expect(refusal).toStrictEqual({
      cause: new Error(`2 entries in ${marker}, where an owner writes one`),
      kind: "io",
    });
    expect(readdirSync(marker).toSorted()).toStrictEqual(["7777-1.abc", "8888-1.def"]);
    expect(readFileSync(path, "utf8")).toBe(DEAD);
    expect(siblings({ path })).toStrictEqual([basename(path), basename(marker)].toSorted());
  });

  it("refuses a marker entry whose body names another pid as a fault, touching nothing", () => {
    const path = lockPathIn();
    writeFileSync(path, DEAD);
    const marker = markerFor({ judged: DEAD, path });
    seatMarker({ body: "8888\n", marker, token: "7777-1.abc" });
    const refusal = unwrapErr(takePrivateTermsLock({ path, pidAlive: () => false }));
    expect(refusal).toStrictEqual({
      cause: new Error(`${join(marker, "7777-1.abc")} is not a clearing owner's token`),
      kind: "io",
    });
    expect(readdirSync(marker)).toStrictEqual(["7777-1.abc"]);
    expect(readFileSync(path, "utf8")).toBe(DEAD);
  });
});

describe("releasePrivateTermsLock", () => {
  it("never removes a lock whose bytes are not this holder's token", () => {
    const path = lockPathIn();
    const lock = unwrap(takePrivateTermsLock({ path, pidAlive: () => false }));
    writeFileSync(path, "5151 fedcba987654\n");
    releasePrivateTermsLock({ lock });
    expect(readFileSync(path, "utf8")).toBe("5151 fedcba987654\n");
  });

  it("does nothing when the lock is already gone", () => {
    const path = lockPathIn();
    const lock = unwrap(takePrivateTermsLock({ path, pidAlive: () => false }));
    rmSync(path);
    releasePrivateTermsLock({ lock });
    expect(existsSync(path)).toBe(false);
  });
});
