/**
 * The exact inverse of every proof hover `./tooltips.ts` writes, in every layout: who ran each shown side, and
 * whether the hover says nothing on screen changes. Each template's words are imported from the module that writes
 * them, so the two cannot drift apart; `./parse.ts` still re-renders and compares bytes, so a read that recovered
 * something the template never wrote is caught there.
 */
import {
  ACTOR_CLAUSE,
  ACTOR_WORDS,
  PROBLEM_NOT_CAPTURED_PREFIX,
  SEEN_BY,
  SOLUTION_NOT_SHOWN_PREFIX,
} from "./tooltips.js";
import type { ProofActor, ProofSlotActor } from "./types.js";

/** The actor a hover names, read back. */
const ACTOR = "(the owner|an agent)";

/** The inverses of the three proof hovers that name an actor. */
const BOTH_SAME = new RegExp(
  `^Screenshots of the problem before this change and the solution after it, from real runs by ${ACTOR}\\.$`,
  "u",
);
const BOTH_MIXED = new RegExp(
  `^Screenshots of the problem before this change, run by ${ACTOR}, and the solution after it, run by ${ACTOR}\\.$`,
  "u",
);
const SOLUTION_ONLY = new RegExp(`^A screenshot of the solution from a real run by ${ACTOR}\\. `, "u");
const PROBLEM_ONLY = new RegExp(`^A screenshot of the problem from a real run by ${ACTOR}\\. `, "u");

/** The marker, as a pattern. */
const MARKER = "( Nothing on screen changes\\.)?";

/** The inverses of the three hovers a quote takes, each capturing the marker sentence last. */
const BOTH_QUOTED = new RegExp(
  `^(?:A screenshot|Quoted output) of the problem before this change, run by ${ACTOR}, and ` +
    `(?:a screenshot|quoted output) of the solution after it, run by ${ACTOR}\\.${MARKER}$`,
  "u",
);
const SOLUTION_QUOTED = new RegExp(
  `^Quoted output of the solution from a real run by ${ACTOR}\\.${MARKER} ${PROBLEM_NOT_CAPTURED_PREFIX}`,
  "u",
);
const PROBLEM_QUOTED = new RegExp(
  `^Quoted output of the problem from a real run by ${ACTOR}\\.${MARKER} ${SOLUTION_NOT_SHOWN_PREFIX}`,
  "u",
);

/** One side's clause in the side-labelled hover, read back. */
const CLAUSE = "(the owner ran it|an agent ran it|who ran it isn't recorded)";

/** A shown side's medium, uncapitalised, read back. */
const MEDIUM = "(?:a screenshot|quoted output)";

/** The inverse of the side-labelled hover, capturing each side's clause and then the marker sentence. */
const BOTH_LABELLED = new RegExp(
  `^Problem proof: ${MEDIUM} from a real run; ${CLAUSE}\\. Solution proof: ${MEDIUM} from a real run; ` +
    `${CLAUSE}\\.${MARKER}$`,
  "u",
);

/** The inverses of the two one-side hovers whose runner is unrecorded, each capturing the marker sentence. */
const SOLUTION_UNRECORDED = new RegExp(
  `^(?:A screenshot|Quoted output) of the solution from a real run\\. Who ran it isn't recorded\\.${MARKER} ` +
    PROBLEM_NOT_CAPTURED_PREFIX,
  "u",
);
const PROBLEM_UNRECORDED = new RegExp(
  `^(?:A screenshot|Quoted output) of the problem from a real run\\. Who ran it isn't recorded\\.${MARKER} ` +
    SOLUTION_NOT_SHOWN_PREFIX,
  "u",
);

/** Layout 3's who-ran-it sentence, read back without its full stop. */
const RAN = "(An agent ran it|The owner ran it|Who ran it isn't recorded)";

/** Layout 3's two sentences for one shown side, as a pattern capturing who ran it. */
function sidePattern({ side }: { side: "problem" | "solution" }): string {
  return `The ${side} proof is ${MEDIUM} from a real run\\. ${RAN}\\.`;
}

/** The inverses of layout 3's three hovers naming a shown side, each capturing the marker sentence last. */
const BOTH_SENTENCED = new RegExp(
  `^${sidePattern({ side: "problem" })} ${sidePattern({ side: "solution" })}${MARKER}$`,
  "u",
);
const SOLUTION_SENTENCED = new RegExp(
  `^${sidePattern({ side: "solution" })}${MARKER} ${PROBLEM_NOT_CAPTURED_PREFIX}`,
  "u",
);
const PROBLEM_SENTENCED = new RegExp(`^${sidePattern({ side: "problem" })}${MARKER} ${SOLUTION_NOT_SHOWN_PREFIX}`, "u");

