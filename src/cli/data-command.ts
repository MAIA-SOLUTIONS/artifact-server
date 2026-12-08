import {readFile} from "node:fs/promises";

import {type Command, Option} from "commander";
import {Redacted} from "effect";
import {z} from "zod";

import {
  resolveCliServerConnection,
  type CliServerConnection,
  type CliServerConnectionOptions,
} from "./cli-server-connection.js";

const failureSchema = z.object({
  error: z.object({code: z.string(), message: z.string()}).loose(),
}).loose();

interface DataOptions extends CliServerConnectionOptions {
  readonly file?: string;
  readonly json?: string;
  readonly project?: string;
}

/** Options shared with the other authenticated commands. */
export interface DataCommandOptions {
  readonly defaultProfileDirectory: string;
}

/** Add `artifactserver data`, which reads and writes the values a page saves on the server. */
export function configureDataCommand(
  program: Command,
  commandOptions: DataCommandOptions,
): void {
  const data = program.command("data")
    .description(
      "Read and write the page data of one artifact: the choices and texts a page saves on the server.",
    );
  const connect = (command: Command): Command => command
    .option("--project <id>", "project of the artifact, when it should be checked")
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
    );

  connect(data.command("list"))
    .description("List every value saved for the artifact, with who saved it and when.")
    .argument("<artifact>", "artifact ID")
    .action(async (artifactId: string, options: DataOptions) => {
      await print(await call(options, "GET", artifactId, undefined, undefined));
    });

  connect(data.command("get"))
    .description("Read the value saved under one key.")
    .argument("<artifact>", "artifact ID")
    .argument("<key>", "page-data key")
    .action(async (artifactId: string, key: string, options: DataOptions) => {
      await print(await call(options, "GET", artifactId, key, undefined));
    });

  connect(data.command("set"))
    .description("Save a JSON value under one key, replacing what was there.")
    .argument("<artifact>", "artifact ID")
    .argument("<key>", "page-data key")
    .option("--json <value>", "the JSON value to save")
    .option("--file <path>", "a file holding the JSON value to save")
    .action(async (artifactId: string, key: string, options: DataOptions) => {
      const text = await jsonText(options);
      let value: unknown;
      try {
        value = JSON.parse(text);
      } catch (cause) {
        throw new Error("The value to save is not valid JSON.", {cause});
      }
      await print(await call(options, "PUT", artifactId, key, JSON.stringify({value})));
    });

  connect(data.command("delete"))
    .description("Remove one key; removing a key that is not there is not an error.")
    .argument("<artifact>", "artifact ID")
    .argument("<key>", "page-data key")
    .action(async (artifactId: string, key: string, options: DataOptions) => {
      await call(options, "DELETE", artifactId, key, undefined);
      console.log(JSON.stringify({artifactId, key, removed: true}, null, 2));
    });
}

async function jsonText(options: DataOptions): Promise<string> {
  if ((options.json === undefined) === (options.file === undefined)) {
    throw new Error("Give the value with exactly one of --json or --file.");
  }
  return options.json ?? await readFile(options.file ?? "", "utf8");
}

async function call(
  options: DataOptions,
  method: "DELETE" | "GET" | "PUT",
  artifactId: string,
  key: string | undefined,
  body: string | undefined,
): Promise<Response> {
  const connection = await resolveCliServerConnection(options, "history");
  const query = options.project === undefined
    ? ""
    : `?${new URLSearchParams({projectId: options.project}).toString()}`;
  const route = `/api/v1/artifacts/${encodeURIComponent(artifactId)}/data${
    key === undefined ? "" : `/${encodeURIComponent(key)}`
  }${query}`;
  const init: RequestInit = {method};
  if (body !== undefined) {
    init.body = body;
    init.headers = {"Content-Type": "application/json"};
  }
  return request(connection, route, init);
}

async function print(response: Response): Promise<void> {
  console.log(JSON.stringify(await response.json(), null, 2));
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
