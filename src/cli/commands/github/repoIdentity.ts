/**
 * Whether the repository a planned write was read from is still the one at its address. Shared by the two
 * create-and-confirm loops that send one step at a time: `./repoManifestApply.ts` and `./repoKindLabelsRun.ts`.
 */

import { formatIngestError } from "../../../lib/ingestError.js";
import type { GithubRepoManifestApi } from "../../../outbound/github/repoManifest.js";

/**
 * What changed about the repository since the plan read it: gone, a different repository at the address, or, for
 * a public-only step, no longer public. Empty when it is still the one planned. Asked before each send, so a step
 * is not sent once this read finds the repository replaced, and after each read-back, so a read is not taken as
 * confirmation once this read finds it gone. A repository swapped in and back between two of these reads is not seen.
 *
 * @param api the client whose repository read is asked
 * @param address the repository's address
 * @param id the repository id the plan read
 * @param publicOnly whether the step needs the repository public
 * @returns one line per change found, or none
 */
export async function repositoryDrift({
  api,
  address,
  id,
  publicOnly,
}: {
  api: Pick<GithubRepoManifestApi, "repository">;
  address: { readonly owner: string; readonly repo: string };
  id: number;
  publicOnly: boolean;
}): Promise<readonly string[]> {
  const read = await api.repository(address);
  if (read.isErr()) {
    return [`the repository could not be read: ${formatIngestError({ error: read.error })}`];
  }
  if (read.value.id !== id) {
    return [`${address.owner}/${address.repo} is now repository id ${read.value.id}, not the planned ${id}`];
  }
  if (publicOnly && read.value.visibility !== "public") {
    return [`the repository is ${read.value.visibility} now, so its public-only settings were not sent`];
  }
  return [];
}
