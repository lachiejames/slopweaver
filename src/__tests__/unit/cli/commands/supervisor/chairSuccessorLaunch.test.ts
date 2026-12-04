/**
 * Seating a supervisor successor from a written doc: the spawn's arguments spell the driver, model and plan
 * explicitly, and the chair it opened is read back from the session ledger in a throwaway home — the spawn itself a
 * plain fake that counts its calls and writes the ledger row a real one would.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runCmuxSpawn } from "../../../../../cli/commands/cmux/run.js";
import {
  chairSuccessorSpawnArgv,
  launchChairSuccessor,
  realSuccessorSpawn,
  type SuccessorSpawn,
  spawnedSessionId,
  successorModelOf,
} from "../../../../../cli/commands/supervisor/chairSuccessorLaunch.js";
import { EXIT_ERROR, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { CHAIR_SUCCESSOR_LAUNCHER } from "../../../../../cmux/chairSuccessorLauncher.js";
import { CODEX_MODEL } from "../../../../../codex/profiles.js";
import { collectOutput } from "../../../../../lib/outputCollect.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";
import { appendSessionEvent } from "../../../../../sessions/sessionStore.js";

const SLUG = "acme-chair-successor";
const dirs: string[] = [];

/** A throwaway state home this file removes after every test. */
function home(): string {
  const dir = mkdtempSync(join(tmpdir(), "successor-launch-"));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  dirs.splice(0).forEach((dir) => {
    rmSync(dir, { force: true, recursive: true });
  });
});

/** Write the open app row a spawn records for a slug. */
function recordOpened({ at, sessionId }: { at: string; sessionId: string }): void {
  appendSessionEvent({
    event: {
      branch: SLUG,
      cwd: at,
      harness: "app",
      kind: "spawned",
      sessionId,
      sessionKey: SLUG,
      slug: SLUG,
      surfaceRef: `app:${sessionId}`,
      tsIso: "2026-11-27T00:00:00.000Z",
      workspaceRef: `app:${sessionId}`,
    },
    home: at,
  });
}

describe("successorModelOf and chairSuccessorSpawnArgv", () => {
  it("boots Fable on a Claude plan and the fleet's Codex pin on a Codex one", () => {
    expect([successorModelOf({ vendor: "claude" }), successorModelOf({ vendor: "codex" })]).toEqual([
      "fable",
      CODEX_MODEL,
    ]);
  });

  it("spells the harness, driver, model, plan and home after the slug", () => {
    expect(chairSuccessorSpawnArgv({ alias: "plan-two", home: "/h", slug: SLUG, vendor: "claude" })).toEqual([
      SLUG,
      "--harness",
      "app",
      "--driver",
      "claude",
      "--model",
      "fable",
      "--plan",
      "plan-two",
      "--home",
      "/h",
    ]);
  });
});

describe("spawnedSessionId", () => {
  it("names nothing in an empty home, and the open app row for the slug once one is written", () => {
    const at = home();
    const before = spawnedSessionId({ home: at, slug: SLUG });
    recordOpened({ at, sessionId: "chair-1" });
    expect([before, spawnedSessionId({ home: at, slug: SLUG }), spawnedSessionId({ home: at, slug: "other" })]).toEqual(
      [undefined, "chair-1", undefined],
    );
  });
});

describe("launchChairSuccessor", () => {
  it("runs the spawn once with the successor's arguments and answers the chair the ledger recorded", async () => {
    const at = home();
    const calls: (readonly string[])[] = [];
    const runSpawn: SuccessorSpawn = async ({ argv }) => {
      calls.push(argv);
      recordOpened({ at, sessionId: "chair-new" });
      return 0;
    };
    const opened = await launchChairSuccessor({ alias: "codex-one", home: at, runSpawn, slug: SLUG, vendor: "codex" });
    expect(unwrap(opened)).toEqual({ sessionId: "chair-new", slug: SLUG });
    expect(calls).toEqual([chairSuccessorSpawnArgv({ alias: "codex-one", home: at, slug: SLUG, vendor: "codex" })]);
  });

  it("refuses with the exit's reason and the spawn's last stderr line when no chair opened", async () => {
    const at = home();
    const runSpawn: SuccessorSpawn = async () => {
      process.stderr.write("preflight\nno plan can take a seat\n");
      return 1;
    };
    const refused = unwrapErr(
      await launchChairSuccessor({ alias: "plan-two", home: at, runSpawn, slug: SLUG, vendor: "claude" }),
    );
    expect(refused).toEqual({
      code: "SPAWN_EXITED_NONZERO",
      exitCode: 1,
      message: "the successor did not boot cleanly (exit 1): no plan can take a seat",
      slug: SLUG,
    });
  });

  it("hands the spawn the launcher's marker, never a bare argv", async () => {
    const at = home();
    const handed: unknown[] = [];
    const runSpawn: SuccessorSpawn = async ({ launcher }) => {
      handed.push(launcher);
      return 1;
    };
    await launchChairSuccessor({ alias: "plan-two", home: at, runSpawn, slug: SLUG, vendor: "claude" });
    expect(handed).toEqual([CHAIR_SUCCESSOR_LAUNCHER]);
  });
});

