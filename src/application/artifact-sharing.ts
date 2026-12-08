import {Context, DateTime, Effect, Layer} from "effect";

import {
  ArtifactNotFound,
  type ArtifactRepositoryFailure,
  type AuthorizationDenied,
  type IdentityConflict,
  type IdentityRepositoryFailure,
  InvalidArtifactShare,
} from "../core/errors.js";
import type {Principal} from "../core/identity.js";
import {
  type ArtifactRecord,
  type ArtifactShare,
  type SharePermission,
  sharePermissions,
} from "../core/model.js";
import type {
  DeleteArtifactShare,
  RevokeContentAccess,
  ShareCount,
  UpsertArtifactShare,
} from "../core/ports.js";
import type {ApplicationClock} from "./application-clock.js";
import {
  type AuthorizationOperations,
  AuthorizationService,
} from "./authorization.js";
import {InstallationAccessService} from "./installation-access.js";
import {
  type ProjectManagementFailure,
  ProjectManagementService,
} from "./project-management.js";

const maximumSharesPerArtifact = 200;
const maximumEmailLength = 320;

/** One person and the permission a page is shared with them at. */
export interface ShareGrant {
  readonly email: string;
  readonly permission: SharePermission;
}

/** Persistence required to manage the shares of an installation. */
export interface ArtifactSharingRepository {
  readonly deleteArtifactShare: (
    command: DeleteArtifactShare,
  ) => Effect.Effect<boolean, ArtifactRepositoryFailure>;
  readonly findArtifact: (
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<ArtifactRecord | null, ArtifactRepositoryFailure>;
  readonly listArtifactShares: (
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<readonly ArtifactShare[], ArtifactRepositoryFailure>;
  readonly listShareCounts: () => Effect.Effect<
    readonly ShareCount[],
    ArtifactRepositoryFailure
  >;
  readonly revokeContentAccess: (
    command: RevokeContentAccess,
  ) => Effect.Effect<void, ArtifactRepositoryFailure>;
  readonly upsertArtifactShare: (
    command: UpsertArtifactShare,
  ) => Effect.Effect<ArtifactShare, ArtifactRepositoryFailure>;
}

/** Dependencies used to construct artifact sharing. */
export interface ArtifactSharingDependencies {
  readonly clock: ApplicationClock;
  readonly repository: ArtifactSharingRepository;
}

/** Expected failures produced by artifact sharing. */
export type ArtifactSharingFailure =
  | ArtifactNotFound
  | ArtifactRepositoryFailure
  | AuthorizationDenied
  | IdentityConflict
  | IdentityRepositoryFailure
  | InvalidArtifactShare
  | ProjectManagementFailure;

interface ArtifactShareTarget {
  readonly artifactId: string;
  readonly principal: Principal;
  readonly projectId: string | null;
}

/** Input for creating a share or changing its permission. */
export interface SetArtifactShareCommand extends ArtifactShareTarget {
  readonly email: string;
  readonly permission: SharePermission;
}

/** Input for removing a share. */
export interface RemoveArtifactShareCommand extends ArtifactShareTarget {
  readonly email: string;
}

/** Input for giving one artifact its whole list of shares at publication. */
export interface SetArtifactSharesCommand extends ArtifactShareTarget {
  readonly shares: readonly ShareGrant[];
}

interface ArtifactSharingOperations {
  readonly listShareCounts: (
    principal: Principal,
  ) => Effect.Effect<readonly ShareCount[], ArtifactSharingFailure>;
  readonly listShares: (
    command: ArtifactShareTarget,
  ) => Effect.Effect<readonly ArtifactShare[], ArtifactSharingFailure>;
  readonly removeShare: (
    command: RemoveArtifactShareCommand,
  ) => Effect.Effect<void, ArtifactSharingFailure>;
  readonly setShare: (
    command: SetArtifactShareCommand,
  ) => Effect.Effect<ArtifactShare, ArtifactSharingFailure>;
  readonly setShares: (
    command: SetArtifactSharesCommand,
  ) => Effect.Effect<readonly ArtifactShare[], ArtifactSharingFailure>;
}

/** Normalize an email for storage: trimmed, lowercase, one `@`, no spaces. */
export function normalizeShareEmail(
  value: string,
): Effect.Effect<string, InvalidArtifactShare> {
  const normalized = value.trim().toLocaleLowerCase("en-US");
  const at = normalized.indexOf("@");
  return normalized.length >= 3 && normalized.length <= maximumEmailLength &&
      at > 0 && at === normalized.lastIndexOf("@") &&
      at < normalized.length - 1 && !/\s/u.test(normalized)
    ? Effect.succeed(normalized)
    : Effect.fail(new InvalidArtifactShare({
      message: "A valid email address is required to share an artifact.",
    }));
}

/** Check a permission name coming from a protocol boundary. */
export function parseSharePermission(
  value: string,
): Effect.Effect<SharePermission, InvalidArtifactShare> {
  return value === sharePermissions.read || value === sharePermissions.comment ||
      value === sharePermissions.edit
    ? Effect.succeed(value)
    : Effect.fail(new InvalidArtifactShare({
      message: "A share permission is read, comment, or edit.",
    }));
}

/** Owns who an artifact is shared with and at which permission. */
export class ArtifactSharingService extends Context.Service<
  ArtifactSharingService,
  ArtifactSharingOperations
>()("artifact-server/application/ArtifactSharingService") {
  /** Construct sharing over deployment-neutral persistence. */
  static readonly layer = (
    dependencies: ArtifactSharingDependencies,
  ): Layer.Layer<
    ArtifactSharingService,
    never,
    AuthorizationService | InstallationAccessService | ProjectManagementService
  > =>
    Layer.effect(
      ArtifactSharingService,
      Effect.gen(function*() {
        return makeArtifactSharingService(
          dependencies,
          yield* AuthorizationService,
          yield* InstallationAccessService,
          yield* ProjectManagementService,
        );
      }),
    );
}

function makeArtifactSharingService(
  dependencies: ArtifactSharingDependencies,
  authorization: AuthorizationOperations,
  members: InstallationAccessService["Service"],
  projects: ProjectManagementService["Service"],
): ArtifactSharingOperations {
  const requireTarget = Effect.fn("ArtifactSharingService.requireTarget")(
    function*(command: ArtifactShareTarget) {
      yield* authorization.requireArtifactSharing(command.principal);
      // WHY: an artifact identifier is global, so it names its own project when none is given.
      const project = yield* projects.getProject({
        principal: command.principal,
        projectId: command.projectId ?? (yield* projects.locateArtifactProject({
          artifactId: command.artifactId,
          principal: command.principal,
        })),
      });
      const artifact = yield* dependencies.repository.findArtifact(
        project.id,
        command.artifactId,
      );
      if (artifact === null) {
        return yield* new ArtifactNotFound({message: "The artifact does not exist."});
      }
      return artifact;
    },
  );

  const listShares = Effect.fn("ArtifactSharingService.listShares")(
    function*(command: ArtifactShareTarget) {
      const artifact = yield* requireTarget(command);
      return yield* dependencies.repository.listArtifactShares(
        artifact.projectId,
        artifact.id,
      );
    },
  );

  const apply = Effect.fn("ArtifactSharingService.apply")(function*(
    artifact: ArtifactRecord,
    principal: Principal,
    grant: ShareGrant,
  ) {
    const email = yield* normalizeShareEmail(grant.email);
    // Sharing invites the address: the person appears in Settings and can sign in.
    yield* members.ensureGuestMember(email);
    return yield* dependencies.repository.upsertArtifactShare({
      artifactId: artifact.id,
      at: DateTime.formatIso(yield* dependencies.clock.now),
      createdByPrincipalId: principal.id,
      email,
      permission: grant.permission,
      projectId: artifact.projectId,
    });
  });

  const setShare = Effect.fn("ArtifactSharingService.setShare")(
    function*(command: SetArtifactShareCommand) {
      const artifact = yield* requireTarget(command);
      return yield* apply(artifact, command.principal, command);
    },
  );

  const setShares = Effect.fn("ArtifactSharingService.setShares")(
    function*(command: SetArtifactSharesCommand) {
      if (command.shares.length > maximumSharesPerArtifact) {
        return yield* new InvalidArtifactShare({
          message: `An artifact is shared with at most ${maximumSharesPerArtifact} people.`,
        });
      }
      const artifact = yield* requireTarget(command);
      const granted: ArtifactShare[] = [];
      for (const grant of command.shares) {
        granted.push(yield* apply(artifact, command.principal, grant));
      }
      return granted;
    },
  );

  const removeShare = Effect.fn("ArtifactSharingService.removeShare")(
    function*(command: RemoveArtifactShareCommand) {
      const artifact = yield* requireTarget(command);
      const email = yield* normalizeShareEmail(command.email);
      yield* dependencies.repository.deleteArtifactShare({
        artifactId: artifact.id,
        email,
        projectId: artifact.projectId,
      });
      // The removal must also stop pages already open in a browser tab.
      const member = yield* members.findMemberByEmailAddress(email);
      if (member !== null) {
        yield* dependencies.repository.revokeContentAccess({
          artifactId: artifact.id,
          principalId: member.id,
        });
      }
    },
  );

  const listShareCounts = Effect.fn("ArtifactSharingService.listShareCounts")(
    function*(principal: Principal) {
      yield* authorization.requireInstallationAdministration(principal);
      return yield* dependencies.repository.listShareCounts();
    },
  );

  return ArtifactSharingService.of({
    listShareCounts,
    listShares,
    removeShare,
    setShare,
    setShares,
  });
}
