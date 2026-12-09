/**
 * The `witness` verbs' store-independent edge: manifest binding, the usage refusals that end BEFORE any store, home,
 * token or Slack read, the exit-code mapping, and the list rows. Every case that reads or writes the witness journal
 * goes through the store, so it is proven against a throwaway database in the subprocess lane, and the journal's own
 * orchestration is proven over the in-memory ledger in `unit/live/witness/journalStore.test.ts`.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { runWitnessDispatch, witnessDispatchCommand } from "../../../../../cli/commands/witness/dispatch.js";
import { runWitnessHelp, witnessHelpCommand, witnessHelpExitCode } from "../../../../../cli/commands/witness/help.js";
import {
  runWitnessList,
  threadStandDownListRow,
  witnessListCommand,
  witnessListRow,
} from "../../../../../cli/commands/witness/list.js";
import { runWitnessResume, witnessResumeCommand } from "../../../../../cli/commands/witness/resume.js";
import { runWitnessSettle, witnessSettleCommand } from "../../../../../cli/commands/witness/settle.js";
import {
  runWitnessStandDown,
  witnessStandDownCommand,
  witnessStandDownExitCode,
} from "../../../../../cli/commands/witness/standDown.js";
import { EXIT_DEFERRED, EXIT_ERROR, EXIT_EXPECTED_EMPTY, EXIT_USAGE } from "../../../../../cli/exitCodes.js";
import { WitnessHelpErrors } from "../../../../../live/witness/helpErrors.js";
import { foldWitnessJournal } from "../../../../../live/witness/journal.js";
import { WitnessStandDownErrors } from "../../../../../live/witness/standDownErrors.js";
import { type WitnessDispatchedEvent, type WitnessKey, witnessIdOf } from "../../../../../live/witness/types.js";

const KEY: WitnessKey = { channel: "C0SYN000000001", messageTs: "1789000000.000200", threadTs: "1789000000.000100" };
const WITNESS_ID = witnessIdOf({ key: KEY });
const KEY_FLAGS = ["--channel", KEY.channel, "--thread-ts", KEY.threadTs, "--message-ts", KEY.messageTs];

const homes: string[] = [];

afterEach(() => {
  for (const dir of homes.splice(0)) {
    rmSync(dir, { force: true, recursive: true });
  }
});

/** A fresh, empty state home this file removes afterwards. */
function freshHome(): string {
  const home = mkdtempSync(join(tmpdir(), "sw-witness-verbs-"));
  homes.push(home);
  return home;
}

/** The full argv a verb's runner receives. */
function argvOf({ verb, rest }: { verb: string; rest: readonly string[] }): readonly string[] {
  return ["node", "slopweaver", "witness", verb, ...rest];
}

/** A `dispatched` row as `dispatchWitness` writes it, for a worker this file never boots. */
function dispatchedRow(): WitnessDispatchedEvent {
  return {
    ...KEY,
    host: "claude-code",
    kind: "dispatched",
    model: "sonnet",
    schemaVersion: 1,
    surfaceId: "surface-id-1",
    surfaceRef: "surface:1",
    text: "the deploy finished cleanly",
    tsIso: "2026-10-05T01:00:00.000Z",
    witnessId: WITNESS_ID,
    workspaceId: "workspace-id-1",
    workspaceRef: "workspace:1",
  };
}

