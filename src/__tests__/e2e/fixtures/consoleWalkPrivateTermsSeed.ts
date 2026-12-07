/**
 * The seed behind the `private-terms-list-card` walk: a synthetic private-words list in the worker's throwaway home and
 * one Queue ask whose text carries `private-terms:list`, so the card draws the whole list. Every word is synthetic
 * (`acme`); nothing here reads an installation's state.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { runVerb, type WalkSeedTarget } from "./consoleWalkSeeds.js";

/** The ask's slug, which the walk's path (`visualEvidence/consoleWalks.ts`) opens. */
const PRIVATE_TERMS_WALK_SLUG = "private-words-list-walk";

/** Four synthetic rows: meanings and where-fine both set and unset, both cases. */
const TERMS = [
  "id\tclass\tflags\tpattern\tmeaning\tallowed-where\tsource",
  "pt-00000000000a\tperson\ti\tquillfeather\ta colleague at acme\t\tsynthetic-walk",
  "pt-00000000000b\tplace\t-\tInkwell Lane\t\tthe acme workspace\tsynthetic-walk",
  "pt-00000000000c\torganisation\ti\tAcme Widgets\tthe acme parent company\tacme's own Slack\tsynthetic-walk",
  "pt-00000000000d\ttopic\ti\tsabbatical\t\t\tsynthetic-walk",
  "",
].join("\n");

/**
 * Seed the list and the ask that draws it, refusing with what the verb printed when the ask did not register.
 *
 * @param target the worker's home and the run's store
 */
export function seedPrivateTermsListWalk({ target }: { target: WalkSeedTarget }): void {
  const path = join(target.home, "hygiene", "private-terms.tsv");
  mkdirSync(dirname(path), { mode: 0o700, recursive: true });
  writeFileSync(path, TERMS, { mode: 0o600 });
  const registered = runVerb({
    args: [
      "handover",
      "register",
      "--slug",
      PRIVATE_TERMS_WALK_SLUG,
      "--workspace",
      "self",
      "--workspace-because",
      "a synthetic walk seed",
      "--asked-iso",
      "2026-12-08T00:00:00.000Z",
      "--ask",
      "Here is your private words list, private-terms:list. Which rows should change?",
      "--problem",
      "the private words list was visible nowhere",
      "--options",
      "keep every row :: nothing changes\ndrop or narrow named rows :: each becomes a proposal you answer Yes or No",
      "--lean",
      "keep every row until one bites in real work",
      "--risk",
      "a wrong drop lets a private word out",
      "--blast-radius",
      "every outbound write and push",
      "--still-real",
      "read the list just now",
      "--example",
      "You open the card and read your four private words. Which, by pt- name, should change?",
    ],
    target,
  });
  if (registered.status !== 0) {
    throw new Error(
      `handover register exited ${String(registered.status)}:\n${registered.stdout}\n${registered.stderr}`,
    );
  }
}
