/**
 * The hold ledger's default `--history` window: the one bound both the usage line and the parser read, so the default
 * a reader is told is the default they get.
 */
import { describe, expect, it } from "vitest";

import { GITHUB_HOLD_USAGE } from "../../../../cli/commands/github/holdUsage.js";
import { HOLD_LEDGER_DEFAULT_LIMIT } from "../../../../outbound/github/holdLedgerLimits.js";

describe("HOLD_LEDGER_DEFAULT_LIMIT", () => {
  it("is one busy shift's worth of rows", () => {
    expect(HOLD_LEDGER_DEFAULT_LIMIT).toBe(20);
  });

  it("is the default `github hold`'s usage line quotes for --limit", () => {
    expect(GITHUB_HOLD_USAGE).toContain(
      `how many journalled rows --history reports (default ${String(HOLD_LEDGER_DEFAULT_LIMIT)})`,
    );
  });
});
