import {DatabaseSync} from "node:sqlite";
import path from "node:path";
import vm from "node:vm";

import {Effect, Redacted} from "effect";
import {afterEach, beforeEach, describe, expect, test, vi} from "vitest";
import {z} from "zod";

import type {BearerCredentialVerifier} from
  "../../src/application/authentication.js";
import {AuthenticationRequired} from "../../src/core/errors.js";
import type {Principal} from "../../src/core/identity.js";
import type {JsonValue} from "../../src/core/model.js";
import {pageDataScript} from "../../src/http/page-data-script.js";
import {
  publishNew,
  publishVersion,
  type PublishResponse,
} from "../support/publishing.js";
import {
  createTestInstallation,
  fetchVersion,
  issueLocalBrowserLogin,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const readEmail = "greg@example.test";
const commentEmail = "carl@example.test";
const strangerEmail = "stranger@example.test";
const readCredential = "page-data-guest-read";
const commentCredential = "page-data-guest-comment";
const strangerCredential = "page-data-guest-stranger";
const readOnlyKey = "page-data-key-read";
const commentKey = "page-data-key-comment";
const manageKey = "page-data-key-manage";

const memberIds = new Map<string, string>();
const guestPrincipal = (email: string, name: string): Principal => ({
  authorizedByPrincipalId: null,
  capabilities: [],
  displayName: name,
  email,
  id: memberIds.get(email) ?? "member_not_yet_known",
  installationId: "local",
  kind: "human",
  membershipRole: "guest",
});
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
function principalFor(credential: string): Principal | undefined {
  switch (credential) {
    case commentCredential:
      return guestPrincipal(commentEmail, "Carl");
    case commentKey:
      return servicePrincipal("service:comment", ["artifact:read", "comment:write"]);
    case manageKey:
      return servicePrincipal("service:manage", ["artifact:manage:any", "artifact:read"]);
    case readCredential:
      return guestPrincipal(readEmail, "Greg");
    case readOnlyKey:
      return servicePrincipal("service:read", ["artifact:read"]);
    case strangerCredential:
      return guestPrincipal(strangerEmail, "Stranger");
    default:
      return undefined;
  }
}
const verifier: BearerCredentialVerifier = {
  verify: (credential) => {
    const principal = principalFor(Redacted.value(credential));
    return principal === undefined
      ? Effect.fail(new AuthenticationRequired({message: "Unknown test credential."}))
      : Effect.succeed(principal);
  },
};

const entrySchema = z.object({
  key: z.string(),
  revision: z.number().int().positive(),
  updatedAt: z.string(),
  updatedBy: z.object({name: z.string(), principalId: z.string()}),
  value: z.json(),
});
const entryResponseSchema = z.object({artifactId: z.string(), entry: entrySchema});
const listResponseSchema = z.object({
  artifactId: z.string(),
  entries: z.array(entrySchema),
});
const errorSchema = z.object({error: z.object({code: z.string(), message: z.string()})});
const membersSchema = z.object({
  members: z.array(z.object({email: z.string(), id: z.string()}).loose()),
});
const bootstrapSchema = z.object({bootstrapUrl: z.url()});
const leaseSchema = z.object({baseUrl: z.url()});
const actionsSchema = z.object({
  actions: z.array(z.object({action: z.string(), principalId: z.string()}).loose()),
});
const projectSchema = z.object({project: z.object({id: z.string()}).loose()});

interface Cookies {
  readonly csrf: string;
  readonly header: string;
}

interface PageSession {
  readonly cookie: string;
  readonly origin: string;
  readonly versionUrl: string;
}

describe("page data saved on the server", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let owner: Cookies;
  let page: PublishResponse;
  let publicPage: PublishResponse;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation, {externalApiBearerVerifier: verifier});
    owner = await administratorCookies(server, installation);
    page = (await publishNew(server, installation, {
      accessSetting: "account_required",
      content: "<!doctype html><title>Avis</title><script src=\"/__artifact-data.js\"></script>",
      idempotencyKey: "page-data-fixture-private-0001",
      name: "Avis clients",
    })).body;
    publicPage = (await publishNew(server, installation, {
      accessSetting: "public_link",
      content: "<!doctype html><title>Public</title>",
      idempotencyKey: "page-data-fixture-public-0001",
      name: "Page publique",
    })).body;
    await share(readEmail, "read");
    await share(commentEmail, "comment");
    await share(strangerEmail, "read");
    await unshare(strangerEmail);
    const members = membersSchema.parse(await (await fetch(`${server.baseUrl}/api/v1/members`, {
      headers: {Cookie: owner.header},
    })).json()).members;
    for (const member of members) memberIds.set(member.email, member.id);
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("the owner's page reads, writes and removes values on its own origin, with who and when", async () => {
    expect.hasAssertions();
    const session = await openOwnerSession(page);
    expect(await pageList(session)).toEqual([]);

    const first = await pageWrite(session, "reponse-12", {choix: "valider", texte: "Merci de votre retour é"});
    expect(first.status).toBe(200);
    expect(first.headers.get("cache-control")).toBe("private, no-store");
    expect(first.headers.get("access-control-allow-origin")).toBeNull();
    expect(first.headers.get("content-security-policy")).toBe("default-src 'none'");
    const saved = entryResponseSchema.parse(await first.json());
    expect(saved.entry).toMatchObject({
      key: "reponse-12",
      revision: 1,
      value: {choix: "valider", texte: "Merci de votre retour é"},
    });
    expect(saved.entry.updatedBy.name).not.toBe("");
    expect(Number.isNaN(Date.parse(saved.entry.updatedAt))).toBe(false);

    const second = entryResponseSchema.parse(await (await pageWrite(session, "reponse-12", "remplacer")).json());
    expect(second.entry).toMatchObject({revision: 2, value: "remplacer"});
    await pageWrite(session, "consigne", null);
    await pageWrite(session, "liste", [1, "deux", {trois: 3}]);

    const one = await pageRequest(session, "GET", "/__artifact-data/reponse-12");
    expect(entryResponseSchema.parse(await one.json()).entry.value).toBe("remplacer");
    expect((await pageList(session)).map((entry) => entry.key)).toEqual([
      "consigne",
      "liste",
      "reponse-12",
    ]);
    expect((await pageList(session)).find((entry) => entry.key === "consigne")?.value).toBeNull();

    expect((await pageRequest(session, "DELETE", "/__artifact-data/liste")).status).toBe(204);
    expect((await pageRequest(session, "DELETE", "/__artifact-data/liste")).status).toBe(204);
    const gone = await pageRequest(session, "GET", "/__artifact-data/liste");
    expect(gone.status).toBe(404);
    expect(errorSchema.parse(await gone.json()).error.code).toBe("ARTIFACT_DATA_NOT_FOUND");

    const journal = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/actions?limit=50`,
      {headers: {Authorization: `Bearer ${installation.apiToken}`}},
    );
    const journalBody: unknown = await journal.json();
    expect(journal.status).toBe(200);
    const actions = actionsSchema.parse(journalBody).actions.map((action) => action.action);
    expect(actions.filter((action) => action === "data_set")).toHaveLength(4);
    expect(actions.filter((action) => action === "data_delete")).toHaveLength(1);
  });

  test("values belong to the page, so they survive a new version and show on its new origin", async () => {
    expect.hasAssertions();
    const before = await openOwnerSession(page);
    await pageWrite(before, "choix", {valide: [1, 2, 3]});
    const next = (await publishVersion(server, installation, {
      artifactId: page.artifact.id,
      content: "<!doctype html><title>Avis v2</title>",
      expectedCurrentVersionId: page.version.id,
      idempotencyKey: "page-data-fixture-private-0002",
    })).body;
    expect(next.version.contentToken).not.toBe(page.version.contentToken);

    const after = await openOwnerSession(next);
    expect(after.origin).not.toBe(before.origin);
    expect((await pageList(after)).map(({key, value}) => ({key, value}))).toEqual([
      {key: "choix", value: {valide: [1, 2, 3]}},
    ]);
    await pageWrite(after, "choix", "dernier");
    expect((await pageList(before)).map(({value}) => value)).toEqual(["dernier"]);
  });

  test("reading needs the right to see the page, writing the right to comment, and no session means no access", async () => {
    expect.hasAssertions();
    const ownerSession = await openOwnerSession(page);
    await pageWrite(ownerSession, "choix", "du proprietaire");

    const reader = await openGuestSession(readCredential, page);
    expect((await pageList(reader)).map(({value}) => value)).toEqual(["du proprietaire"]);
    const refused = await pageWrite(reader, "choix", "par un lecteur");
    expect(refused.status).toBe(403);
    expect((await pageRequest(reader, "DELETE", "/__artifact-data/choix")).status).toBe(403);
    expect((await pageList(ownerSession)).map(({value}) => value)).toEqual(["du proprietaire"]);

    const commenter = await openGuestSession(commentCredential, page);
    const written = await pageWrite(commenter, "avis-carl", "oui");
    expect(written.status).toBe(200);
    expect(entryResponseSchema.parse(await written.json()).entry.updatedBy)
      .toEqual({name: "carl", principalId: memberIds.get(commentEmail)});
    expect((await pageRequest(commenter, "DELETE", "/__artifact-data/avis-carl")).status).toBe(204);

    const anonymous: PageSession = {...ownerSession, cookie: ""};
    expect((await pageRequest(anonymous, "GET", "/__artifact-data")).status).toBe(401);
    expect((await pageWrite(anonymous, "choix", "anonyme")).status).toBe(401);
    expect((await pageRequest(anonymous, "DELETE", "/__artifact-data/choix")).status).toBe(401);

    const publicSession: PageSession = {
      cookie: "",
      origin: new URL(publicPage.links.version).origin,
      versionUrl: publicPage.links.version,
    };
    expect((await pageRequest(publicSession, "GET", "/__artifact-data")).status).toBe(401);
    expect((await pageWrite(publicSession, "choix", "anonyme")).status).toBe(401);
    expect((await fetchVersion(server, publicPage.links.version)).status).toBe(200);
  });

  test("another site cannot write with the cookie: origin and fetch metadata are checked", async () => {
    expect.hasAssertions();
    const session = await openOwnerSession(page);
    const other = new URL(session.versionUrl);
    other.hostname = `autre-version.${other.hostname.split(".").slice(1).join(".")}`;
    const forged = (headers: Record<string, string>, method = "PUT") => fetchVersion(
      server,
      `${session.versionUrl}__artifact-data/choix`,
      method,
      {Cookie: session.cookie, "Content-Type": "application/json", ...headers},
      JSON.stringify({value: "forge"}),
    );
    expect((await forged({Origin: other.origin})).status).toBe(403);
    expect((await forged({Origin: "null"})).status).toBe(403);
    expect((await forged({})).status).toBe(403);
    expect((await forged({Origin: session.origin, "Sec-Fetch-Site": "same-site"})).status).toBe(403);
    expect((await forged({Origin: session.origin, "Sec-Fetch-Site": "cross-site"}, "DELETE")).status).toBe(403);
    expect((await fetchVersion(server, `${session.versionUrl}__artifact-data`, "GET", {
      Cookie: session.cookie,
      "Sec-Fetch-Site": "same-site",
    })).status).toBe(403);
    expect((await pageList(session))).toEqual([]);
    expect((await forged({
      "Content-Type": "text/plain",
      Origin: session.origin,
      "Sec-Fetch-Site": "same-origin",
    })).status).toBe(422);
    expect((await pageWrite(session, "choix", "bien reçu")).status).toBe(200);
    // WHY: the content cookie is bound to its own version host, so another page's cookie opens nothing here.
    const stranger = await openOwnerSession(publicPage);
    const crossed = await fetchVersion(
      server,
      `${stranger.versionUrl}__artifact-data`,
      "GET",
      {Cookie: session.cookie, Origin: stranger.origin, "Sec-Fetch-Site": "same-origin"},
    );
    expect(crossed.status).toBe(401);
  });

  test("keys and values are bounded, and a page holds a bounded number of keys", async () => {
    expect.hasAssertions();
    const session = await openOwnerSession(page);
    const invalidKeys = ["a b", "-debut", "..", "x".repeat(129), "é"];
    const statuses = await Promise.all(
      invalidKeys.map(async (key) => (await pageWrite(session, key, 1)).status),
    );
    for (const status of statuses) expect([404, 405, 422]).toContain(status);
    expect((await pageWrite(session, "x".repeat(128), 1)).status).toBe(200);

    const atLimit = "a".repeat(262_144 - 2);
    expect((await pageWrite(session, "grand", atLimit)).status).toBe(200);
    const tooBig = await pageWrite(session, "trop-grand", `${atLimit}bb`);
    expect(tooBig.status).toBe(413);
    expect(errorSchema.parse(await tooBig.json()).error.code).toBe("ARTIFACT_DATA_LIMIT_EXCEEDED");
    const hugeBody = await fetchVersion(
      server,
      `${session.versionUrl}__artifact-data/enorme`,
      "PUT",
      sameOriginHeaders(session),
      JSON.stringify({value: "z".repeat(400_000)}),
    );
    expect(hugeBody.status).toBe(413);
    expect((await pageRequest(session, "PUT", "/__artifact-data/sans-valeur", "{}")).status).toBe(422);
    const noValue = await fetchVersion(
      server,
      `${session.versionUrl}__artifact-data/rien`,
      "PUT",
      sameOriginHeaders(session),
      JSON.stringify({autre: 1}),
    );
    expect(noValue.status).toBe(422);
    const notJson = await fetchVersion(
      server,
      `${session.versionUrl}__artifact-data/casse`,
      "PUT",
      sameOriginHeaders(session),
      "{pas du json",
    );
    expect(notJson.status).toBe(422);

    // WHY: the agent API reaches the key-count limit faster than 500 writes from a page.
    const held = (await pageList(session)).length;
    const offsets = Array.from({length: 500 - held}, (_unused, offset) => offset);
    // WHY: a few hundred simultaneous connections overflow the loopback listen backlog, so the writes go twenty at a time.
    const batches = Array.from({length: Math.ceil(offsets.length / 20)}, (_unused, index) =>
      offsets.slice(index * 20, index * 20 + 20));
    const statuses500 = await batches.reduce(
      async (previous, batch) => [
        ...(await previous),
        ...(await Promise.all(batch.map(async (offset) =>
          (await agentRequest(installation.apiToken, "PUT", `cle-${held + offset}`, {value: offset}))
            .status))),
      ],
      Promise.resolve<number[]>([]),
    );
    expect(statuses500).toHaveLength(500 - held);
    expect(statuses500.every((status) => status === 200)).toBe(true);
    const over = await agentRequest(installation.apiToken, "PUT", "une-de-trop", {value: 1});
    expect(over.status).toBe(413);
    expect(errorSchema.parse(await over.json()).error.code).toBe("ARTIFACT_DATA_LIMIT_EXCEEDED");
    expect((await agentRequest(installation.apiToken, "PUT", "grand", {value: "remplace"})).status)
      .toBe(200);
    expect((await agentRequest(installation.apiToken, "DELETE", `cle-${held}`)).status).toBe(204);
    expect((await agentRequest(installation.apiToken, "PUT", "une-de-trop", {value: 1})).status)
      .toBe(200);
  }, 120_000);

  test("agents read what the page saved, and prepare or reset it, within their rights", async () => {
    expect.hasAssertions();
    const session = await openOwnerSession(page);
    await pageWrite(session, "reponse-1", {choix: "valider"});

    const listed = listResponseSchema.parse(
      await (await agentRequest(installation.apiToken, "GET")).json(),
    );
    expect(listed.artifactId).toBe(page.artifact.id);
    expect(listed.entries).toHaveLength(1);
    expect(listed.entries[0]).toMatchObject({key: "reponse-1", value: {choix: "valider"}, revision: 1});
    const one = await agentRequest(installation.apiToken, "GET", "reponse-1");
    expect(entryResponseSchema.parse(await one.json()).entry.value).toEqual({choix: "valider"});
    expect((await agentRequest(installation.apiToken, "GET", "absente")).status).toBe(404);

    const prepared = await agentRequest(manageKey, "PUT", "reponse-2", {value: {brouillon: true}});
    expect(prepared.status).toBe(200);
    expect(entryResponseSchema.parse(await prepared.json()).entry.updatedBy.principalId)
      .toBe("service:manage");
    expect((await pageList(session)).map((entry) => entry.key)).toEqual(["reponse-1", "reponse-2"]);
    expect((await agentRequest(commentKey, "PUT", "reponse-3", {value: 3})).status).toBe(200);

    expect((await agentRequest(readOnlyKey, "GET")).status).toBe(200);
    expect((await agentRequest(readOnlyKey, "PUT", "x", {value: 1})).status).toBe(403);
    expect((await agentRequest(readOnlyKey, "DELETE", "reponse-1")).status).toBe(403);
    expect((await agentRequest(readCredential, "PUT", "x", {value: 1})).status).toBe(403);
    expect((await agentRequest(commentCredential, "PUT", "x", {value: 1})).status).toBe(200);
    expect((await agentRequest(readCredential, "GET")).status).toBe(200);
    expect((await agentRequest(strangerCredential, "GET")).status).toBe(404);
    expect((await agentRequest(strangerCredential, "PUT", "x", {value: 1})).status).toBe(404);
    expect((await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/data`,
    )).status).toBe(401);
    expect((await agentRequest(installation.apiToken, "PUT", "x", {})).status).toBe(422);
    expect((await agentRequest(installation.apiToken, "GET", "bad key")).status).toBe(422);
    const unknown = await fetch(`${server.baseUrl}/api/v1/artifacts/art_inconnue/data`, {
      headers: {Authorization: `Bearer ${installation.apiToken}`},
    });
    expect(unknown.status).toBe(404);

    expect((await agentRequest(installation.apiToken, "DELETE", "reponse-1")).status).toBe(204);
    expect((await pageList(session)).map((entry) => entry.key)).not.toContain("reponse-1");
    const journal = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/actions?limit=50`,
      {headers: {Authorization: `Bearer ${installation.apiToken}`}},
    );
    const actions = actionsSchema.parse(await journal.json()).actions;
    expect(actions.filter((action) => action.action === "data_set").map((action) => action.principalId))
      .toEqual(expect.arrayContaining(["service:manage", "service:comment"]));
  });

  test("values follow the page to another project", async () => {
    expect.hasAssertions();
    const session = await openOwnerSession(page);
    await pageWrite(session, "choix", "avant le deplacement");
    const created = await fetch(`${server.baseUrl}/api/v1/projects`, {
      body: JSON.stringify({name: "Maia"}),
      headers: {
        Authorization: `Bearer ${installation.apiToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "page-data-fixture-project-0001",
      },
      method: "POST",
    });
    const projectId = projectSchema.parse(await created.json()).project.id;
    const moved = await fetch(`${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/move`, {
      body: JSON.stringify({expectedCurrentVersionId: page.version.id, projectId}),
      headers: {
        Authorization: `Bearer ${installation.apiToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "page-data-fixture-move-0001",
      },
      method: "POST",
    });
    expect(moved.status).toBe(200);

    expect((await pageList(session)).map(({value}) => value)).toEqual(["avant le deplacement"]);
    expect((await pageWrite(session, "apres", 2)).status).toBe(200);
    const read = listResponseSchema.parse(
      await (await agentRequest(installation.apiToken, "GET")).json(),
    );
    expect(read.entries.map((entry) => entry.key)).toEqual(["apres", "choix"]);
    const database = new DatabaseSync(path.join(installation.dataDirectory, "artifact-server.db"));
    try {
      expect(database.prepare(
        "SELECT project_id AS projectId FROM actions WHERE artifact_id = ? AND action = 'data_set' ORDER BY created_at",
      ).all(page.artifact.id).map((row) => row["projectId"])).toEqual([projectId, projectId]);
    } finally {
      database.close();
    }
  });

  test("a page of an archived project can still be read but takes no new value", async () => {
    expect.hasAssertions();
    const session = await openOwnerSession(page);
    await pageWrite(session, "choix", "avant l'archivage");
    const headers = {
      Authorization: `Bearer ${installation.apiToken}`,
      "Content-Type": "application/json",
    };
    const created = await fetch(`${server.baseUrl}/api/v1/projects`, {
      body: JSON.stringify({name: "Archive"}),
      headers: {...headers, "Idempotency-Key": "page-data-fixture-project-0002"},
      method: "POST",
    });
    const projectId = projectSchema.parse(await created.json()).project.id;
    expect((await fetch(`${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/move`, {
      body: JSON.stringify({expectedCurrentVersionId: page.version.id, projectId}),
      headers: {...headers, "Idempotency-Key": "page-data-fixture-move-0002"},
      method: "POST",
    })).status).toBe(200);
    expect((await fetch(`${server.baseUrl}/api/v1/projects/${projectId}/archive`, {
      headers,
      method: "POST",
    })).status).toBe(200);

    expect((await pageList(session)).map(({value}) => value)).toEqual(["avant l'archivage"]);
    const refused = await pageWrite(session, "choix", "apres");
    expect(refused.status).toBe(409);
    expect(errorSchema.parse(await refused.json()).error.code).toBe("PROJECT_ARCHIVED");
    expect((await pageRequest(session, "DELETE", "/__artifact-data/choix")).status).toBe(409);
    expect((await pageList(session)).map(({value}) => value)).toEqual(["avant l'archivage"]);
  });

  test("deleting the page erases its values and no origin serves them any more", async () => {
    expect.hasAssertions();
    const session = await openOwnerSession(page);
    await pageWrite(session, "choix", "a effacer");
    const removed = await fetch(`${server.baseUrl}/api/v1/artifacts/${page.artifact.id}`, {
      body: JSON.stringify({expectedCurrentVersionId: page.version.id}),
      headers: {
        Authorization: `Bearer ${installation.apiToken}`,
        "Content-Type": "application/json",
        "Idempotency-Key": "page-data-fixture-delete-0001",
      },
      method: "DELETE",
    });
    expect(removed.status).toBe(200);
    expect((await agentRequest(installation.apiToken, "GET")).status).toBe(404);
    expect((await pageRequest(session, "GET", "/__artifact-data")).status).toBe(401);
    const database = new DatabaseSync(path.join(installation.dataDirectory, "artifact-server.db"));
    try {
      expect(database.prepare("SELECT COUNT(*) AS total FROM artifact_data").get())
        .toEqual({total: 0});
    } finally {
      database.close();
    }
  });

  test("inside Review the lease in the host name is the credential, with cross-origin access and no cookies", async () => {
    expect.hasAssertions();
    const owned = await openOwnerSession(page);
    await pageWrite(owned, "choix", "depuis la page");
    const issued = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/versions/${page.version.id}/preview-leases`,
      {headers: {Authorization: `Bearer ${readCredential}`}, method: "POST"},
    );
    expect(issued.status).toBe(201);
    const lease = leaseSchema.parse(await issued.json()).baseUrl;
    const framed = (method: string, pathname: string, payload?: string) => {
      const headers = new Headers({Origin: "null", "Sec-Fetch-Site": "cross-site"});
      if (payload !== undefined) headers.set("Content-Type", "application/json");
      return fetchVersion(server, new URL(pathname, lease).toString(), method, headers, payload);
    };

    const preflight = await framed("OPTIONS", "/__artifact-data/choix");
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("*");
    expect(preflight.headers.get("access-control-allow-methods")).toContain("PUT");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Content-Type");

    const list = await framed("GET", "/__artifact-data");
    expect(list.status).toBe(200);
    expect(list.headers.get("access-control-allow-origin")).toBe("*");
    expect(listResponseSchema.parse(await list.json()).entries.map(({value}) => value))
      .toEqual(["depuis la page"]);
    const denied = await framed("PUT", "/__artifact-data/choix", JSON.stringify({value: "non"}));
    expect(denied.status).toBe(403);
    expect(denied.headers.get("access-control-allow-origin")).toBe("*");

    const commenterLease = leaseSchema.parse(await (await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/versions/${page.version.id}/preview-leases`,
      {headers: {Authorization: `Bearer ${commentCredential}`}, method: "POST"},
    )).json()).baseUrl;
    const written = await fetchVersion(
      server,
      new URL("/__artifact-data/depuis-review", commenterLease).toString(),
      "PUT",
      {"Content-Type": "application/json", Origin: "null", "Sec-Fetch-Site": "cross-site"},
      JSON.stringify({value: {via: "review"}}),
    );
    expect(written.status).toBe(200);
    expect((await pageList(owned)).map((entry) => entry.key)).toContain("depuis-review");

    const unknownLease = `https://review-${"0".repeat(56)}.localhost/`;
    const unknown = await fetchVersion(
      server,
      new URL("/__artifact-data", unknownLease).toString(),
      "GET",
      {Origin: "null"},
    );
    expect(unknown.status).toBe(401);
    expect(unknown.headers.get("access-control-allow-origin")).toBe("*");
  });

  test("the page script is served on every host, the same bytes each time, and answers conditional requests", async () => {
    expect.hasAssertions();
    const session = await openOwnerSession(page);
    const script = await fetchVersion(server, `${session.versionUrl}__artifact-data.js`);
    expect(script.status).toBe(200);
    expect(script.headers.get("content-type")).toBe("text/javascript; charset=utf-8");
    expect(script.headers.get("x-content-type-options")).toBe("nosniff");
    expect(await script.text()).toBe(pageDataScript);
    const etag = script.headers.get("etag");
    expect(etag).not.toBeNull();
    const again = await fetchVersion(
      server,
      `${session.versionUrl}__artifact-data.js`,
      "GET",
      {"If-None-Match": etag ?? ""},
    );
    expect(again.status).toBe(304);
    expect((await fetchVersion(server, `${session.versionUrl}__artifact-data.js`, "POST")).status)
      .toBe(405);
    expect((await fetchVersion(server, `${session.versionUrl}__artifact-data`, "POST", sameOriginHeaders(session), "{}")).status)
      .toBe(405);
  });

  function share(email: string, permission: "comment" | "edit" | "read"): Promise<Response> {
    return fetch(`${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/shares`, {
      body: JSON.stringify({email, permission}),
      headers: {Authorization: `Bearer ${installation.apiToken}`, "Content-Type": "application/json"},
      method: "PUT",
    });
  }

  function unshare(email: string): Promise<Response> {
    return fetch(`${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/shares?email=${email}`, {
      headers: {Authorization: `Bearer ${installation.apiToken}`},
      method: "DELETE",
    });
  }

  async function exchange(issued: Response, published: PublishResponse): Promise<PageSession> {
    expect(issued.status).toBe(201);
    const {bootstrapUrl} = bootstrapSchema.parse(await issued.json());
    const opened = await fetchVersion(server, bootstrapUrl);
    expect(opened.status).toBe(200);
    const cookie = opened.headers.get("set-cookie")?.split(";", 1)[0];
    if (cookie === undefined) throw new Error("The content cookie is missing.");
    return {
      cookie,
      origin: new URL(published.links.version).origin,
      versionUrl: published.links.version,
    };
  }

  async function openOwnerSession(published: PublishResponse): Promise<PageSession> {
    const issued = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${published.artifact.id}/versions/${published.version.id}/content-sessions`,
      {headers: mutationHeaders(server.baseUrl, owner), method: "POST"},
    );
    return exchange(issued, published);
  }

  async function openGuestSession(
    credential: string,
    published: PublishResponse,
  ): Promise<PageSession> {
    const issued = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${published.artifact.id}/versions/${published.version.id}/content-sessions`,
      {headers: {Authorization: `Bearer ${credential}`}, method: "POST"},
    );
    return exchange(issued, published);
  }

  function pageRequest(
    session: PageSession,
    method: string,
    pathname: string,
    payload?: string,
  ): Promise<Response> {
    const headers = new Headers({
      Origin: session.origin,
      "Sec-Fetch-Site": "same-origin",
    });
    if (session.cookie !== "") headers.set("Cookie", session.cookie);
    if (payload !== undefined) headers.set("Content-Type", "application/json");
    return fetchVersion(
      server,
      `${session.versionUrl.replace(/\/$/u, "")}${pathname}`,
      method,
      headers,
      payload,
    );
  }

  function pageWrite(session: PageSession, key: string, value: JsonValue): Promise<Response> {
    return pageRequest(
      session,
      "PUT",
      `/__artifact-data/${encodeURIComponent(key)}`,
      JSON.stringify({value}),
    );
  }

  async function pageList(session: PageSession) {
    const response = await pageRequest(session, "GET", "/__artifact-data");
    expect(response.status).toBe(200);
    return listResponseSchema.parse(await response.json()).entries;
  }

  function agentRequest(
    credential: string,
    method: "DELETE" | "GET" | "PUT",
    key?: string,
    body?: Readonly<Record<string, JsonValue>>,
  ): Promise<Response> {
    const headers = new Headers({
      Authorization: `Bearer ${credential}`,
      "Content-Type": "application/json",
    });
    const route = `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/data${
      key === undefined ? "" : `/${encodeURIComponent(key)}`
    }`;
    const init: RequestInit = {headers, method};
    if (body !== undefined) init.body = JSON.stringify(body);
    return fetch(route, init);
  }
});

