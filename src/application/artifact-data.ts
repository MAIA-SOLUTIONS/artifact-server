import {Context, DateTime, Effect, Layer} from "effect";

import {
  ArtifactDataLimitExceeded,
  ArtifactDataNotFound,
  ArtifactNotFound,
  type ArtifactRepositoryFailure,
  type AuthorizationDenied,
  InvalidArtifactData,
} from "../core/errors.js";
import type {Principal} from "../core/identity.js";
import type {
  ArtifactDataRecord,
  ArtifactRecord,
  JsonValue,
} from "../core/model.js";
import type {DeleteArtifactData, UpsertArtifactData} from "../core/ports.js";
import {
  maximumArtifactDataKeyCharacters,
  maximumArtifactDataKeys,
  maximumArtifactDataValueBytes,
} from "../core/publishing-limits.js";
import type {ApplicationClock} from "./application-clock.js";
import {
  type ArtifactAccessLevel,
  type ArtifactAccessOperations,
  ArtifactAccessService,
} from "./artifact-access.js";
import {
  type AuthorizationOperations,
  AuthorizationService,
} from "./authorization.js";
import {
  type ProjectManagementFailure,
  ProjectManagementService,
} from "./project-management.js";

/** Persistence required to keep the data a page saves on the server. */
export interface ArtifactDataRepository {
  readonly deleteArtifactData: (
    command: DeleteArtifactData,
  ) => Effect.Effect<
    boolean,
    ArtifactDataLimitExceeded | ArtifactRepositoryFailure
  >;
  readonly findArtifact: (
    projectId: string,
    artifactId: string,
  ) => Effect.Effect<ArtifactRecord | null, ArtifactRepositoryFailure>;
  readonly findArtifactData: (
    artifactId: string,
    key: string,
  ) => Effect.Effect<ArtifactDataRecord | null, ArtifactRepositoryFailure>;
  readonly listArtifactData: (
    artifactId: string,
  ) => Effect.Effect<readonly ArtifactDataRecord[], ArtifactRepositoryFailure>;
  readonly upsertArtifactData: (
    command: UpsertArtifactData,
  ) => Effect.Effect<
    ArtifactDataRecord,
    ArtifactDataLimitExceeded | ArtifactRepositoryFailure
  >;
}

/** Dependencies used to construct page data. */
export interface ArtifactDataDependencies {
  readonly clock: ApplicationClock;
  /** One new unique key per write, for the action journal. */
  readonly newActionKey: () => string;
  readonly repository: ArtifactDataRepository;
}

/** Expected failures produced by page data. */
export type ArtifactDataFailure =
  | ArtifactDataLimitExceeded
  | ArtifactDataNotFound
  | ArtifactNotFound
  | ArtifactRepositoryFailure
  | AuthorizationDenied
  | InvalidArtifactData
  | ProjectManagementFailure;

/** The page, the caller and, optionally, the project a page-data call names. */
export interface ArtifactDataTarget {
  readonly artifactId: string;
  readonly principal: Principal;
  readonly projectId: string | null;
}

/** Input for reading or removing one key. */
export interface ArtifactDataKeyCommand extends ArtifactDataTarget {
  readonly key: string;
}

/** Input for saving one JSON value under a key. */
export interface SetArtifactDataCommand extends ArtifactDataKeyCommand {
  readonly value: JsonValue;
}

interface ArtifactDataOperations {
  readonly get: (
    command: ArtifactDataKeyCommand,
  ) => Effect.Effect<ArtifactDataRecord, ArtifactDataFailure>;
  readonly list: (
    command: ArtifactDataTarget,
  ) => Effect.Effect<readonly ArtifactDataRecord[], ArtifactDataFailure>;
  /** Report whether the key existed; removing a missing key is not an error. */
  readonly remove: (
    command: ArtifactDataKeyCommand,
  ) => Effect.Effect<boolean, ArtifactDataFailure>;
  readonly set: (
    command: SetArtifactDataCommand,
  ) => Effect.Effect<ArtifactDataRecord, ArtifactDataFailure>;
}

const keyPattern = /^[A-Za-z0-9_][A-Za-z0-9_.:@~-]*$/u;

/** Check a page-data key coming from a protocol boundary. */
export function parseArtifactDataKey(
  value: string,
): Effect.Effect<string, InvalidArtifactData> {
  return value.length >= 1 &&
      value.length <= maximumArtifactDataKeyCharacters &&
      keyPattern.test(value)
    ? Effect.succeed(value)
    : Effect.fail(new InvalidArtifactData({
      message:
        `A page-data key has 1 to ${maximumArtifactDataKeyCharacters} characters: letters, digits, and _ . : @ ~ -, starting with a letter, a digit, or _.`,
    }));
}

