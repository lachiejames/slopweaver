/**
 * `cmux takeover --to`'s entry: a value that names no app session is refused before anything is read. Every seam
 * here throws when reached, so a gate that ran first would fail the case rather than pass it silently.
 */
import { describe, expect, it } from "vitest";
import { resolvedHome } from "../../../../../cli/commands/cmux/takeoverOwnerTurns.js";
import { runDirectedTakeover } from "../../../../../cli/commands/cmux/takeoverToApp.js";
import { EXIT_ERROR } from "../../../../../cli/exitCodes.js";

const unreached = async (): Promise<never> => {
  throw new Error("a seam was reached before --to was parsed");
};

describe("runDirectedTakeover", () => {
  it.each(["workspace:5", "app:not-an-id", ""])(
    "refuses --to %j before reading cmux, the app or the home",
    async (to) => {
      const code = await runDirectedTakeover({
        appHarness: { resolve: unreached },
        callerSession: { host: "claude-code", id: "a0000013-0000-4000-8000-000000000099" },
        client: { closeWorkspace: unreached, listWorkspaces: unreached, unpinWorkspace: unreached },
        dryRun: true,
        harness: { resolve: unreached },
        home: "/nonexistent-home",
        to,
        transport: unreached,
      });
      expect(code).toBe(EXIT_ERROR);
    },
  );
});

describe("resolvedHome", () => {
  it("answers the typed --home as given", () => {
    expect(resolvedHome({ home: "/typed/home" })).toBe("/typed/home");
  });
});
