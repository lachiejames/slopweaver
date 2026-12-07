/**
 * A question only a seat can answer is said so, never relayed — held on every text the console voice reads about a
 * verb it cannot run.
 *
 * The incident, from a console call's own record under `$SLOPWEAVER_HOME/talk/calls/`: the owner asked "How many
 * cards are on my queue right now", then "Can you check what the last CI run on main says". The voice answered the
 * first itself. For the second its delegate ran `talk capabilities github --json`, whose note said "cannot: only a seat runs it — say so in one line
 * and relay their ask" and whose every seat-only reason ended "relay the ask to the supervisor". It called
 * `relay_steer`, and the relay gate — which carries every word since the last relay — landed BOTH questions on one
 * board row, while `relay_steer`'s own description already said a question is not a steer.
 *
 * There is no intent classifier to test: whether to relay is the model's. So the boundary here is what the model is
 * TOLD, never whether it obeys — every capability text it reads for github's seat-only verbs carries the question
 * carve-out, none says to relay unconditionally, and asking a seat to look stays a steer.
 */
import { describe, expect, it } from "vitest";

import { runTalkCapabilities } from "../../../cli/commands/talk/capabilitiesRun.js";
import { EXIT_OK } from "../../../cli/exitCodes.js";
import { collectOutput } from "../../../lib/outputCollect.js";
import { TALK_BACKEND_INSTRUCTIONS, TALK_VOICE_INSTRUCTIONS } from "../../../talk/sessionConfig.js";
import { shippedVoiceReach } from "../../../talk/shippedReach.js";
import { STEER_TOOLS } from "../../../talk/steerToolSchemas.js";
import { nounReachDocument, reachVoiceSentence, refusalLines } from "../../../talk/voiceReach.js";

/** The verbs the voice's delegate found seat-only when it looked up the CI question in the call. */
const INCIDENT_SEAT_ONLY_VERBS = ["checks", "ci-runs", "ci-timing"] as const;

/** The route's carve-out, as `voiceReach.ts`'s `RELAY_ROUTE` words it. */
const ROUTE_CARVE_OUT = "relay only a steer, never a question";

/** The unconditional wordings the call obeyed, and the prompts' old "say so and relay it". */
const UNCONDITIONAL = ["relay the ask", "relay their ask", "and relay it."] as const;

const GITHUB = shippedVoiceReach().find((noun) => noun.noun === "github")!;

/** Every phrase of `UNCONDITIONAL` a text carries. */
const unconditionalIn = ({ text }: { text: string }): readonly string[] =>
  UNCONDITIONAL.filter((phrase) => text.includes(phrase));

describe("a seat-only question in the call is said so, never relayed", () => {
  it("refuses each CI read the call's question needed with a line saying never to relay a question", () => {
    const answered = INCIDENT_SEAT_ONLY_VERBS.map((verb) => [
      GITHUB.verbs.find((one) => one.verb === verb)!.state,
      refusalLines({ noun: "github", reach: [GITHUB], verb })[1]!.endsWith(`${ROUTE_CARVE_OUT}.`),
    ]);
    expect(answered).toEqual([
      ["cannot", true],
      ["cannot", true],
      ["cannot", true],
    ]);
  });

  it("puts the carve-out on every reason github's seat-only verbs are grouped under", () => {
    const seatOnly = nounReachDocument({ noun: GITHUB }).seatOnly;
    expect(seatOnly.length).toBeGreaterThan(0);
    expect(seatOnly.filter((group) => !group.why.endsWith(ROUTE_CARVE_OUT)).map((group) => group.why)).toEqual([]);
  });

  it("puts the carve-out on every github refusal line, each inside 240 characters", () => {
    const cannot = GITHUB.verbs.filter((verb) => verb.state === "cannot");
    expect(cannot.length).toBeGreaterThan(0);
    const why = cannot.map((verb) => refusalLines({ noun: "github", reach: [GITHUB], verb: verb.verb })[1]!);
    expect(why.filter((line) => !line.endsWith(`${ROUTE_CARVE_OUT}.`))).toEqual([]);
    expect(why.filter((line) => line.length > 240)).toEqual([]);
  });

  it("answers the call's own lookup, talk capabilities github --json, with the carve-out in its note and every reason", async () => {
    const captured = await collectOutput({
      keepErrChars: 2000,
      run: async () => runTalkCapabilities(["node", "slopweaver", "talk", "capabilities", "github", "--json"]),
    });
    expect(captured.value).toBe(EXIT_OK);
    const document = JSON.parse(captured.out) as { note: string; seatOnly: readonly { why: string }[] };
    expect(document.note).toContain("Relay only a steer, never a question or a request for information");
    expect(document.note).toContain("'get a seat to check it' is a steer, 'can you check it' is not");
    expect(document.seatOnly.length).toBeGreaterThan(0);
    expect(document.seatOnly.filter((group) => !group.why.endsWith(ROUTE_CARVE_OUT))).toEqual([]);
    expect(unconditionalIn({ text: captured.out })).toEqual([]);
  });

  // The relay tool's description carries the check-it-for-me / get-a-seat-to-look line; both prompts are at their byte
  // ratchets (`promptBytes.test.ts`), so they carry the short form only.
  it("says the same in the voice's sentence, the backend's capabilities line and relay_steer's description", () => {
    const sentence = reachVoiceSentence({ reach: shippedVoiceReach() });
    expect(sentence).toContain("if only a seat can, say so in one line, and never relay a question.");
    expect(TALK_VOICE_INSTRUCTIONS).toContain(sentence);
    expect(TALK_BACKEND_INSTRUCTIONS).toContain("when only a seat can, say so in one line; never\n  relay a question.");
    const relay = STEER_TOOLS.find((tool) => tool.name === "relay_steer")!.description;
    expect(relay).toContain(
      "Nor is asking you to check or look something up, even one only a seat can read: say so and stop.",
    );
    expect(relay).toContain("Asking for a seat, the supervisor or the fleet to look IS a steer.");
    expect([sentence, relay].flatMap((text) => unconditionalIn({ text }))).toEqual([]);
  });

  it("leaves no unconditional relay of a seat-only ask in either prompt", () => {
    expect(TALK_BACKEND_INSTRUCTIONS.length).toBeGreaterThan(0);
    expect(unconditionalIn({ text: TALK_BACKEND_INSTRUCTIONS })).toEqual([]);
    expect(unconditionalIn({ text: TALK_VOICE_INSTRUCTIONS })).toEqual([]);
  });
});
