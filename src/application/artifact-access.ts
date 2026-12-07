import {Context, Effect, Layer} from "effect";

import {
  ArtifactNotFound,
  type ArtifactRepositoryFailure,
  AuthorizationDenied,
} from "../core/errors.js";
import {isGuestPrincipal, type Principal} from "../core/identity.js";
import {
  type ArtifactRecord,
  type ArtifactShare,
  type SharePermission,
  sharePermissionRank,
} from "../core/model.js";
import type {ArtifactShareScope} from "../core/ports.js";

/** What an operation needs from the share of a guest: see, comment, or publish. */
export type ArtifactAccessLevel = SharePermission;

/** Persistence required to decide what a guest may do on one artifact. */
export interface ArtifactAccessRepository {
  readonly findArtifactShare: (
    artifactId: string,
    email: string,
  ) => Effect.Effect<ArtifactShare | null, ArtifactRepositoryFailure>;
  readonly hasEditShare: (
    email: string,
  ) => Effect.Effect<boolean, ArtifactRepositoryFailure>;
}

/** Per-artifact access policy for guests; every other principal passes through. */
export interface ArtifactAccessOperations {
  /**
   * Allow a guest only when a share of their email reaches `level`. A guest
   * without any share gets the same answer as for a missing artifact.
   */
  readonly requireArtifactAccess: (
    principal: Principal,
    artifact: Pick<ArtifactRecord, "id">,
    level: ArtifactAccessLevel,
  ) => Effect.Effect<
    void,
    ArtifactNotFound | AuthorizationDenied | ArtifactRepositoryFailure
  >;
  /**
   * The permission a guest holds on an artifact, or null for everyone else,
   * so a screen can offer only what the share allows.
   */
  readonly viewerPermission: (
    principal: Principal,
    artifact: Pick<ArtifactRecord, "id">,
  ) => Effect.Effect<
    SharePermission | null,
    ArtifactNotFound | ArtifactRepositoryFailure
  >;
  /** A guest may prepare uploads only while they can edit at least one artifact. */
  readonly requirePublicationPreparation: (
    principal: Principal,
  ) => Effect.Effect<void, AuthorizationDenied | ArtifactRepositoryFailure>;
  /** Which artifacts a principal may list. */
  readonly shareScope: (principal: Principal) => ArtifactShareScope;
}

/** Decides, per artifact, what a guest may read, comment on, or publish. */
export class ArtifactAccessService extends Context.Service<
  ArtifactAccessService,
  ArtifactAccessOperations
>()("artifact-server/application/ArtifactAccessService") {
  /** Construct the policy over the share lookup of one installation. */
  static readonly layer = (
    repository: ArtifactAccessRepository,
  ): Layer.Layer<ArtifactAccessService> =>
    Layer.succeed(
      ArtifactAccessService,
      makeArtifactAccessService(repository),
    );
}

function shareScope(principal: Principal): ArtifactShareScope {
  return isGuestPrincipal(principal)
    // WHY: a guest without an email can match no share, so the empty email lists nothing.
    ? {email: principal.email ?? "", kind: "shared_with"}
    : {kind: "all"};
}

function makeArtifactAccessService(
  repository: ArtifactAccessRepository,
): ArtifactAccessOperations {
  const requireArtifactAccess = Effect.fn(
    "ArtifactAccessService.requireArtifactAccess",
  )(function*(
    principal: Principal,
    artifact: Pick<ArtifactRecord, "id">,
    level: ArtifactAccessLevel,
  ) {
    if (!isGuestPrincipal(principal)) return;
    const share = principal.email === undefined
      ? null
      : yield* repository.findArtifactShare(artifact.id, principal.email);
    if (share === null) {
      yield* new ArtifactNotFound({message: "The artifact does not exist."});
      return;
    }
    if (sharePermissionRank[share.permission] < sharePermissionRank[level]) {
      yield* new AuthorizationDenied({
        message: "This artifact is shared with you without that permission.",
      });
    }
  });

  const viewerPermission = Effect.fn("ArtifactAccessService.viewerPermission")(
    function*(principal: Principal, artifact: Pick<ArtifactRecord, "id">) {
      if (!isGuestPrincipal(principal)) return null;
      const share = principal.email === undefined
        ? null
        : yield* repository.findArtifactShare(artifact.id, principal.email);
      if (share === null) {
        return yield* new ArtifactNotFound({message: "The artifact does not exist."});
      }
      return share.permission;
    },
  );

  const requirePublicationPreparation = Effect.fn(
    "ArtifactAccessService.requirePublicationPreparation",
  )(function*(principal: Principal) {
    if (!isGuestPrincipal(principal)) return;
    const mayEdit = principal.email === undefined
      ? false
      : yield* repository.hasEditShare(principal.email);
    if (!mayEdit) {
      yield* new AuthorizationDenied({
        message: "No artifact is shared with you for editing.",
      });
    }
  });

  return ArtifactAccessService.of({
    requireArtifactAccess,
    requirePublicationPreparation,
    shareScope,
    viewerPermission,
  });
}
