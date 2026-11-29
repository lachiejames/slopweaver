/**
 * What a single `slopweaver github lap --land` says when its lanes all went green and posted, both refs re-read
 * unmoved, and the merge still refused: the fresh read of the pull request's native-stack membership, and the one
 * line that reads it. `./lapPhases.ts`'s `land` is the only caller.
 */

import type { GithubLapArgs } from "./lapCore.js";
import type { LapSession } from "./lapDeps.js";

/**
 * What a fresh read after a refused landing says of the pull request's NATIVE-stack membership: in one (and
 * whether that stack's landing branch has a merge queue), in none, or not known because the read failed. Unknown
 * is its own state rather than "in none", so a failed read never picks the advice that names no stack as though
 * it had looked.
 */
export type LandingStackMembership =
  | { readonly kind: "member"; readonly queued: boolean }
  | { readonly kind: "not-member" }
  | { readonly kind: "unreadable" };

/**
 * Read the pull request's native-stack membership AFTER a refused merge, through the same reader the merge's own
 * preflight reads it with, and never the session's earlier read: a stack opened during the lap is exactly what
 * that earlier read could not see. The merge runs as a child process answering only its exit code, so this typed
 * field is the lap's evidence rather than anything the child printed.
 *
 * @returns whether it is in a stack now and whether that stack's branch is queued, or `unreadable` on a failed read
 */
export async function stackMembershipNow({ session }: { session: LapSession }): Promise<LandingStackMembership> {
  const { api, args } = session;
  const read = await api.read({ number: args.number, owner: args.owner, repo: args.repo });
  if (read.isErr()) {
    return { kind: "unreadable" };
  }
  if (read.value.stack === undefined) {
    return { kind: "not-member" };
  }
  return { kind: "member", queued: read.value.stackQueue !== undefined };
}

/**
 * The one line a lap prints when its own lanes all went green and posted, both refs re-read unmoved, and the merge
 * still refused. A native stack opened during the lap is the case it was written for: the dry-run landing before
 * the first lane could not see a stack that did not exist yet, so only the real merge does. The lap's green and its
 * finished receipt still hold at this head over this base, so `--land-only` lands it without a lane once whatever
 * stopped the merge is cleared. The stack arm says the pull request IS in a native stack, never that the stack is
 * why the merge refused: a stack member can be refused for something else too, and the merge printed its reasons.
 * It says "the same command" rather than rebuilding one, which would drop `--home` and any acknowledgement. A
 * member whose stack lands on a QUEUED branch is the one case `--land-only` is not the route: taking it out of the
 * stack to land it by the administrator bypass would skip the queue, so that arm names `github enqueue`, exactly
 * as the merge's own refusal does (`./mergeAdminCore.ts`'s `stackRefusal`).
 *
 * @param membership what the fresh read after the refused merge found
 * @returns the diagnostic line
 */
export function refusedLandingLine({
  args,
  baseTip,
  headSha,
  membership,
}: {
  args: Pick<GithubLapArgs, "number" | "owner" | "repo">;
  baseTip: string;
  headSha: string;
  membership: LandingStackMembership;
}): string {
  const stands =
    `github lap: not landed — every lane is green and posted on ${args.owner}/${args.repo}#${String(args.number)} ` +
    `at head ${headSha.slice(0, 10)} over base ${baseTip.slice(0, 10)}, so the lap stands`;
  const landOnly =
    "then run the same command with --land-only in place of --land, which re-tries the landing and runs no lane";
  const inStack = `${stands}. This pull request is in a native stack, possibly one opened during the lap`;
  if (membership.kind === "member" && membership.queued) {
    return (
      `${inStack}, whose landing branch has a merge queue, so neither \`github merge --admin\` nor --land-only ` +
      "lands it: land it with `slopweaver github enqueue`"
    );
  }
  if (membership.kind === "member") {
    return (
      `${inStack}, and \`github merge --admin\` lands no stack member: take it out with ` +
      "`slopweaver github stack remove`, clear anything else the merge refused above without moving the head or " +
      `the base, ${landOnly}`
    );
  }
  const unread =
    membership.kind === "unreadable" ? " Whether it is in a native stack could not be read after the refusal." : "";
  return `${stands}.${unread} Clear what the merge refused above without moving the head or the base, ${landOnly}`;
}