describe("the witness verbs", () => {
  it("binds each manifest export to its runner", () => {
    expect(witnessDispatchCommand).toBe(runWitnessDispatch);
    expect(witnessHelpCommand).toBe(runWitnessHelp);
    expect(witnessListCommand).toBe(runWitnessList);
    expect(witnessResumeCommand).toBe(runWitnessResume);
    expect(witnessSettleCommand).toBe(runWitnessSettle);
    expect(witnessStandDownCommand).toBe(runWitnessStandDown);
  });

  it("refuses a stand-down with no why as a usage error before any home, token or Slack read", async () => {
    const argv = argvOf({ rest: [...KEY_FLAGS, "--home", freshHome()], verb: "stand-down" });

    expect(await runWitnessStandDown(argv)).toBe(EXIT_USAGE);
  });

  it.each([
    [WitnessStandDownErrors.locked({ reason: "held" }), EXIT_DEFERRED],
    [WitnessStandDownErrors.whyBlank(), EXIT_USAGE],
    [WitnessStandDownErrors.reactionFailed({ emoji: "zipper_mouth_face", why: "invalid_name" }), EXIT_ERROR],
    [WitnessStandDownErrors.alreadySettled({ outcome: "posted", witnessId: WITNESS_ID }), EXIT_EXPECTED_EMPTY],
    [WitnessStandDownErrors.alreadyDispatched({ witnessId: WITNESS_ID }), EXIT_EXPECTED_EMPTY],
  ] as const)("exits stand-down's %s.code as %i", (error, code) => {
    expect(witnessStandDownExitCode({ error })).toBe(code);
  });

  it("exits THREAD_STOOD_DOWN as a legitimate policy no", () => {
    expect(
      witnessHelpExitCode({
        error: WitnessHelpErrors.threadStoodDown({ key: KEY, stoodDownAt: `message ${KEY.messageTs}` }),
      }),
    ).toBe(EXIT_EXPECTED_EMPTY);
  });

  it("refuses a help with no author as a usage error before any home, token or Slack read", async () => {
    const argv = argvOf({ rest: [...KEY_FLAGS, "--text", "anything?", "--home", freshHome()], verb: "help" });

    expect(await runWitnessHelp(argv)).toBe(EXIT_USAGE);
  });

  it.each([
    [WitnessHelpErrors.locked({ reason: "held" }), EXIT_DEFERRED],
    [WitnessHelpErrors.state({ why: "malformed" }), EXIT_ERROR],
    [WitnessHelpErrors.captureDropped({ witnessId: WITNESS_ID }), EXIT_ERROR],
    [WitnessHelpErrors.notOwnThread({ key: KEY }), EXIT_EXPECTED_EMPTY],
    [WitnessHelpErrors.budgetSpent({ cap: 2, day: "2026-10-05", key: KEY }), EXIT_EXPECTED_EMPTY],
    [WitnessHelpErrors.highStakesRefused({ lines: ["undefended"] }), EXIT_EXPECTED_EMPTY],
  ] as const)("exits %s.code as %i", (error, code) => {
    expect(witnessHelpExitCode({ error })).toBe(code);
  });

  it("refuses a settle with no outcome as a usage error", async () => {
    expect(await runWitnessSettle(argvOf({ rest: [...KEY_FLAGS, "--home", freshHome()], verb: "settle" }))).toBe(
      EXIT_USAGE,
    );
  });

  it("refuses a dispatch with no model pin as a usage error", async () => {
    const rest = [...KEY_FLAGS, "--text", "fixed", "--home", freshHome()];
    expect(await runWitnessDispatch(argvOf({ rest, verb: "dispatch" }))).toBe(EXIT_USAGE);
  });

  it("refuses an unknown list flag as a usage error", async () => {
    expect(await runWitnessList(argvOf({ rest: ["--home", freshHome(), "--bogus"], verb: "list" }))).toBe(EXIT_USAGE);
  });

  it("prints a live row with its state, coordinates, instant and workspace", () => {
    const record = foldWitnessJournal({ events: [dispatchedRow()] }).get(WITNESS_ID)!;
    expect(witnessListRow({ record })).toBe(
      `${WITNESS_ID}  live              C0SYN000000001/1789000000.000200  2026-10-05T01:00:00.000Z  workspace:1`,
    );
  });

  it("renders a whole-thread stand-down on its thread, with its why", () => {
    const row = {
      channel: KEY.channel,
      kind: "thread-stood-down",
      schemaVersion: 1,
      standDownId: "t-0123456789abcdef",
      threadTs: KEY.threadTs,
      tsIso: "2026-10-05T01:00:00.000Z",
      why: "owner: stop",
    } as const;

    expect(threadStandDownListRow({ row })).toBe(
      "t-0123456789abcdef  thread-stood-down C0SYN000000001/1789000000.000100  2026-10-05T01:00:00.000Z  owner: stop",
    );
  });
});
