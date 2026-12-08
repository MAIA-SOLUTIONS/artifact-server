import {spawn} from "node:child_process";
import {mkdtemp, rm, writeFile} from "node:fs/promises";
import {tmpdir} from "node:os";
import path from "node:path";

import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import {publishNew} from "../support/publishing.js";
import {
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const repositoryRoot = path.resolve(import.meta.dirname, "../..");
const cliExecutable = path.join(repositoryRoot, "node_modules/.bin/tsx");
const cliEntrypoint = path.join(repositoryRoot, "src/cli/main.ts");
const entrySchema = z.object({
  entry: z.object({key: z.string(), revision: z.number(), value: z.unknown()}).loose(),
}).loose();
const listSchema = z.object({
  entries: z.array(z.object({key: z.string(), value: z.unknown()}).loose()),
}).loose();

interface ProcessResult {
  readonly exitCode: number;
  readonly stderr: string;
  readonly stdout: string;
}

describe("artifactserver data", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let artifactId: string;
  let scratch: string;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation);
    scratch = await mkdtemp(path.join(tmpdir(), "artifact-server-data-cli-"));
    artifactId = (await publishNew(server, installation, {
      accessSetting: "account_required",
      content: "<!doctype html><title>CLI data</title>",
      idempotencyKey: "data-cli-fixture-publish-0001",
      name: "CLI data",
    })).body.artifact.id;
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
    await rm(scratch, {force: true, recursive: true});
  });

  test("lists, reads, saves from --json or --file, and removes values", async () => {
    expect.hasAssertions();
    const set = await runDataCli(["set", artifactId, "choix", "--json", "{\"a\":[1,2]}"]);
    expect(set.exitCode).toBe(0);
    expect(entrySchema.parse(JSON.parse(set.stdout)).entry).toMatchObject({
      key: "choix",
      revision: 1,
      value: {a: [1, 2]},
    });
    const file = path.join(scratch, "valeur.json");
    await writeFile(file, "\"depuis un fichier\"");
    expect((await runDataCli(["set", artifactId, "texte", "--file", file])).exitCode).toBe(0);

    const listed = await runDataCli(["list", artifactId]);
    expect(listSchema.parse(JSON.parse(listed.stdout)).entries.map(({key, value}) => [key, value]))
      .toEqual([["choix", {a: [1, 2]}], ["texte", "depuis un fichier"]]);
    const one = await runDataCli(["get", artifactId, "texte"]);
    expect(entrySchema.parse(JSON.parse(one.stdout)).entry.value).toBe("depuis un fichier");

    const removed = await runDataCli(["delete", artifactId, "choix"]);
    expect(removed.exitCode).toBe(0);
    const missing = await runDataCli(["get", artifactId, "choix"]);
    expect(missing.exitCode).toBe(1);
    expect(missing.stderr).toContain("ARTIFACT_DATA_NOT_FOUND");
  }, 60_000);

  test("refuses a value that is not JSON or not given exactly once, before any request", async () => {
    expect.hasAssertions();
    const notJson = await runDataCli(["set", artifactId, "k", "--json", "{pas du json"]);
    expect(notJson.exitCode).toBe(1);
    expect(notJson.stderr).toContain("not valid JSON");
    const neither = await runDataCli(["set", artifactId, "k"]);
    expect(neither.exitCode).toBe(1);
    expect(neither.stderr).toContain("exactly one of --json or --file");
  }, 60_000);

  function runDataCli(commandArguments: readonly string[]): Promise<ProcessResult> {
    return new Promise((resolve, reject) => {
      const environment = {...process.env};
      environment["ARTIFACT_SERVER_API_TOKEN"] = installation.apiToken;
      environment["ARTIFACT_SERVER_URL"] = server.baseUrl;
      const child = spawn(
        cliExecutable,
        [cliEntrypoint, "data", ...commandArguments],
        {cwd: repositoryRoot, env: environment, stdio: ["ignore", "pipe", "pipe"]},
      );
      const stdout: Uint8Array[] = [];
      const stderr: Uint8Array[] = [];
      child.stdout.on("data", (chunk: Buffer) => stdout.push(chunk));
      child.stderr.on("data", (chunk: Buffer) => stderr.push(chunk));
      child.on("error", reject);
      child.on("close", (exitCode) => {
        resolve({
          exitCode: exitCode ?? -1,
          stderr: Buffer.concat(stderr).toString("utf8"),
          stdout: Buffer.concat(stdout).toString("utf8"),
        });
      });
    });
  }
});