/** The first of `patterns`, in order, that matches `text`: a hover is read by whichever template wrote it. */
function firstMatch({ patterns, text }: { patterns: readonly RegExp[]; text: string }): RegExpExecArray | null {
  for (const pattern of patterns) {
    const match = pattern.exec(text);
    if (match !== null) {
      return match;
    }
  }
  return null;
}

/**
 * Whether a proof hover says nothing on screen changes: a quote's hover carrying the marker sentence, which is how
 * `visualProof: nothing-on-screen` survives a read once a side is shown and the badge no longer says `tests only`.
 *
 * @param text the decoded hover
 * @returns true only for a quote's hover carrying the marker
 */
export function readsNothingOnScreen({ text }: { text: string }): boolean {
  const sentenced = BOTH_SENTENCED.exec(text);
  if (sentenced !== null) {
    return sentenced[3] !== undefined;
  }
  const sentencedSide = firstMatch({ patterns: [SOLUTION_SENTENCED, PROBLEM_SENTENCED], text });
  if (sentencedSide !== null) {
    return sentencedSide[2] !== undefined;
  }
  const labelled = BOTH_LABELLED.exec(text);
  if (labelled !== null) {
    return labelled[3] !== undefined;
  }
  const unrecorded = firstMatch({ patterns: [SOLUTION_UNRECORDED, PROBLEM_UNRECORDED], text });
  if (unrecorded !== null) {
    return unrecorded[1] !== undefined;
  }
  const both = BOTH_QUOTED.exec(text);
  if (both !== null) {
    return both[3] !== undefined;
  }
  const side = firstMatch({ patterns: [SOLUTION_QUOTED, PROBLEM_QUOTED], text });
  return side?.[2] !== undefined;
}

/** A side-labelled hover's clause, read back to the actor it names. */
function actorOfClause({ words }: { words: string | undefined }): ProofSlotActor | undefined {
  return (["agent", "owner", "unrecorded"] as const).find((actor) => ACTOR_CLAUSE[actor] === words);
}

/** Layout 3's who-ran-it sentence, read back to the actor it names. */
function actorOfRan({ words }: { words: string | undefined }): ProofSlotActor | undefined {
  return (["agent", "owner", "unrecorded"] as const).find((actor) => SEEN_BY[actor] === `${words}.`);
}

/** An actor's words, read back. */
function actorOf({ words }: { words: string | undefined }): ProofActor | undefined {
  return (["agent", "owner"] as const).find((actor) => ACTOR_WORDS[actor] === words);
}

/**
 * Recover who ran each screenshot or quote from a proof hover. Only the actors are read: the rest is derived from the
 * slots, and the parse's byte comparison checks it.
 *
 * @param text the decoded hover
 * @returns who ran the problem's and the solution's shown proof, each absent when the hover names none for it
 */
export function readProofActors({ text }: { text: string }): {
  problemBy: ProofSlotActor | undefined;
  solutionBy: ProofSlotActor | undefined;
} {
  const sentenced = BOTH_SENTENCED.exec(text);
  if (sentenced !== null) {
    return { problemBy: actorOfRan({ words: sentenced[1] }), solutionBy: actorOfRan({ words: sentenced[2] }) };
  }
  const solutionSentenced = SOLUTION_SENTENCED.exec(text);
  if (solutionSentenced !== null) {
    return { problemBy: undefined, solutionBy: actorOfRan({ words: solutionSentenced[1] }) };
  }
  const problemSentenced = PROBLEM_SENTENCED.exec(text);
  if (problemSentenced !== null) {
    return { problemBy: actorOfRan({ words: problemSentenced[1] }), solutionBy: undefined };
  }
  const labelled = BOTH_LABELLED.exec(text);
  if (labelled !== null) {
    return { problemBy: actorOfClause({ words: labelled[1] }), solutionBy: actorOfClause({ words: labelled[2] }) };
  }
  if (SOLUTION_UNRECORDED.test(text)) {
    return { problemBy: undefined, solutionBy: "unrecorded" };
  }
  if (PROBLEM_UNRECORDED.test(text)) {
    return { problemBy: "unrecorded", solutionBy: undefined };
  }
  const same = BOTH_SAME.exec(text);
  if (same !== null) {
    const by = actorOf({ words: same[1] });
    return { problemBy: by, solutionBy: by };
  }
  const mixed = firstMatch({ patterns: [BOTH_MIXED, BOTH_QUOTED], text });
  if (mixed !== null) {
    return { problemBy: actorOf({ words: mixed[1] }), solutionBy: actorOf({ words: mixed[2] }) };
  }
  const solution = firstMatch({ patterns: [SOLUTION_ONLY, SOLUTION_QUOTED], text });
  if (solution !== null) {
    return { problemBy: undefined, solutionBy: actorOf({ words: solution[1] }) };
  }
  const problem = firstMatch({ patterns: [PROBLEM_ONLY, PROBLEM_QUOTED], text });
  return { problemBy: actorOf({ words: problem?.[1] }), solutionBy: undefined };
}
