/**
 * What `talk offer` accepts, and what an omitted flag MEANS: the plan voice, the mint's mode, and the two marks a mode
 * carries — the typed box's, and a successor a turn of the replaced call will be started on.
 */
import { describe, expect, it } from "vitest";

import { parseOfferArgs } from "../../../cli/commands/talk/args.js";
import { TalkOfferArgsErrors } from "../../../cli/commands/talk/offerArgsErrors.js";
import { unwrap, unwrapErr } from "../../../lib/result.js";

describe("parseOfferArgs", () => {
  it("marks a mint the console makes to re-open a dropped call, or to roll a long one over in a pause", () => {
    const modes = [["--reconnect", "--json"], ["--rollover"]].map((rest) => unwrap(parseOfferArgs({ rest })).mode);
    expect(modes).toEqual(["reconnect", "rollover"]);
  });

  it("refuses --reconnect and --rollover together, since the voice is told different things", () => {
    expect(unwrapErr(parseOfferArgs({ rest: ["--reconnect", "--rollover"] }))).toEqual(
      TalkOfferArgsErrors.modesContradict(),
    );
  });

  it("marks a successor a turn of the replaced call will be started on, and refuses that mark on the owner's own press", () => {
    const carried = [
      ["--rollover", "--carried"],
      ["--carried", "--reconnect"],
    ].map((rest) => unwrap(parseOfferArgs({ rest })).carried);
    expect(carried).toEqual([true, true]);
    expect(unwrapErr(parseOfferArgs({ rest: ["--carried"] }))).toEqual(TalkOfferArgsErrors.carriedWithoutPredecessor());
  });

  it("marks a mint for the messenger's typed box", () => {
    expect(unwrap(parseOfferArgs({ rest: ["--typed", "--json"] })).typed).toBe(true);
  });

  it("refuses --typed beside --reconnect or --rollover, since a typed conversation carries no call on", () => {
    const refusals = [
      ["--typed", "--reconnect"],
      ["--rollover", "--typed"],
    ].map((rest) => unwrapErr(parseOfferArgs({ rest })));
    expect(refusals).toEqual([
      TalkOfferArgsErrors.typedNotACall({ flag: "--reconnect" }),
      TalkOfferArgsErrors.typedNotACall({ flag: "--rollover" }),
    ]);
    expect(refusals[0]!.code).toBe("TYPED_NOT_A_CALL");
  });

  it("refuses a voice the plan does not have, naming the plan's own", () => {
    expect(unwrapErr(parseOfferArgs({ rest: ["--voice", "cedar"] }))).toEqual(
      TalkOfferArgsErrors.voiceUnknown({
        known: ["juniper", "maple", "spruce", "ember", "vale", "breeze", "arbor", "sol"],
        voice: "cedar",
      }),
    );
    expect(unwrapErr(parseOfferArgs({ rest: ["--voice", "cedar"] })).message).toBe(
      "talk offer: --voice cedar is not a plan voice — one of juniper, maple, spruce, ember, vale, breeze, arbor, sol",
    );
  });

  // The ChatGPT plans cover everything; there is no platform.openai usage.
  it("refuses every flag of the retired platform.openai fallback rather than ignoring it", () => {
    const codes = [
      ["--funding", "api-key"],
      ["--sdp-file", "/tmp/o.sdp"],
      ["--plan-refused", "x"],
      ["--backend-model", "gpt-5"],
    ].map((rest) => unwrapErr(parseOfferArgs({ rest })).code);
    expect(codes).toEqual(["FLAGS_UNPARSED", "FLAGS_UNPARSED", "FLAGS_UNPARSED", "FLAGS_UNPARSED"]);
  });
});