/**
 * Write a doc on the board of a throwaway home. `status: done` stops the spawn in its preflight, after the argv's
 * Fable refusal and the launcher's role check and before any register, worktree or app effect.
 */
function writeDoc({ at, role }: { at: string; role: string | undefined }): void {
  mkdirSync(join(at, "handovers"), { recursive: true });
  const roleLine = role === undefined ? [] : [`role: ${role}`];
  const front = ["---", `slug: ${SLUG}`, "summary: an acme chair", "status: done", "repo: /tmp/nowhere", ...roleLine];
  writeFileSync(join(at, "handovers", `${SLUG}.md`), [...front, "---", "", "body"].join("\n"), "utf8");
}

// The REAL spawn, not a seam: launchChairSuccessor → realSuccessorSpawn → runChairSuccessorSpawn →
// resolveSpawnTarget → resolveSpawnArgv → refuseSpawnArgv. Before the launcher carried its marker, a Claude
// successor's `--model fable` stopped at refuseSpawnArgv, exit 2, and the seam-only tests above never saw it: every
// Recovery Claude chair closed unseated on exactly that line.
describe("launchChairSuccessor through the real cmux spawn", () => {
  it("passes a supervisor doc's --model fable with no ALLOW_FABLE_OVERRIDE, stopping only at the closed doc", async () => {
    expect(process.env["ALLOW_FABLE_OVERRIDE"]).toBeUndefined();
    const at = home();
    writeDoc({ at, role: "supervisor" });
    const refused = unwrapErr(
      await launchChairSuccessor({
        alias: "plan-two",
        home: at,
        runSpawn: realSuccessorSpawn,
        slug: SLUG,
        vendor: "claude",
      }),
    );
    expect(refused).toEqual({
      code: "SPAWN_EXITED_NONZERO",
      exitCode: EXIT_ERROR,
      message: `the successor did not boot cleanly (exit 1): cmux spawn: ${SLUG} is done — refusing to spawn a session on closed work`,
      slug: SLUG,
    });
  });

  it("refuses a doc that is not role: supervisor once it is read, whatever the model", async () => {
    const at = home();
    writeDoc({ at, role: "session" });
    const refused = unwrapErr(
      await launchChairSuccessor({
        alias: "codex-one",
        home: at,
        runSpawn: realSuccessorSpawn,
        slug: SLUG,
        vendor: "codex",
      }),
    );
    expect(refused.code).toBe("SPAWN_EXITED_NONZERO");
    // The reason is bounded, so its tail is cut; the refusal's own words sit inside the kept part.
    expect(refused.message).toContain(
      `the successor did not boot cleanly (exit 2): cmux spawn: refusing — the chair-successor launcher seats a ` +
        `supervisor and nothing else, and ${SLUG}'s doc is role: session.`,
    );
  });

  it("refuses a doc that names no role the same way", async () => {
    const at = home();
    writeDoc({ at, role: undefined });
    const refused = unwrapErr(
      await launchChairSuccessor({
        alias: "plan-two",
        home: at,
        runSpawn: realSuccessorSpawn,
        slug: SLUG,
        vendor: "claude",
      }),
    );
    expect(refused.message).toContain(`${SLUG}'s doc names no role`);
  });

  it("keeps the Fable refusal for the same supervisor doc typed as a cmux spawn, which names no launcher", async () => {
    const at = home();
    writeDoc({ at, role: "supervisor" });
    const argv = chairSuccessorSpawnArgv({ alias: "plan-two", home: at, slug: SLUG, vendor: "claude" });
    const ran = await collectOutput({
      keepErrChars: 2_000,
      run: async () => runCmuxSpawn(["node", "slopweaver", "cmux", "spawn", ...argv]),
    });
    expect(ran.value).toBe(EXIT_USAGE);
    expect(ran.err).toContain(
      `cmux spawn: use the right tool for the job, but if this is one of those few instances where fable is the ` +
        `right tool for the job, then re-run with \`ALLOW_FABLE_OVERRIDE=1 slopweaver cmux spawn ${SLUG} --model fable\``,
    );
  });
});
