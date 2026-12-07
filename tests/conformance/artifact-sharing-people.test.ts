import {Effect, Redacted} from "effect";
import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import type {BearerCredentialVerifier} from
  "../../src/application/authentication.js";
import {AuthenticationRequired} from "../../src/core/errors.js";
import type {Principal} from "../../src/core/identity.js";
import {publishNew, type PublishResponse} from "../support/publishing.js";
import {
  createTestInstallation,
  fetchVersion,
  issueLocalBrowserLogin,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const danaEmail = "dana@example.test";
const danaCredential = "sharing-people-dana";

const membersSchema = z.object({
  members: z.array(z.object({
    email: z.string(),
    id: z.string(),
    role: z.enum(["administrator", "guest", "member"]),
    sharedArtifactCount: z.number().int().nonnegative(),
    status: z.enum(["active", "inactive"]),
  }).loose()),
});
const bootstrapSchema = z.object({bootstrapUrl: z.url()});

interface Cookies {
  readonly csrf: string;
  readonly header: string;
}

describe("people who receive shared artifacts", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let cookies: Cookies;
  let danaMemberId = "member_not_yet_known";
  let page: PublishResponse;

  const verifier: BearerCredentialVerifier = {
    verify: (credential) => Redacted.value(credential) === danaCredential
      ? Effect.succeed<Principal>({
        authorizedByPrincipalId: null,
        capabilities: [],
        displayName: "Dana",
        email: danaEmail,
        id: danaMemberId,
        installationId: "local",
        kind: "human",
        membershipRole: "guest",
      })
      : Effect.fail(new AuthenticationRequired({message: "Unknown test credential."})),
  };

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation, {
      externalApiBearerVerifier: verifier,
    });
    cookies = await administratorCookies(server, installation);
    page = (await publishNew(server, installation, {
      accessSetting: "account_required",
      content: "<!doctype html><title>Shared with Dana</title>",
      idempotencyKey: "sharing-people-publish-0001",
      name: "Shared with Dana",
    })).body;
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("SHR-006-B: sharing with an unknown email invites a guest who appears with a page count", async () => {
    expect.hasAssertions();
    expect((await listMembers()).find((member) => member.email === danaEmail))
      .toBeUndefined();
    expect((await share(danaEmail, "comment")).status).toBe(200);
    const dana = requiredMember(await listMembers(), danaEmail);
    expect(dana).toMatchObject({role: "guest", sharedArtifactCount: 1, status: "active"});
  });

  test("an owner changes a person's role in one call, and never removes the last owner", async () => {
    expect.hasAssertions();
    await share(danaEmail, "read");
    const dana = requiredMember(await listMembers(), danaEmail);
    const promote = await setRole(dana.id, "administrator");
    expect(promote.status).toBe(200);
    expect(requiredMember(await listMembers(), danaEmail).role).toBe("administrator");
    const demote = await setRole(dana.id, "guest");
    expect(demote.status).toBe(200);
    expect(requiredMember(await listMembers(), danaEmail).role).toBe("guest");

    const owner = (await listMembers()).find((member) => member.role === "administrator");
    if (owner === undefined) throw new Error("The installation has no owner.");
    expect((await setRole(owner.id, "guest")).status).toBe(409);
  });

  test("SHR-006-F: a person is admitted as a guest, and a guest cannot hold a personal API key", async () => {
    expect.hasAssertions();
    const admitted = await fetch(`${server.baseUrl}/api/v1/members`, {
      body: JSON.stringify({
        displayName: "Erin",
        email: "erin@example.test",
        role: "guest",
      }),
      headers: mutationHeaders(server.baseUrl, cookies),
      method: "POST",
    });
    expect(admitted.status).toBe(201);
    const erin = requiredMember(await listMembers(), "erin@example.test");
    expect(erin).toMatchObject({role: "guest", sharedArtifactCount: 0});
    const key = await fetch(`${server.baseUrl}/api/v1/api-keys`, {
      body: JSON.stringify({
        capabilities: ["artifact:read"],
        expiresAt: "2099-01-01T00:00:00.000Z",
        memberId: erin.id,
        name: "Guest key",
      }),
      headers: mutationHeaders(server.baseUrl, cookies),
      method: "POST",
    });
    expect(key.status).toBe(409);
  });

  test("a guest session cannot administer people, keys, or shares", async () => {
    expect.hasAssertions();
    await share(danaEmail, "edit");
    danaMemberId = requiredMember(await listMembers(), danaEmail).id;
    const asDana = (pathname: string) => fetch(`${server.baseUrl}${pathname}`, {
      headers: {Authorization: `Bearer ${danaCredential}`},
    });
    expect((await asDana("/api/v1/members")).status).toBe(403);
    expect((await asDana("/api/v1/api-keys")).status).toBe(403);
    expect((await asDana("/api/v1/agents")).status).toBe(403);
    expect((await asDana("/api/v1/agent-dispatches")).status).toBe(403);
    expect((await asDana("/api/v1/administration/public-links")).status).toBe(403);
  });

  test("removing a share ends the content session already open", async () => {
    expect.hasAssertions();
    await share(danaEmail, "read");
    danaMemberId = requiredMember(await listMembers(), danaEmail).id;
    const cookie = await openContentSession();
    expect((await fetchVersion(server, page.links.version, "GET", {Cookie: cookie})).status)
      .toBe(200);

    const removed = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/shares?email=${danaEmail}`,
      {headers: mutationHeaders(server.baseUrl, cookies), method: "DELETE"},
    );
    expect(removed.status).toBe(204);
    expect((await fetchVersion(server, page.links.version, "GET", {Cookie: cookie})).status)
      .toBe(401);
    const reopen = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/content-sessions`,
      {headers: {Authorization: `Bearer ${danaCredential}`}, method: "POST"},
    );
    expect(reopen.status).toBe(404);
  });

  test("SHR-004-F: deactivating a person ends every content session they hold", async () => {
    expect.hasAssertions();
    await share(danaEmail, "read");
    const dana = requiredMember(await listMembers(), danaEmail);
    danaMemberId = dana.id;
    const cookie = await openContentSession();
    expect((await fetchVersion(server, page.links.version, "GET", {Cookie: cookie})).status)
      .toBe(200);
    const deactivated = await fetch(
      `${server.baseUrl}/api/v1/members/${dana.id}/deactivate`,
      {headers: mutationHeaders(server.baseUrl, cookies), method: "POST"},
    );
    expect(deactivated.status).toBe(200);
    expect((await fetchVersion(server, page.links.version, "GET", {Cookie: cookie})).status)
      .toBe(401);
  });

  test("turning an owner into a guest ends the sessions they opened as an owner", async () => {
    expect.hasAssertions();
    await share(danaEmail, "read");
    const dana = requiredMember(await listMembers(), danaEmail);
    danaMemberId = dana.id;
    expect((await setRole(dana.id, "administrator")).status).toBe(200);
    const cookie = await openContentSession();
    expect((await fetchVersion(server, page.links.version, "GET", {Cookie: cookie})).status)
      .toBe(200);
    expect((await setRole(dana.id, "guest")).status).toBe(200);
    expect((await fetchVersion(server, page.links.version, "GET", {Cookie: cookie})).status)
      .toBe(401);
  });

  async function openContentSession(): Promise<string> {
    const issued = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/content-sessions`,
      {headers: {Authorization: `Bearer ${danaCredential}`}, method: "POST"},
    );
    expect(issued.status).toBe(201);
    const {bootstrapUrl} = bootstrapSchema.parse(await issued.json());
    const exchange = await fetchVersion(server, bootstrapUrl);
    expect(exchange.status).toBe(200);
    const cookie = exchange.headers.get("set-cookie")?.split(";", 1)[0];
    if (cookie === undefined) throw new Error("The content cookie is missing.");
    return cookie;
  }

  function share(email: string, permission: "comment" | "edit" | "read"): Promise<Response> {
    return fetch(`${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/shares`, {
      body: JSON.stringify({email, permission}),
      headers: mutationHeaders(server.baseUrl, cookies),
      method: "PUT",
    });
  }

  function setRole(memberId: string, role: string): Promise<Response> {
    return fetch(`${server.baseUrl}/api/v1/members/${memberId}/role`, {
      body: JSON.stringify({role}),
      headers: mutationHeaders(server.baseUrl, cookies),
      method: "POST",
    });
  }

  async function listMembers() {
    const response = await fetch(`${server.baseUrl}/api/v1/members`, {
      headers: {Cookie: cookies.header},
    });
    expect(response.status).toBe(200);
    return membersSchema.parse(await response.json()).members;
  }
});

function requiredMember<Member extends {readonly email: string}>(
  members: readonly Member[],
  email: string,
): Member {
  const found = members.find((member) => member.email === email);
  if (found === undefined) throw new Error(`${email} is not a member.`);
  return found;
}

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