/** Serialize a JSON value for storage, refusing what JSON cannot carry or what is too big. */
export function serializeArtifactDataValue(
  value: JsonValue,
): Effect.Effect<string, ArtifactDataLimitExceeded | InvalidArtifactData> {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) {
    return Effect.fail(new InvalidArtifactData({
      message: "A page-data value must be valid JSON.",
    }));
  }
  return Buffer.byteLength(serialized, "utf8") <= maximumArtifactDataValueBytes
    ? Effect.succeed(serialized)
    : Effect.fail(new ArtifactDataLimitExceeded({
      message:
        `A page-data value is at most ${maximumArtifactDataValueBytes} bytes of JSON.`,
    }));
}

/** Owns the JSON values a page keeps on the server, tied to the artifact. */
export class ArtifactDataService extends Context.Service<
  ArtifactDataService,
  ArtifactDataOperations
>()("artifact-server/application/ArtifactDataService") {
  /** Construct page data over deployment-neutral persistence. */
  static readonly layer = (
    dependencies: ArtifactDataDependencies,
  ): Layer.Layer<
    ArtifactDataService,
    never,
    ArtifactAccessService | AuthorizationService | ProjectManagementService
  > =>
    Layer.effect(
      ArtifactDataService,
      Effect.gen(function*() {
        return makeArtifactDataService(
          dependencies,
          yield* AuthorizationService,
          yield* ProjectManagementService,
          yield* ArtifactAccessService,
        );
      }),
    );
}

function makeArtifactDataService(
  dependencies: ArtifactDataDependencies,
  authorization: AuthorizationOperations,
  projects: ProjectManagementService["Service"],
  access: ArtifactAccessOperations,
): ArtifactDataOperations {
  const requireArtifact = Effect.fn("ArtifactDataService.requireArtifact")(
    function*(
      command: ArtifactDataTarget,
      write: boolean,
      level: ArtifactAccessLevel,
    ) {
      // WHY: an artifact identifier is global, so it names its own project when none is given.
      const projectId = command.projectId ?? (yield* projects.locateArtifactProject({
        artifactId: command.artifactId,
        principal: command.principal,
      }));
      // WHY: an archived project accepts no new work, so only reads reach it.
      const project = write
        ? yield* projects.resolveActiveProject({
          principal: command.principal,
          projectId,
        })
        : yield* projects.getProject({principal: command.principal, projectId});
      const artifact = yield* dependencies.repository.findArtifact(
        project.id,
        command.artifactId,
      );
      if (artifact === null) {
        return yield* new ArtifactNotFound({message: "The artifact does not exist."});
      }
      yield* access.requireArtifactAccess(command.principal, artifact, level);
      return artifact;
    },
  );

  const list = Effect.fn("ArtifactDataService.list")(
    function*(command: ArtifactDataTarget) {
      yield* authorization.requireArtifactRead(command.principal);
      const artifact = yield* requireArtifact(command, false, "read");
      return yield* dependencies.repository.listArtifactData(artifact.id);
    },
  );

  const get = Effect.fn("ArtifactDataService.get")(
    function*(command: ArtifactDataKeyCommand) {
      const key = yield* parseArtifactDataKey(command.key);
      yield* authorization.requireArtifactRead(command.principal);
      const artifact = yield* requireArtifact(command, false, "read");
      const record = yield* dependencies.repository.findArtifactData(
        artifact.id,
        key,
      );
      if (record === null) {
        return yield* new ArtifactDataNotFound({
          message: "No page data is saved under this key.",
        });
      }
      return record;
    },
  );

  const set = Effect.fn("ArtifactDataService.set")(
    function*(command: SetArtifactDataCommand) {
      const key = yield* parseArtifactDataKey(command.key);
      const valueJson = yield* serializeArtifactDataValue(command.value);
      yield* authorization.requireArtifactDataWrite(command.principal);
      // WHY: page data follows the share, so a write takes at least the right to comment.
      const artifact = yield* requireArtifact(command, true, "comment");
      return yield* dependencies.repository.upsertArtifactData({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        idempotencyKey: dependencies.newActionKey(),
        key,
        maximumKeys: maximumArtifactDataKeys,
        principalId: command.principal.id,
        principalName: command.principal.displayName,
        projectId: artifact.projectId,
        updatedAt: DateTime.formatIso(yield* dependencies.clock.now),
        valueJson,
      });
    },
  );

  const remove = Effect.fn("ArtifactDataService.remove")(
    function*(command: ArtifactDataKeyCommand) {
      const key = yield* parseArtifactDataKey(command.key);
      yield* authorization.requireArtifactDataWrite(command.principal);
      const artifact = yield* requireArtifact(command, true, "comment");
      return yield* dependencies.repository.deleteArtifactData({
        artifactId: artifact.id,
        authorizedByPrincipalId: command.principal.authorizedByPrincipalId,
        idempotencyKey: dependencies.newActionKey(),
        key,
        principalId: command.principal.id,
        projectId: artifact.projectId,
        removedAt: DateTime.formatIso(yield* dependencies.clock.now),
      });
    },
  );

  return ArtifactDataService.of({get, list, remove, set});
}
