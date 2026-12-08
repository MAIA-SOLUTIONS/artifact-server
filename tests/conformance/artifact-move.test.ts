import {DatabaseSync} from "node:sqlite";
import path from "node:path";

import {Effect, Redacted} from "effect";
import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import type {BearerCredentialVerifier} from
  "../../src/application/authentication.js";
import {AuthenticationRequired} from "../../src/core/errors.js";
import type {Principal} from "../../src/core/identity.js";
import {ApiClient} from "../support/agent-dispatch.js";
import {publishNew, publishVersion, type PublishResponse} from "../support/publishing.js";
import {
  apiHeaders,
  createTestInstallation,
  fetchVersion,
  issueLocalBrowserLogin,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const defaultProjectId = "prj_default";
const guestCredential = "move-guest-greg-credential";
const createOnlyCredential = "move-key-create-only";
const manageCredential = "move-key-manage-any";
const guestEmail = "greg@example.test";

const servicePrincipal = (
  id: string,
  capabilities: Principal["capabilities"],
): Principal => ({
  authorizedByPrincipalId: "owner",
  capabilities,
  displayName: id,
  id,
  installationId: "local",
  kind: "service",
  membershipRole: "member",
});
const principals: ReadonlyMap<string, Principal> = new Map([
  [guestCredential, {
    authorizedByPrincipalId: null,
    capabilities: [],
    displayName: "Greg",
    email: guestEmail,
    id: "member_greg",
    installationId: "local",
    kind: "human",
    membershipRole: "guest",
  } satisfies Principal],
  [createOnlyCredential, servicePrincipal("service:create-only", [
    "artifact:create",
    "artifact:read",
  ])],
  [manageCredential, servicePrincipal("service:manage", [
    "artifact:manage:any",
    "artifact:read",
  ])],
]);
const verifier: BearerCredentialVerifier = {
  verify: (credential) => {
    const principal = principals.get(Redacted.value(credential));
    return principal === undefined
      ? Effect.fail(new AuthenticationRequired({message: "Unknown test credential."}))
      : Effect.succeed(principal);
  },
};

function compareText(left: string, right: string): number {
  return left.localeCompare(right);
}

const projectResponseSchema = z.object({project: z.object({id: z.string()}).loose()});
const stateSchema = z.object({
  artifact: z.object({
    currentVersionId: z.string(),
    id: z.string(),
    projectId: z.string(),
    tags: z.array(z.string()),
  }).loose(),
  links: z.object({
    artifact: z.url(),
    latestReview: z.url(),
    review: z.url(),
    version: z.url(),
  }),
  replayed: z.boolean(),
  version: z.object({id: z.string(), projectId: z.string()}).loose(),
});
const errorSchema = z.object({error: z.object({code: z.string()}).loose()});

describe("moving an artifact to another project", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let projectId: string;
  let first: PublishResponse;
  let second: PublishResponse;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation, {externalApiBearerVerifier: verifier});
    first = (await publishNew(server, installation, {
      accessSetting: "account_required",
      content: "<!doctype html><title>one</title><p>Private first</p>",
      idempotencyKey: "move-fixture-publish-0001",
      name: "Page to move",
      tags: ["rapport"],
    })).body;
    second = (await publishVersion(server, installation, {
      artifactId: first.artifact.id,
      content: "<!doctype html><title>two</title><p>Private second</p>",
      expectedCurrentVersionId: first.version.id,
      idempotencyKey: "move-fixture-publish-0002",
      projectId: defaultProjectId,
    })).body;
    // WHY: with a single project the upload plan needs no project; the second project is created last.
    projectId = await createProject("Maia");
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("the page keeps its identifier, versions, comments, shares, tags and content links", async () => {
    expect.hasAssertions();
    const comment = await send(
      `/api/v1/artifacts/${first.artifact.id}/versions/${first.version.id}/comments?projectId=${defaultProjectId}`,
      "POST",
      installation.apiToken,
      {body: "Un commentaire avant le déplacement"},
      "move-fixture-comment-0001",
    );
    expect(comment.status).toBe(201);
    const shared = await send(
      `/api/v1/artifacts/${first.artifact.id}/shares?projectId=${defaultProjectId}`,
      "PUT",
      installation.apiToken,
      {email: guestEmail, permission: "comment"},
    );
    expect(shared.status).toBe(200);
    const issued = z.object({bootstrapUrl: z.url()}).parse(await (await fetch(
      `${server.baseUrl}/api/v1/artifacts/${first.artifact.id}/content-sessions?projectId=${defaultProjectId}`,
      {headers: {Authorization: `Bearer ${installation.apiToken}`}, method: "POST"},
    )).json());
    const exchange = await fetchVersion(server, issued.bootstrapUrl);
    expect(exchange.status).toBe(200);
    const cookie = exchange.headers.get("set-cookie")?.split(";", 1)[0] ?? "";

    const moved = await move(installation.apiToken, first.artifact.id, projectId, second.version.id);
    expect(moved.status).toBe(200);
    const state = stateSchema.parse(await moved.json());
    expect(state).toMatchObject({
      artifact: {currentVersionId: second.version.id, id: first.artifact.id, projectId, tags: ["rapport"]},
      replayed: false,
      version: {id: second.version.id, projectId},
    });
    expect(Object.fromEntries(new URL(state.links.latestReview).searchParams)).toEqual({
      artifact: first.artifact.id,
      project: projectId,
      view: "focus",
    });
    expect(new URL(state.links.review).searchParams.get("version")).toBe(second.version.id);

    expect((await get(`/api/v1/artifacts/${first.artifact.id}?projectId=${defaultProjectId}`)).status)
      .toBe(404);
    const details = await get(`/api/v1/artifacts/${first.artifact.id}?projectId=${projectId}`);
    expect(details.status).toBe(200);
    expect(z.object({links: z.object({latestReview: z.url()})}).loose()
      .parse(await details.json()).links.latestReview).toBe(state.links.latestReview);

    const versions = z.object({versions: z.array(z.object({
      version: z.object({id: z.string(), projectId: z.string()}).loose(),
    }).loose())})
      .parse(await (await get(
        `/api/v1/artifacts/${first.artifact.id}/versions?projectId=${projectId}`,
      )).json());
    expect(versions.versions.map(({version}) => `${version.id}@${version.projectId}`).toSorted(compareText))
      .toEqual([`${first.version.id}@${projectId}`, `${second.version.id}@${projectId}`].toSorted(compareText));

    const threads = z.object({items: z.array(z.object({projectId: z.string(), versionId: z.string()}).loose())})
      .parse(await (await get(
        `/api/v1/artifacts/${first.artifact.id}/comments?projectId=${projectId}`,
      )).json());
    expect(threads.items).toEqual([
      expect.objectContaining({projectId, versionId: first.version.id}),
    ]);

    const shares = z.object({shares: z.array(z.object({email: z.string(), permission: z.string()}).loose())})
      .parse(await (await get(
        `/api/v1/artifacts/${first.artifact.id}/shares?projectId=${projectId}`,
      )).json());
    expect(shares.shares).toEqual([
      expect.objectContaining({email: guestEmail, permission: "comment"}),
    ]);

    const stillServed = await fetchVersion(server, second.links.version, "GET", {Cookie: cookie});
    expect(stillServed.status).toBe(200);
    expect(await stillServed.text()).toContain("Private second");

    const actions = z.object({actions: z.array(z.object({action: z.string(), projectId: z.string().optional()}).loose())})
      .parse(await (await get(
        `/api/v1/artifacts/${first.artifact.id}/actions?projectId=${projectId}`,
      )).json());
    expect(actions.actions.map((action) => action.action)).toContain("move");
    expect(actions.actions.map((action) => action.action)).toContain("publish");

    const third = await publishVersion(server, installation, {
      artifactId: first.artifact.id,
      content: "<!doctype html><p>Private third</p>",
      expectedCurrentVersionId: second.version.id,
      idempotencyKey: "move-fixture-publish-0003",
      projectId,
    });
    expect(third.body.version).toMatchObject({number: 3, projectId});
  });

  test("a public page keeps its stable link and content address after the move", async () => {
    expect.hasAssertions();
    const publicPage = (await publishNew(server, installation, {
      accessSetting: "public_link",
      projectId: defaultProjectId,
      content: "<!doctype html><p>Public page</p>",
      idempotencyKey: "move-fixture-public-0001",
      name: "Public page",
    })).body;
    const moved = await move(installation.apiToken, publicPage.artifact.id, projectId, publicPage.version.id);
    expect(moved.status).toBe(200);
    const stable = await fetch(publicPage.links.artifact, {redirect: "manual"});
    expect(stable.status).toBe(302);
    expect(stable.headers.get("location")).toBe(publicPage.links.version);
    expect((await fetchVersion(server, publicPage.links.version)).status).toBe(200);
  });

  test("the stable link of a private page sends a signed-in reader to the newest review", async () => {
    expect.hasAssertions();
    const anonymous = await fetch(first.links.artifact, {redirect: "manual"});
    expect(anonymous.status).toBe(401);
    expect(errorSchema.parse(await anonymous.json()).error.code).toBe("CONTENT_NOT_PUBLIC");

    const token = await issueLocalBrowserLogin(server, installation);
    const login = await fetch(`${server.baseUrl}/auth/local?token=${token}`, {redirect: "manual"});
    expect(login.status).toBe(303);
    const cookie = login.headers.getSetCookie()
      .map((value) => value.split(";", 1)[0] ?? "")
      .join("; ");
    const signedIn = await fetch(first.links.artifact, {headers: {Cookie: cookie}, redirect: "manual"});
    expect(signedIn.status).toBe(302);
    const target = new URL(signedIn.headers.get("location") ?? "", server.baseUrl);
    expect(target.pathname).toBe("/review");
    expect(Object.fromEntries(target.searchParams)).toEqual({
      artifact: first.artifact.id,
      project: defaultProjectId,
      view: "focus",
    });

    const missing = await fetch(
      new URL("/artifacts/art_missing", server.baseUrl),
      {headers: {Cookie: cookie}, redirect: "manual"},
    );
    expect(missing.status).toBe(404);
  });

  test("a stale version, an unknown project and an archived project change nothing", async () => {
    expect.hasAssertions();
    const stale = await move(installation.apiToken, first.artifact.id, projectId, first.version.id);
    expect(stale.status).toBe(409);
    expect(errorSchema.parse(await stale.json()).error.code).toBe("ARTIFACT_MUTATION_CONFLICT");

    const unknown = await move(installation.apiToken, first.artifact.id, "prj_missing", second.version.id);
    expect(unknown.status).toBe(404);

    const archived = await send(
      `/api/v1/projects/${projectId}/archive`,
      "POST",
      installation.apiToken,
      undefined,
      "move-fixture-archive-0001",
    );
    expect(archived.status).toBe(200);
    const refused = await move(installation.apiToken, first.artifact.id, projectId, second.version.id);
    expect(refused.status).toBeGreaterThanOrEqual(400);

    expect((await get(`/api/v1/artifacts/${first.artifact.id}?projectId=${defaultProjectId}`)).status)
      .toBe(200);
  });

  test("moving to the project the page is already in does nothing", async () => {
    expect.hasAssertions();
    const before = await actionCount(first.artifact.id, defaultProjectId);
    const same = await move(installation.apiToken, first.artifact.id, defaultProjectId, second.version.id);
    expect(same.status).toBe(200);
    expect(stateSchema.parse(await same.json()).replayed).toBe(true);
    expect(await actionCount(first.artifact.id, defaultProjectId)).toBe(before);

    expect((await move(installation.apiToken, first.artifact.id, projectId, second.version.id)).status)
      .toBe(200);
    const again = await move(installation.apiToken, first.artifact.id, projectId, second.version.id);
    expect(stateSchema.parse(await again.json()).replayed).toBe(true);
  });

  test("only an owner or a key that manages every artifact may move a page", async () => {
    expect.hasAssertions();
    const shared = await send(
      `/api/v1/artifacts/${first.artifact.id}/shares?projectId=${defaultProjectId}`,
      "PUT",
      installation.apiToken,
      {email: guestEmail, permission: "edit"},
    );
    expect(shared.status).toBe(200);
    const refusals = await Promise.all(
      [guestCredential, createOnlyCredential].map((credential) =>
        move(credential, first.artifact.id, projectId, second.version.id)
      ),
    );
    expect(refusals.map((refused) => refused.status)).toEqual([403, 403]);
    expect((await get(`/api/v1/artifacts/${first.artifact.id}?projectId=${defaultProjectId}`)).status)
      .toBe(200);

    const allowed = await move(manageCredential, first.artifact.id, projectId, second.version.id);
    expect(allowed.status).toBe(200);
    expect(stateSchema.parse(await allowed.json()).artifact.projectId).toBe(projectId);
  });

  test("comments held by an undelivered agent dispatch keep the page where it is", async () => {
    expect.hasAssertions();
    const client = new ApiClient(server, installation.apiToken);
    const agent = await client.registerAgent({
      connectionKey: "move-dispatch-connection-key",
      displayName: "site",
      workingDirectory: "/work/site",
    });
    const thread = await client.openThread(second, "À traiter", "move-dispatch-thread-0001");
    const sent = await client.sendDispatch({
      agentId: agent.id,
      idempotencyKey: "move-dispatch-send-key-0001",
      projectId: defaultProjectId,
      threadIds: [thread.id],
    });
    expect(sent.status).toBe(201);
    const dispatchId = z.object({dispatch: z.object({id: z.string()}).loose()}).loose()
      .parse(await sent.json()).dispatch.id;

    const held = await move(installation.apiToken, first.artifact.id, projectId, second.version.id);
    expect(held.status).toBe(409);
    expect((await get(`/api/v1/artifacts/${first.artifact.id}?projectId=${defaultProjectId}`)).status)
      .toBe(200);

    expect((await client.cancelDispatch(dispatchId, defaultProjectId)).status).toBe(200);
    expect((await move(installation.apiToken, first.artifact.id, projectId, second.version.id)).status)
      .toBe(200);
  });

  test("the project columns stay protected against any update outside a move", async () => {
    expect.hasAssertions();
    expect((await move(installation.apiToken, first.artifact.id, projectId, second.version.id)).status)
      .toBe(200);
    const database = new DatabaseSync(path.join(installation.dataDirectory, "artifact-server.db"));
    try {
      expect(database.prepare("SELECT COUNT(*) AS count FROM artifact_move_grants").get())
        .toEqual({count: 0});
      for (const table of ["artifacts", "versions", "actions", "idempotency_records"]) {
        expect(() =>
          database.prepare(`UPDATE ${table} SET project_id = ?`).run(defaultProjectId)
        ).toThrow(/cannot change/u);
      }
    } finally {
      database.close();
    }
  });

  test("a missing artifact answers not found", async () => {
    expect.hasAssertions();
    const missing = await move(installation.apiToken, "art_missing", projectId, second.version.id);
    expect(missing.status).toBe(404);
  });

  async function actionCount(artifactId: string, inProject: string): Promise<number> {
    const response = await get(`/api/v1/artifacts/${artifactId}/actions?projectId=${inProject}`);
    return z.object({actions: z.array(z.unknown())}).parse(await response.json()).actions.length;
  }

  async function createProject(name: string): Promise<string> {
    const response = await send("/api/v1/projects", "POST", installation.apiToken, {name}, "move-fixture-project-0001");
    expect(response.status).toBe(201);
    return projectResponseSchema.parse(await response.json()).project.id;
  }

  function move(
    credential: string,
    artifactId: string,
    targetProjectId: string,
    expectedCurrentVersionId: string,
  ): Promise<Response> {
    return send(
      `/api/v1/artifacts/${artifactId}/move`,
      "POST",
      credential,
      {expectedCurrentVersionId, projectId: targetProjectId},
    );
  }

  function get(pathname: string): Promise<Response> {
    return fetch(`${server.baseUrl}${pathname}`, {
      headers: {Authorization: `Bearer ${installation.apiToken}`},
    });
  }

  function send(
    pathname: string,
    method: string,
    credential: string,
    body?: Readonly<Record<string, string>>,
    idempotencyKey = "move-default-key-000001",
  ): Promise<Response> {
    const init: RequestInit = {
      headers: apiHeaders({...installation, apiToken: credential}, idempotencyKey),
      method,
    };
    if (body !== undefined) init.body = JSON.stringify(body);
    return fetch(`${server.baseUrl}${pathname}`, init);
  }
});
