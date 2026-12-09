/**
 * The team-repository registry half of one `automation register-standing` pass: plan the registry as it stands once
 * the requested registration is added, write it when that is a registration, and say what was done. Split out of
 * `./registerStandingPass.ts` along that seam — the pass composes the declaration and writes the rows, and this file
 * owns the one register a registration extends.
 */
import { ok, type Result } from "../../../lib/result.js";
import {
  addTeamRepository,
  readTeamRepositories,
  type TeamRepositoryPort,
  type TeamRepositoryStoreError,
  writeTeamRepositories,
} from "../../../live/automation/teamRepositoryStore.js";
import type { TeamRepositoryRegistration } from "../../../live/automation/teamStandingRows.js";

/** What the pass did to the team repository registry. */
export type TeamRepositoryOutcome =
  | { readonly kind: "none-requested" }
  | { readonly kind: "registered" | "would-register" | "already-registered"; readonly repository: string };

/** The registry a pass plans: every registration the declaration covers, the outcome, and the revision it was read at. */
export interface PlannedRegistry {
  readonly repositories: readonly TeamRepositoryRegistration[];
  readonly outcome: TeamRepositoryOutcome;
  readonly revision: number | undefined;
}

/**
 * The registry as it stands once the requested registration is added, and what that addition was.
 *
 * @param home the state home whose registry is read
 * @param registration the requested registration, if any
 * @param dryRun whether the outcome is one a write would make
 * @param teamRepositories the registry's port
 * @returns every registration the declaration should cover, the registry outcome and the revision it was read at, or
 *   why it is refused
 */
export async function plannedRegistry({
  home,
  registration,
  dryRun,
  teamRepositories,
}: {
  readonly home: string;
  readonly registration: TeamRepositoryRegistration | undefined;
  readonly dryRun: boolean;
  readonly teamRepositories: TeamRepositoryPort;
}): Promise<Result<PlannedRegistry, TeamRepositoryStoreError>> {
  return (await readTeamRepositories({ home, teamRepositories })).andThen((read) => {
    const { revision } = read;
    if (registration === undefined) {
      return ok({ outcome: { kind: "none-requested" } as const, repositories: read.repositories, revision });
    }
    return addTeamRepository({ current: read.repositories, registration }).map((repositories) => {
      const repository = registration.repository;
      if (repositories === read.repositories) {
        return { outcome: { kind: "already-registered", repository } as const, repositories, revision };
      }
      const kind = dryRun ? ("would-register" as const) : ("registered" as const);
      return { outcome: { kind, repository }, repositories, revision };
    });
  });
}

/**
 * Write the extended team registry when this pass registers a repository; any other outcome writes nothing.
 *
 * @param home the state home whose registry is written
 * @param planned the planned registry, its outcome and the revision it was read at
 * @param teamRepositories the registry's port
 * @returns nothing once the registry stands as planned, or why the write was refused
 */
export async function persistRegistration({
  home,
  planned,
  teamRepositories,
}: {
  readonly home: string;
  readonly planned: PlannedRegistry;
  readonly teamRepositories: TeamRepositoryPort;
}): Promise<Result<void, TeamRepositoryStoreError>> {
  if (planned.outcome.kind !== "registered") {
    return ok(undefined);
  }
  return writeTeamRepositories({
    expectedRevision: planned.revision,
    home,
    repositories: planned.repositories,
    teamRepositories,
  });
}

/**
 * The registry outcome as the one line a reader sees, or nothing when no registration was asked for. PURE.
 *
 * @param outcome what the pass did to the registry
 * @returns the line, or none
 */
export function teamRepositoryLines({ outcome }: { readonly outcome: TeamRepositoryOutcome }): readonly string[] {
  if (outcome.kind === "none-requested") {
    return [];
  }
  const verb = outcome.kind.replace("-", " ");
  return [`automation register-standing · ${verb} team repository ${outcome.repository}`];
}