function sameOriginHeaders(session: PageSession): Headers {
  return new Headers({
    "Content-Type": "application/json",
    Cookie: session.cookie,
    Origin: session.origin,
    "Sec-Fetch-Site": "same-origin",
  });
}

const scriptEntrySchema = z.object({
  key: z.string(),
  revision: z.number(),
  value: z.json(),
}).loose();

interface FakeInit {
  readonly body?: string;
  readonly cache?: string;
  readonly credentials?: string;
  readonly headers?: {readonly "Content-Type": string};
  readonly method: string;
}

interface FakeCall {
  readonly init: FakeInit;
  readonly url: string;
}

interface FakeAnswer {
  readonly body?: JsonValue;
  readonly status: number;
}

class FakeScriptElement {
  readonly src: string;

  constructor(src = "https://abc.pages.example.test/index.html?x=1") {
    this.src = src;
  }
}

interface MessageSource {
  readonly postMessage?: (message: JsonValue, target: string) => void;
}

type MessageListener = (event: {readonly data: JsonValue; readonly source: MessageSource}) => void;

class WindowStub {
  readonly parent: MessageSource | WindowStub;
  readonly #listeners: Set<MessageListener>;

  constructor(listeners: Set<MessageListener>, parent: MessageSource | undefined) {
    this.#listeners = listeners;
    this.parent = parent ?? this;
  }

