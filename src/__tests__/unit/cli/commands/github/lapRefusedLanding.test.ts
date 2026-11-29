import { describe, expect, it } from "vitest";

import { refusedLandingLine } from "../../../../../cli/commands/github/lapRefusedLanding.js";

const ARGS = { number: 12, owner: "acme", repo: "widgets" };
const BASE = "0123456789abcdef0123456789abcdef01234567";
const HEAD = "fedcba9876543210fedcba9876543210fedcba98";
const STANDS =
  "github lap: not landed — every lane is green and posted on acme/widgets#12 at head fedcba9876 over base " +
  "0123456789, so the lap stands";
const IN_STACK = `${STANDS}. This pull request is in a native stack, possibly one opened during the lap`;
const LAND_ONLY =
  "then run the same command with --land-only in place of --land, which re-tries the landing and runs no lane";

describe("refusedLandingLine", () => {
  it("names stack remove, then --land-only, for a member whose landing branch has no queue", () => {
    const line = refusedLandingLine({
      args: ARGS,
      baseTip: BASE,
      headSha: HEAD,
      membership: { kind: "member", queued: false },
    });
    expect(line).toBe(
      `${IN_STACK}, and \`github merge --admin\` lands no stack member: take it out with ` +
        "`slopweaver github stack remove`, clear anything else the merge refused above without moving the head or " +
        `the base, ${LAND_ONLY}`,
    );
  });

  it("names enqueue and neither stack remove nor --land-only for a member whose landing branch is queued", () => {
    const line = refusedLandingLine({
      args: ARGS,
      baseTip: BASE,
      headSha: HEAD,
      membership: { kind: "member", queued: true },
    });
    expect(line).toBe(
      `${IN_STACK}, whose landing branch has a merge queue, so neither \`github merge --admin\` nor --land-only ` +
        "lands it: land it with `slopweaver github enqueue`",
    );
  });

  it("names no stack verb when the fresh read found no stack", () => {
    const line = refusedLandingLine({
      args: ARGS,
      baseTip: BASE,
      headSha: HEAD,
      membership: { kind: "not-member" },
    });
    expect(line).toBe(
      `${STANDS}. Clear what the merge refused above without moving the head or the base, ${LAND_ONLY}`,
    );
  });

  it("says membership could not be read, and names no stack verb, when the fresh read failed", () => {
    const line = refusedLandingLine({
      args: ARGS,
      baseTip: BASE,
      headSha: HEAD,
      membership: { kind: "unreadable" },
    });
    expect(line).toBe(
      `${STANDS}. Whether it is in a native stack could not be read after the refusal. Clear what the merge ` +
        `refused above without moving the head or the base, ${LAND_ONLY}`,
    );
  });
});
