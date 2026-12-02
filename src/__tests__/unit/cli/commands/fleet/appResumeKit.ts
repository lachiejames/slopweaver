/**
 * Plain fakes for the app half of `fleet resume`: an app that answers from a scripted map, a spawn that collects each
 * argv it is handed and ends as the test says, and a board that answers from a map. Seams, not mocks — every field is
 * an ordinary value the test reads back.
 */
import type { AppResumeDeps } from "../../../../../cli/commands/fleet/resumeApp.js";
import type { AppResumeDocRead } from "../../../../../fleet/appResumePlan.js";
import { err, ok } from "../../../../../lib/result.js";
import type { AppLifecycle } from "../../../../../sessionHarness/appLifecycle.js";
import type { ChildOutcome } from "../../../../../supervisor/scratch/childOutcome.js";

/** What the fake app says about one session: a lifecycle, or that it would not answer. */
export type ScriptedLook = AppLifecycle | { readonly unreadable: string };

/**
 * App deps over scripted answers. A session the script does not name is one the app would not answer for, so a test
 * that forgets one fails loudly rather than resuming it.
 *
 * @param looks each session's scripted answer
 * @param spawned filled with every argv the pass hands the spawn, in order
 * @param outcome how every spawn ends
 * @param docs each slug's board read; a slug it does not name has no doc
 * @param env the environment the spawn's model gate reads
 * @returns the deps
 */
export function fakeAppDeps({
  looks,
  spawned,
  outcome = { durationMs: 1, exitCode: 0, kind: "exited" },
  docs = new Map(),
  env = {},
}: {
  looks: ReadonlyMap<string, ScriptedLook>;
  spawned: (readonly string[])[];
  outcome?: ChildOutcome;
  docs?: ReadonlyMap<string, AppResumeDocRead>;
  env?: Readonly<Record<string, string | undefined>>;
}): AppResumeDeps {
  return {
    docOf: ({ slug }) => {
      const read = docs.get(slug);
      if (read === undefined) {
        return { kind: "none" };
      }
      return read;
    },
    env,
    look: ({ sessionId }) => {
      const scripted = looks.get(sessionId);
      if (scripted === undefined) {
        return Promise.resolve(err({ message: `no scripted answer for ${sessionId}` }));
      }
      if (typeof scripted === "object") {
        return Promise.resolve(err({ message: scripted.unreadable }));
      }
      return Promise.resolve(ok(scripted));
    },
    runChild: ({ argv }) => {
      spawned.push(argv);
      return Promise.resolve(outcome);
    },
  };
}

/**
 * App deps for a pass that hosts no app seat at all: the app never answers and nothing spawns.
 *
 * @returns the deps
 */
export function noAppDeps(): AppResumeDeps {
  return fakeAppDeps({ looks: new Map(), spawned: [] });
}
