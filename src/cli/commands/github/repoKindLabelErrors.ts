/**
 * The kind-label-definition half of {@link GithubVerbErrors}: a repository replaced while the plan read it, and a
 * definition run that stopped part-way. Composed into the one factory by `./errors.ts`; import that, not this.
 *
 * Neither message advises sending the old approval again. A stop names every label confirmed so far and every one
 * not attempted, says nothing was rolled back, and routes to a fresh preview, whose digest is computed over what is
 * there now.
 */
import type { GithubStateChangedError, GithubWriteUnconfirmedError } from "./errors.js";

/** The factory methods for `github repo --define-kind-labels`, composed into `GithubVerbErrors`. */
export const githubRepoKindLabelErrorFactories = {
  kindLabelsIncomplete: ({
    fullName,
    failed,
    landed,
    notAttempted,
    causes,
  }: {
    fullName: string;
    /** The label the run stopped at. */
    failed: string;
    landed: readonly string[];
    notAttempted: readonly string[];
    /** GitHub's own words for each failed send or read at that label, empty when every call answered. */
    causes: readonly string[];
  }): GithubWriteUnconfirmedError => ({
    code: "WRITE_UNCONFIRMED",
    message:
      `defining the kind labels on ${fullName} stopped at "${failed}" ` +
      `(${landed.length === 0 ? "nothing was confirmed" : `confirmed: ${landed.join(", ")}`}` +
      `${notAttempted.length === 0 ? "" : `; not attempted: ${notAttempted.join(", ")}`}). Nothing is rolled ` +
      "back; preview again for a fresh digest over what is there now, never re-send the old approval" +
      (causes.length === 0 ? "" : `. GitHub said: ${causes.join("; ")}`),
    subject: fullName,
  }),
  kindLabelsRepositoryMoved: ({
    address,
    before,
    after,
  }: {
    address: string;
    before: number;
    after: number;
  }): GithubStateChangedError => ({
    code: "STATE_CHANGED",
    message:
      `${address} was repository id ${String(before)} when its labels were read and is id ${String(after)} now, ` +
      "so the labels read cannot be trusted as its own; nothing was sent. Preview again",
    subject: address,
  }),
} as const;