  addEventListener(_type: string, listener: MessageListener): void {
    this.#listeners.add(listener);
  }

  removeEventListener(_type: string, listener: MessageListener): void {
    this.#listeners.delete(listener);
  }
}

describe("the page script", () => {
  interface LoadOptions {
    /** Present when the page runs inside Review, whose host answers lease requests. */
    readonly parent?: {readonly postMessage: (message: JsonValue, target: string) => void};
    readonly src?: string;
  }

  function loadScript(
    answer: (call: FakeCall) => FakeAnswer | Error,
    options: LoadOptions = {},
  ) {
    const calls: FakeCall[] = [];
    const listeners = new Set<MessageListener>();
    const windowStub = new WindowStub(listeners, options.parent);
    const context = vm.createContext({
      DOMException,
      Error,
      HTMLScriptElement: FakeScriptElement,
      JSON,
      Object,
      Promise,
      URL,
      clearTimeout,
      document: {currentScript: new FakeScriptElement(options.src)},
      encodeURIComponent,
      fetch: (url: URL, init: FakeInit) => {
        const call = {init, url: url.toString()};
        calls.push(call);
        const result = answer(call);
        if (result instanceof Error) return Promise.reject(result);
        return Promise.resolve({
          json: () => result.body === undefined
            ? Promise.reject(new SyntaxError("no body"))
            : Promise.resolve(result.body),
          ok: result.status >= 200 && result.status < 300,
          status: result.status,
        });
      },
      setTimeout,
      window: windowStub,
    });
    vm.runInContext(pageDataScript, context);
    return {
      calls,
      deliver: (source: MessageSource, data: JsonValue): void => {
        for (const listener of listeners) listener({data, source});
      },
      listenerCount: () => listeners.size,
      parentWindow: windowStub.parent,
      run: (source: string): Promise<JsonValue | undefined> =>
        vm.runInContext(`(async () => (${source}))()`, context),
    };
  }

  const entry = {
    key: "a/b",
    revision: 1,
    updatedAt: "x",
    updatedBy: {name: "n", principalId: "p"},
    value: {ok: true},
  };

  test("talks to the origin it was loaded from, with the key encoded and the JSON envelope", async () => {
    expect.hasAssertions();
    const {calls, run} = loadScript(({init, url}) => {
      if (init.method === "DELETE") return {status: 204};
      const isList = init.method === "GET" && url.endsWith("/__artifact-data");
      return {body: isList ? {entries: [entry]} : {entry}, status: 200};
    });
    expect(await run("window.artifactData.list()")).toEqual([entry]);
    expect(calls[0]?.url).toBe("https://abc.pages.example.test/__artifact-data");
    expect(await run("window.artifactData.get(\"a/b\")")).toEqual({ok: true});
    expect(calls[1]?.url).toBe("https://abc.pages.example.test/__artifact-data/a%2Fb");
    expect(scriptEntrySchema.parse(
      await run("window.artifactData.set(\"a/b\", {ok: true})"),
    ).value).toEqual({ok: true});
    expect(calls[2]?.init).toEqual({
      body: JSON.stringify({value: {ok: true}}),
      cache: "no-store",
      credentials: "same-origin",
      headers: {"Content-Type": "application/json"},
      method: "PUT",
    });
    await run("window.artifactData.remove(\"a/b\")");
    expect(calls[3]?.init.method).toBe("DELETE");
  });

  test("get returns undefined for a missing key", async () => {
    expect.hasAssertions();
    const {run} = loadScript(() => ({
      body: {error: {code: "ARTIFACT_DATA_NOT_FOUND", message: "No page data."}},
      status: 404,
    }));
    expect(await run("window.artifactData.get(\"rien\")")).toBeUndefined();
  });

  test("every other failure is an ArtifactDataError with its status and code", async () => {
    expect.hasAssertions();
    const refused = loadScript(() => ({
      body: {error: {code: "AUTHORIZATION_DENIED", message: "refus 403"}},
      status: 403,
    }));
    await expect(refused.run("window.artifactData.set(\"k\", 1)")).rejects.toMatchObject({
      code: "AUTHORIZATION_DENIED",
      message: "refus 403",
      name: "ArtifactDataError",
      status: 403,
    });
    const expired = loadScript(() => ({
      body: {error: {code: "CONTENT_NOT_PUBLIC", message: "session"}},
      status: 401,
    }));
    await expect(expired.run("window.artifactData.list()")).rejects.toMatchObject({status: 401});
    const offline = loadScript(() => new TypeError("Failed to fetch"));
    await expect(offline.run("window.artifactData.get(\"k\")")).rejects.toMatchObject({
      code: "NETWORK_ERROR",
      status: 0,
    });
    const broken = loadScript(() => ({status: 200}));
    await expect(broken.run("window.artifactData.list()")).rejects.toMatchObject({
      code: "BAD_RESPONSE",
    });
  });

  describe("inside Review", () => {
    const reviewSrc = "https://review-aaa.pages.example.test/index.html";
    const renewedBase = "https://review-bbb.pages.example.test/";
    const expired = {
      body: {error: {code: "CONTENT_NOT_PUBLIC", message: "expired"}},
      status: 401,
    };

    function reviewPage(
      answer: (call: FakeCall) => FakeAnswer | Error,
      onRequest: (reply: (data: JsonValue) => void) => void,
    ) {
      const requests: JsonValue[] = [];
      let page: ReturnType<typeof loadScript> | undefined;
      const parent = {
        postMessage: (message: JsonValue) => {
          requests.push(message);
          onRequest((data) => page?.deliver(parent, data));
        },
      };
      page = loadScript(answer, {parent, src: reviewSrc});
      return {page, parent, requests};
    }

    test("a page whose lease expired asks Review once, then repeats the request on the new lease", async () => {
      expect.hasAssertions();
      const {page, requests} = reviewPage(
        ({url}) => url.startsWith("https://review-aaa") ? expired : {body: {entry}, status: 200},
        (reply) => reply({baseUrl: renewedBase, type: "artifact-data/lease"}),
      );
      expect(scriptEntrySchema.parse(
        await page.run("window.artifactData.set(\"a/b\", 1)"),
      ).key).toBe("a/b");
      expect(requests).toEqual([{type: "artifact-data/lease-request"}]);
      expect(page.calls.map((call) => call.url)).toEqual([
        "https://review-aaa.pages.example.test/__artifact-data/a%2Fb",
        "https://review-bbb.pages.example.test/__artifact-data/a%2Fb",
      ]);
      // The renewed lease stays in use, so the next request needs no new renewal.
      await page.run("window.artifactData.list()");
      expect(page.calls.at(-1)?.url).toBe("https://review-bbb.pages.example.test/__artifact-data");
      expect(requests).toHaveLength(1);
      expect(page.listenerCount()).toBe(0);
    });

    test("simultaneous requests share one renewal", async () => {
      expect.hasAssertions();
      const {page, requests} = reviewPage(
        ({url}) => url.startsWith("https://review-aaa") ? expired : {body: {entries: []}, status: 200},
        (reply) => reply({baseUrl: renewedBase, type: "artifact-data/lease"}),
      );
      await Promise.all([
        page.run("window.artifactData.list()"),
        page.run("window.artifactData.list()"),
        page.run("window.artifactData.list()"),
      ]);
      expect(requests).toHaveLength(1);
    });

    test("a refused renewal, or a lease that is refused again, ends in a clear SESSION_EXPIRED error", async () => {
      expect.hasAssertions();
      const refused = reviewPage(
        () => expired,
        (reply) => reply({type: "artifact-data/lease-failed"}),
      );
      await expect(refused.page.run("window.artifactData.list()")).rejects.toMatchObject({
        code: "SESSION_EXPIRED",
        name: "ArtifactDataError",
        status: 401,
      });
      expect(refused.page.calls).toHaveLength(1);

      const stillExpired = reviewPage(
        () => expired,
        (reply) => reply({baseUrl: renewedBase, type: "artifact-data/lease"}),
      );
      await expect(stillExpired.page.run("window.artifactData.list()")).rejects.toMatchObject({
        code: "CONTENT_NOT_PUBLIC",
        status: 401,
      });
      expect(stillExpired.requests).toHaveLength(1);
      expect(stillExpired.page.calls).toHaveLength(2);
    });

    test("only the parent window and a lease on the same origin family are believed", async () => {
      expect.hasAssertions();
      const stranger: MessageSource = {};
      const elsewhere = reviewPage(
        () => expired,
        (reply) => reply({baseUrl: "https://review-bbb.attacker.example/", type: "artifact-data/lease"}),
      );
      await expect(elsewhere.page.run("window.artifactData.list()")).rejects.toMatchObject({
        code: "SESSION_EXPIRED",
      });
      expect(elsewhere.page.calls).toHaveLength(1);

      const ignored = reviewPage(() => ({body: {entries: []}, status: 200}), () => undefined);
      ignored.page.deliver(stranger, {baseUrl: renewedBase, type: "artifact-data/lease"});
      await ignored.page.run("window.artifactData.list()");
      expect(ignored.page.calls[0]?.url).toBe("https://review-aaa.pages.example.test/__artifact-data");
    });

    test("a page whose host never answers gives up with SESSION_EXPIRED", async () => {
      expect.hasAssertions();
      vi.useFakeTimers();
      try {
        const silent = reviewPage(() => expired, () => undefined);
        const settled = silent.page.run("window.artifactData.list()").then(
          () => "resolved",
          (error: Error) => error,
        );
        await vi.advanceTimersByTimeAsync(10_001);
        expect(await settled).toMatchObject({code: "SESSION_EXPIRED"});
      } finally {
        vi.useRealTimers();
      }
    });
  });

  test("outside Review there is nobody to renew: a 401 is reported as it is", async () => {
    expect.hasAssertions();
    const requests: JsonValue[] = [];
    const direct = loadScript(
      () => ({body: {error: {code: "CONTENT_NOT_PUBLIC", message: "expired"}}, status: 401}),
      {parent: {postMessage: (message) => void requests.push(message)}},
    );
    await expect(direct.run("window.artifactData.list()")).rejects.toMatchObject({
      code: "CONTENT_NOT_PUBLIC",
      status: 401,
    });
    expect(requests).toEqual([]);
    expect(direct.calls).toHaveLength(1);
  });

  test("it refuses to load outside a classic script tag instead of guessing an origin", () => {
    expect.hasAssertions();
    const context = vm.createContext({
      HTMLScriptElement: FakeScriptElement,
      URL,
      document: {currentScript: null},
      window: {},
    });
    expect(() => vm.runInContext(pageDataScript, context)).toThrow(/classic <script src/u);
  });
});

async function administratorCookies(
  server: RunningTestServer,
  installation: TestInstallation,
): Promise<Cookies> {
  const token = await issueLocalBrowserLogin(server, installation);
  const login = await fetch(`${server.baseUrl}/auth/local?token=${token}`, {
    redirect: "manual",
  });
  const setCookies = login.headers.getSetCookie();
  const session = setCookies.find((value) => value.startsWith("artifact_session="));
  const csrf = setCookies.find((value) => value.startsWith("artifact_csrf="));
  const sessionPair = session?.split(";", 1)[0];
  const csrfPair = csrf?.split(";", 1)[0];
  if (sessionPair === undefined || csrfPair === undefined) {
    throw new Error("The administrator login did not issue both cookies.");
  }
  return {
    csrf: csrfPair.slice(csrfPair.indexOf("=") + 1),
    header: `${sessionPair}; ${csrfPair}`,
  };
}

function mutationHeaders(origin: string, cookies: Cookies): Headers {
  return new Headers({
    "Content-Type": "application/json",
    Cookie: cookies.header,
    Origin: origin,
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
    "X-CSRF-Token": cookies.csrf,
  });
}
