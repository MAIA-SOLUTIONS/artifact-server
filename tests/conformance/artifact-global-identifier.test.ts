import {Effect, Redacted} from "effect";
import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import type {BearerCredentialVerifier} from
  "../../src/application/authentication.js";
import {AuthenticationRequired} from "../../src/core/errors.js";
import type {Principal} from "../../src/core/identity.js";
import {publishNew, type PublishResponse} from "../support/publishing.js";
import {
  apiHeaders,
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const guestCredential = "global-id-guest-credential";
const guestEmail = "greg@example.test";
const verifier: BearerCredentialVerifier = {
  verify: (credential) =>
    Redacted.value(credential) === guestCredential
      ? Effect.succeed({
        authorizedByPrincipalId: null,
        capabilities: [],
        displayName: "Greg",
        email: guestEmail,
        id: "member_greg",
        installationId: "local",
        kind: "human",
        membershipRole: "guest",
      } satisfies Principal)
      : Effect.fail(new AuthenticationRequired({message: "Unknown test credential."})),
};

function requireStatus(response: Response, expected: number): void {
  if (response.status !== expected) {
    throw new Error(`Expected HTTP ${expected} but received ${response.status}.`);
  }
}

const errorSchema = z.object({error: z.object({code: z.string()}).loose()});
const projectResponseSchema = z.object({project: z.object({id: z.string()}).loose()});

describe("an artifact identifier names its own project", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let moved: PublishResponse;
  let stayed: PublishResponse;
  let projectId: string;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation, {externalApiBearerVerifier: verifier});
    moved = (await publishNew(server, installation, {
      accessSetting: "account_required",
      content: "<!doctype html><p>Page deplacee</p>",
      idempotencyKey: "global-id-publish-0000001",
      name: "Moved page",
    })).body;
    stayed = (await publishNew(server, installation, {
      accessSetting: "account_required",
      content: "<!doctype html><p>Page restee</p>",
      idempotencyKey: "global-id-publish-0000002",
      name: "Stayed page",
    })).body;
    const created = await send("/api/v1/projects", "POST", installation.apiToken, {name: "Maia"});
    requireStatus(created, 201);
    projectId = projectResponseSchema.parse(await created.json()).project.id;
    const move = await send(
      `/api/v1/artifacts/${moved.artifact.id}/move`,
      "POST",
      installation.apiToken,
      {expectedCurrentVersionId: moved.version.id, projectId},
    );
    requireStatus(move, 200);
    const shared = await send(
      `/api/v1/artifacts/${moved.artifact.id}/shares`,
      "PUT",
      installation.apiToken,
      {email: guestEmail, permission: "comment"},
    );
    requireStatus(shared, 200);
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("reads and comments find the page without a project, in either project", async () => {
    expect.hasAssertions();
    await expectFoundWithoutProject(moved, projectId);
    await expectFoundWithoutProject(stayed, stayed.artifact.projectId);

    const created = await send(
      `/api/v1/artifacts/${moved.artifact.id}/versions/${moved.version.id}/comments`,
      "POST",
      installation.apiToken,
      {body: "Sans projet", path: "index.html"},
    );
    expect(created.status).toBe(201);
    const listed = z.object({items: z.array(z.object({projectId: z.string()}).loose())}).parse(
      await (await get(installation.apiToken, `/api/v1/artifacts/${moved.artifact.id}/comments`)).json(),
    );
    expect(listed.items).toEqual([expect.objectContaining({projectId})]);

    const session = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${moved.artifact.id}/content-sessions`,
      {headers: {Authorization: `Bearer ${installation.apiToken}`}, method: "POST"},
    );
    expect(session.status).toBe(201);
  });

  test("a project that is not the page's project is still refused, and listing still needs a project", async () => {
    expect.hasAssertions();
    const wrong = await get(
      installation.apiToken,
      `/api/v1/artifacts/${moved.artifact.id}?projectId=${stayed.artifact.projectId}`,
    );
    expect(wrong.status).toBe(404);
    const right = await get(
      installation.apiToken,
      `/api/v1/artifacts/${moved.artifact.id}?projectId=${projectId}`,
    );
    expect(right.status).toBe(200);

    const listing = await get(installation.apiToken, "/api/v1/artifacts");
    expect(listing.status).toBe(409);
    expect(errorSchema.parse(await listing.json()).error.code).toBe("PROJECT_SELECTION_REQUIRED");
  });

  test("a page the caller cannot see answers exactly like a page that does not exist", async () => {
    expect.hasAssertions();
    const missing = await get(guestCredential, "/api/v1/artifacts/art_missing");
    const hidden = await get(guestCredential, `/api/v1/artifacts/${stayed.artifact.id}`);
    expect(missing.status).toBe(404);
    expect(hidden.status).toBe(404);
    expect(await hidden.json()).toEqual(await missing.json());
    expect((await get(guestCredential, `/api/v1/artifacts/${stayed.artifact.id}/comments`)).status)
      .toBe(404);

    const shared = await get(guestCredential, `/api/v1/artifacts/${moved.artifact.id}`);
    expect(shared.status).toBe(200);
    expect((await get(guestCredential, `/api/v1/artifacts/${moved.artifact.id}/comments`)).status)
      .toBe(200);
    expect((await get(installation.apiToken, "/api/v1/artifacts/art_missing")).status).toBe(404);
  });

  async function expectFoundWithoutProject(
    page: PublishResponse,
    expectedProject: string,
  ): Promise<void> {
    const details = await get(installation.apiToken, `/api/v1/artifacts/${page.artifact.id}`);
    expect(details.status).toBe(200);
    expect(z.object({artifact: z.object({projectId: z.string()}).loose()}).parse(
      await details.json(),
    ).artifact.projectId).toBe(expectedProject);
    const comments = await get(installation.apiToken, `/api/v1/artifacts/${page.artifact.id}/comments`);
    expect(comments.status).toBe(200);
    const versions = await get(installation.apiToken, `/api/v1/artifacts/${page.artifact.id}/versions`);
    expect(versions.status).toBe(200);
  }

  function get(credential: string, pathname: string): Promise<Response> {
    return fetch(`${server.baseUrl}${pathname}`, {
      headers: {Authorization: `Bearer ${credential}`},
    });
  }

  function send(
    pathname: string,
    method: string,
    credential: string,
    body: Readonly<Record<string, string>>,
  ): Promise<Response> {
    return fetch(`${server.baseUrl}${pathname}`, {
      body: JSON.stringify(body),
      headers: apiHeaders(
        {...installation, apiToken: credential},
        `global-id-${method}-${pathname.length}-0001`,
      ),
      method,
    });
  }
});
