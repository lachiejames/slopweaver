/**
 * `automation propagate`'s flag tail: exactly one mode, and only the flags that mode reads.
 */
import { describe, expect, it } from "vitest";
import { parseRecipePropagateArgs } from "../../../../../cli/commands/automation/propagateArgs.js";
import { unwrap, unwrapErr } from "../../../../../lib/result.js";

describe("parseRecipePropagateArgs", () => {
  it("resolves each mode", () => {
    expect(
      [
        ["--status", "--json"],
        ["--done", "--batch", "b1", "--through-revision", "3"],
        ["--seat"],
        ["--seat", "--harness", "app"],
      ].map((rest) => unwrap(parseRecipePropagateArgs({ defaultHome: "/h", rest })).action),
    ).toEqual([
      { json: true, kind: "status" },
      { batchId: "b1", kind: "done", through: 3 },
      { harness: undefined, kind: "seat" },
      { harness: "app", kind: "seat" },
    ]);
  });

  it("refuses --harness away from --seat, and a harness it does not know", () => {
    expect(
      [
        ["--status", "--harness", "app"],
        ["--seat", "--harness", "tmux"],
      ].map((rest) => unwrapErr(parseRecipePropagateArgs({ defaultHome: "/h", rest })).message),
    ).toEqual([
      "--harness names where --seat opens the pass's session, so it only means anything beside --seat",
      '--harness must be one of cmux, app, not "tmux"',
    ]);
  });

  it("refuses no mode, two modes, a stray --json or --batch, and a --done with no revision or batch", () => {
    expect(
      [
        [],
        ["--status", "--seat"],
        ["--seat", "--json"],
        ["--done"],
        ["--done", "--through-revision", "1"],
        ["--status", "--batch", "b1"],
      ].map((rest) => unwrapErr(parseRecipePropagateArgs({ defaultHome: "/h", rest })).message),
    ).toEqual([
      "name exactly one of --status, --done or --seat",
      "name exactly one of --status, --done or --seat",
      "--json only means anything beside --status",
      "--done needs --through-revision <n>, the revision `automation propagate --status` printed",
      "--done needs --batch <id>, the batch `automation propagate --status` printed",
      "--through-revision and --batch only mean anything beside --done",
    ]);
  });
});
