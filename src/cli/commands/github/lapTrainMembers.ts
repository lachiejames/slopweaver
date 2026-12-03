/**
 * The train's reads of each member's own head, for every required context `ci.yml` has no job for
 * (`./lapTrainSplit.ts`). Twice, and each read has its own job:
 *
 * - once for every member after the run is green and before the first merge, so a train that is already wrong
 *   lands nothing at all;
 * - again for each member immediately before its own merge (`./lapBatchLand.ts`'s `beforeMerge`), so a check re-run
 *   on an unchanged head between the two reads stops the train there, the members before it landed and none after.
 *
 * What remains is the gap between that last read and GitHub applying the merge, which no client-side read can close.
 */

import type { GithubTrainApi } from "../../../outbound/github/lapTrainApi.js";
import type { BeforeMemberMerge } from "./lapBatchLand.js";
import type { BatchMember, LapBatch } from "./lapBatchPhases.js";
import type { GithubLapArgs } from "./lapCore.js";
import type { GithubLapDeps } from "./lapDeps.js";
import { type MemberChecks, memberContextLines } from "./lapTrainSplit.js";

/** The part of a lap session these reads use: the repository to read in, and where a passing read is reported. */
interface MemberReadSession {
  readonly args: Pick<GithubLapArgs, "owner" | "repo">;
  readonly deps: Pick<GithubLapDeps, "out">;
}

/** One member's checks as GitHub reads them now, or why they could not be read. */
async function readMember({
  session,
  api,
  member,
}: {
  session: MemberReadSession;
  api: Pick<GithubTrainApi, "memberChecks">;
  member: BatchMember;
}): Promise<MemberChecks> {
  const { link } = member;
  const read = await api.memberChecks({ number: link.number, owner: session.args.owner, repo: session.args.repo });
  return {
    headSha: link.headSha,
    number: link.number,
    read: read.isOk() ? { kind: "read", snapshot: read.value } : { kind: "unreadable", message: read.error.message },
  };
}

/**
 * Read every member's own head after the run went green, before the first merge, and judge on it each required
 * context the workflow has no job for.
 *
 * @param perMember the required contexts the workflow cannot show
 * @returns one line per reason the train lands nothing, empty when every member shows every one of them passed
 */
export async function membersUnshown({
  session,
  batch,
  api,
  perMember,
}: {
  session: MemberReadSession;
  batch: Pick<LapBatch, "members">;
  api: Pick<GithubTrainApi, "memberChecks">;
  perMember: readonly string[];
}): Promise<readonly string[]> {
  if (perMember.length === 0) {
    return [];
  }
  const members: MemberChecks[] = [];
  for (const member of batch.members) {
    members.push(await readMember({ api, member, session }));
  }
  const lines = memberContextLines({ contexts: perMember, members });
  if (lines.length === 0) {
    session.deps.out(
      `github lap: train members — ${perMember.join(", ")} passed on every member's own head (${String(members.length)} read)`,
    );
  }
  return lines;
}

/**
 * The read `landBatch` makes of one member immediately before its merge, judging the same contexts the same way, or
 * `undefined` when the workflow declares every required context and there is nothing on a member's head to judge.
 *
 * @param perMember the required contexts the workflow cannot show
 * @returns the per-member read, answering one line per reason that member must not land, empty when it may
 */
export function memberRecheck({
  session,
  api,
  perMember,
}: {
  session: MemberReadSession;
  api: Pick<GithubTrainApi, "memberChecks">;
  perMember: readonly string[];
}): BeforeMemberMerge | undefined {
  if (perMember.length === 0) {
    return undefined;
  }
  return async (member) => {
    const lines = memberContextLines({
      contexts: perMember,
      members: [await readMember({ api, member, session })],
    });
    if (lines.length === 0) {
      session.deps.out(
        `github lap: #${String(member.link.number)} re-read just before its merge — ${perMember.join(", ")} passed on its head ${member.link.headSha.slice(0, 10)}`,
      );
    }
    return lines;
  };
}
