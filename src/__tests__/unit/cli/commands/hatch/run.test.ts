import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hatchOpenConfirmationLines, runHatch } from "../../../../../cli/commands/hatch/run.js";
import { EXIT_ERROR, EXIT_OK, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { buildHatchGrant } from "../../../../../hatch/grant.js";
import { readHatchGrants } from "../../../../../hatch/grantStore.js";
import { SLACK_POST_HATCHES } from "../../../../../hatch/slackPostHatches.js";

const homes: string[] = [];

/** A throwaway state home, removed after the test that minted it. */
function newHome(): string {
  const home = mkdtempSync(join(tmpdir(), "slopweaver-hatch-"));
  homes.push(home);
  return home;
}

/** The argv shape the runtime hands a verb: `[node, bin, <noun>, <verb>, …]`. */
function argv({ tail }: { tail: readonly string[] }): readonly string[] {
  return ["node", "bin/slopweaver", "hatch", ...tail];
}

afterEach(() => {
  process.env["CLAUDE_CODE_SESSION_ID"] = undefined;
  for (const home of homes.splice(0)) {
    rmSync(home, { force: true, recursive: true });
  }
});

describe("slopweaver hatch", () => {
  it("records a grant for a journalled row, naming the session and the reason", () => {
    const home = newHome();
    process.env["CLAUDE_CODE_SESSION_ID"] = "session-under-test";
    const code = runHatch(argv({ tail: ["open", "wall", "--reason", "they asked for this sequence", "--home", home] }));
    expect(code).toBe(EXIT_OK);
    const grants = readHatchGrants({ home });
    expect(grants.length).toBe(1);
    expect(grants[0]!.hatchId).toBe("wall");
    expect(grants[0]!.claudeSessionId).toBe("session-under-test");
    expect(grants[0]!.reason).toBe("they asked for this sequence");
  });

  it("echoes the row's near-misses under the reason it recorded, and journals only the reason", () => {
    const hatch = SLACK_POST_HATCHES[0];
    const grant = buildHatchGrant({
      claudeSessionId: "session-under-test",
      hatchId: hatch.id,
      issuedAtIso: "2026-12-08T00:00:00.000Z",
      reason: "they asked for this sequence",
    });
    expect(hatchOpenConfirmationLines({ grant, hatch })).toEqual([
      'opened "wall" for this session until 2026-12-08T00:30:00.000Z (30 minutes). Re-run what was refused.',
      "recorded: they asked for this sequence",
      "Not an exception — this is what the owner does not want: each message is short or a separate point, but they are still the sixth in a row from this identity in one place.",
    ]);
    expect(Object.keys(grant)).not.toContain("notExceptions");
  });

  it("refuses an ambient row, and names how to open that one instead", () => {
    const home = newHome();
    process.env["CLAUDE_CODE_SESSION_ID"] = "session-under-test";
    expect(runHatch(argv({ tail: ["open", "dirty-tree", "--reason", "why", "--home", home] }))).toBe(EXIT_ERROR);
    expect(readHatchGrants({ home })).toEqual([]);
  });

  it("refuses a grant with no reason, because the reason is what the lane buys", () => {
    const home = newHome();
    process.env["CLAUDE_CODE_SESSION_ID"] = "session-under-test";
    expect(runHatch(argv({ tail: ["open", "wall", "--home", home] }))).toBe(EXIT_USAGE);
    expect(readHatchGrants({ home })).toEqual([]);
  });

  it("refuses an id the register does not carry", () => {
    const home = newHome();
    process.env["CLAUDE_CODE_SESSION_ID"] = "session-under-test";
    expect(runHatch(argv({ tail: ["open", "not-a-hatch", "--reason", "why", "--home", home] }))).toBe(EXIT_ERROR);
  });

  it("refuses to issue a grant no session can hold", () => {
    const home = newHome();
    delete process.env["CLAUDE_CODE_SESSION_ID"];
    expect(runHatch(argv({ tail: ["open", "wall", "--reason", "why", "--home", home] }))).toBe(EXIT_ERROR);
    expect(readHatchGrants({ home })).toEqual([]);
  });

  it("lists the journalled rows without writing anything", () => {
    const home = newHome();
    process.env["CLAUDE_CODE_SESSION_ID"] = "session-under-test";
    expect(runHatch(argv({ tail: ["list", "--home", home] }))).toBe(EXIT_OK);
    expect(readHatchGrants({ home })).toEqual([]);
  });

  it("answers --help without touching the journal", () => {
    expect(runHatch(argv({ tail: ["open", "--help"] }))).toBe(EXIT_OK);
  });
});
