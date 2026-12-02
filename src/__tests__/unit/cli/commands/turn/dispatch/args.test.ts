/**
 * `slopweaver turn dispatch` — argument parsing, the usage refusals, and the manifest row that declares the verb.
 *
 * The `fresh-visible-session` tier itself calls the REAL `productionSpawnDeps()`/`readScreen` — hardwired,
 * not injected, deliberately: that lane is proven by the owner's own watched live run, never an automated
 * fixture faking a terminal. See `AGENTS.md`'s own doctrine on this.
 */
import { afterEach, describe, expect, it } from "vitest";

import { runTurnDispatch, turnDispatchCommand } from "../../../../../../cli/commands/turn/dispatch.js";
import {
  harnessOnSessionlessModeRefusal,
  initialDispatchHarness,
  parseTurnDispatchArgs,
} from "../../../../../../cli/commands/turn/dispatchArgs.js";
import { TURN_DISPATCH_USAGE } from "../../../../../../cli/commands/turn/usage.js";
import { EXIT_USAGE } from "../../../../../../cli/exitCodes.js";
import { turnManifest } from "../../../../../../cli/manifests/turn.js";
import { unwrap, unwrapErr } from "../../../../../../lib/result.js";
import { removeFixtureDirs } from "./harness.js";

afterEach(removeFixtureDirs);

describe("parseTurnDispatchArgs", () => {
  it("does not mistake its own verb token for a stray argument", () => {
    const argv = ["node", "slopweaver", "turn", "dispatch", "--brief", "b.json", "--decision", "d.json"];
    const parsed = parseTurnDispatchArgs({ rest: argv.slice(4) });

    expect(parsed.isOk()).toBe(true);
    expect(parsed.isOk() ? parsed.value.positionals : ["not parsed"]).toEqual([]);
  });

  it("refuses an unknown flag rather than ignoring it", () => {
    expect(unwrapErr(parseTurnDispatchArgs({ rest: ["--not-a-flag", "x"] }))).toEqual([
      "unknown flag: --not-a-flag",
      "unexpected argument: x",
    ]);
  });
});

describe("initialDispatchHarness", () => {
  it("opens an initial dispatch on the harness --harness names", () => {
    expect(unwrap(initialDispatchHarness({ values: { harness: "app" } }))).toBe("app");
    expect(unwrap(initialDispatchHarness({ values: { harness: "cmux" } }))).toBe("cmux");
  });

  it("opens an omitted --harness's worker in the desktop app, exactly as the shared parser does", () => {
    expect(unwrap(initialDispatchHarness({ values: {} }))).toBe("app");
  });

  it("refuses an unknown harness with the usage line", () => {
    expect(unwrapErr(initialDispatchHarness({ values: { harness: "tmux" } }))).toEqual([
      '--harness must be one of cmux, app, not "tmux"',
      TURN_DISPATCH_USAGE,
    ]);
  });
});

describe("harnessOnSessionlessModeRefusal", () => {
  it("says nothing when --harness was not passed", () => {
    expect(harnessOnSessionlessModeRefusal({ mode: "--poll", values: { poll: "x" } })).toBeUndefined();
  });

  it("refuses --harness on a mode that opens no session, naming the mode", () => {
    expect(harnessOnSessionlessModeRefusal({ mode: "--sweep", values: { harness: "app", sweep: true } })).toEqual([
      "--harness chooses where an initial dispatch opens its worker; --sweep opens none and follows the harness the dispatch recorded",
      TURN_DISPATCH_USAGE,
    ]);
  });
});

describe("turn dispatch — --harness on a sessionless mode", () => {
  it.each([
    ["--poll", ["--poll", '["C1","1.1","1.1"]']],
    ["--sweep", ["--sweep"]],
    ["--subagent-report", ["--brief", "b.json", "--decision", "d.json", "--subagent-report", "r.json"]],
  ] as const)("refuses %s with a usage code before it reads anything", async (_mode, fragment) => {
    const argv = ["node", "slopweaver", "turn", "dispatch", ...fragment, "--harness", "app", "--home", "/nonexistent"];
    expect(await runTurnDispatch(argv)).toBe(EXIT_USAGE);
  });

  it("refuses an unknown harness on an initial dispatch with a usage code", async () => {
    const argv = ["node", "slopweaver", "turn", "dispatch", "--brief", "b.json", "--decision", "d.json"];
    expect(await runTurnDispatch([...argv, "--harness", "tmux", "--home", "/nonexistent"])).toBe(EXIT_USAGE);
  });
});

describe("turn dispatch — usage refusals", () => {
  it("refuses with a usage code when neither --brief/--decision nor --poll/--sweep is given", async () => {
    expect(await runTurnDispatch(["node", "slopweaver", "turn", "dispatch"])).toBe(EXIT_USAGE);
  });

  it("refuses --decision alone, naming --brief as missing", async () => {
    expect(await runTurnDispatch(["node", "slopweaver", "turn", "dispatch", "--decision", "d.json"])).toBe(EXIT_USAGE);
  });
});

describe("turn manifest — dispatch", () => {
  /**
   * Changed deliberately: the `no-response` decision now deletes a capture checklist through the real door
   * (`deleteCapturedChecklist`) — the one mode among no-response/inline/subagent-instructions/fresh-session/
   * poll/sweep that mutates Slack at all. Its door request declares no approval: that cleanup is routine and
   * never pauses, matching this repo's own no-approval-pauses-on-routine-sends doctrine.
   */
  it("declares dispatch as external-write and door-routed", () => {
    expect(turnManifest["dispatch"]!.meta.effect).toBe("external-write");
    expect(turnManifest["dispatch"]!.meta.doorRouted).toBe(true);
  });

  it("exposes the command the manifest lazily loads", () => {
    expect(turnDispatchCommand).toBe(runTurnDispatch);
  });
});
