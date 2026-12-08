import {type Command, Option} from "commander";
import {Redacted} from "effect";
import {z} from "zod";

import {
  resolveCliServerConnection,
  type CliServerConnection,
  type CliServerConnectionOptions,
} from "./cli-server-connection.js";

const artifactDetailsSchema = z.object({
  artifact: z.object({currentVersionId: z.string().min(1)}).loose(),
}).loose();
const failureSchema = z.object({
  error: z.object({code: z.string(), message: z.string()}).loose(),
}).loose();

interface MoveOptions extends CliServerConnectionOptions {
  readonly expectedVersion?: string;
  readonly fromProject?: string;
  readonly project: string;
}

/** Options shared with the other authenticated commands. */
export interface MoveCommandOptions {
  readonly defaultProfileDirectory: string;
}

/** Add `artifactserver move`, which files one artifact under another project. */
export function configureMoveCommand(
  program: Command,
  commandOptions: MoveCommandOptions,
): void {
  program.command("move")
    .description(
      "Move one artifact, with its versions, comments and shares, to another project.",
    )
    .argument("<artifact>", "artifact ID")
    .requiredOption("--project <id>", "destination project ID")
    .option("--expected-version <id>", "current version ID the move is based on")
    .option(
      "--from-project <id>",
      "project that holds the artifact now; its current version is read when --expected-version is omitted",
    )
    .addOption(
      new Option("--server <origin>", "Artifact Server origin")
        .env("ARTIFACT_SERVER_URL"),
    )
    .addOption(
      new Option("--data <directory>", "local Artifact Server data directory")
        .default(".artifact-server"),
    )
    .addOption(
      new Option("--token-file <path>", "file containing an Artifact Server API token"),
    )
    .addOption(new Option("--profile <name>", "saved Artifact Server profile"))
    .addOption(
      new Option("--profile-data <directory>", "user-local CLI profile directory")
        .default(commandOptions.defaultProfileDirectory)
        .env("ARTIFACT_SERVER_HOME"),
    )
    .action(async (artifactId: string, options: MoveOptions) => {
      const connection = await resolveCliServerConnection(options, "history");
      const expectedVersion = options.expectedVersion
        ?? await readCurrentVersion(connection, artifactId, options.fromProject);
      const response = await request(
        connection,
        `/api/v1/artifacts/${encodeURIComponent(artifactId)}/move`,
        {
          body: JSON.stringify({
            expectedCurrentVersionId: expectedVersion,
            projectId: options.project,
          }),
          headers: {"Content-Type": "application/json"},
          method: "POST",
        },
      );
      console.log(JSON.stringify(await response.json(), null, 2));
    });
}

async function readCurrentVersion(
  connection: CliServerConnection,
  artifactId: string,
  fromProject: string | undefined,
): Promise<string> {
  if (fromProject === undefined) {
    throw new Error("Give --expected-version, or --from-project to read the current version.");
  }
  const query = new URLSearchParams({projectId: fromProject});
  const response = await request(
    connection,
    `/api/v1/artifacts/${encodeURIComponent(artifactId)}?${query.toString()}`,
    {method: "GET"},
  );
  return artifactDetailsSchema.parse(await response.json()).artifact.currentVersionId;
}

async function request(
  connection: CliServerConnection,
  route: string,
  init: RequestInit,
): Promise<Response> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("Authorization", `Bearer ${Redacted.value(connection.apiToken)}`);
  const response = await fetch(new URL(route, connection.origin), {
    ...init,
    headers,
    redirect: "error",
    signal: AbortSignal.timeout(30_000),
  });
  if (!response.ok) {
    const failure = failureSchema.safeParse(await response.json().catch(() => null));
    throw new Error(
      failure.success
        ? `${failure.data.error.code}: ${failure.data.error.message}`
        : `Artifact Server returned HTTP ${response.status}.`,
    );
  }
  return response;
}
