/**
 * `turn brief`'s `--mode`/`--host` pair, resolved before anything is read: a typo is refused naming the value, and
 * an explicit `--host` never consults the session environment. Pure — every case passes `--host`, so detection
 * never runs.
 */
import { describe, expect, it } from "vitest";

import { executionContextFromFlags } from "../../../../../cli/commands/turn/briefFlags.js";
import { TURN_BRIEF_USAGE } from "../../../../../cli/commands/turn/core.js";

describe("executionContextFromFlags", () => {
  it("defaults the mode to single-turn and takes the host the caller named", () => {
    expect(executionContextFromFlags({ values: { host: "codex" } })).toStrictEqual({
      host: "codex",
      mode: "single-turn",
    });
  });

  it("accepts continuous-drain as typed", () => {
    expect(executionContextFromFlags({ values: { host: "claude-code", mode: "continuous-drain" } })).toStrictEqual({
      host: "claude-code",
      mode: "continuous-drain",
    });
  });

  it("refuses an unknown mode naming the value, with the usage beneath it", () => {
    expect(executionContextFromFlags({ values: { host: "codex", mode: "continous-drain" } })).toStrictEqual({
      error: `--mode must be \`continuous-drain\` or \`single-turn\`, but got \`continous-drain\`\n${TURN_BRIEF_USAGE}`,
    });
  });

  it("refuses an unknown host naming the value", () => {
    expect(executionContextFromFlags({ values: { host: "vim" } })).toStrictEqual({
      error: "--host must be `claude-code` or `codex`, but got `vim`",
    });
  });
});
