import {Effect, Redacted} from "effect";
import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import type {BearerCredentialVerifier} from
  "../../src/application/authentication.js";
import {AuthenticationRequired} from "../../src/core/errors.js";
import type {Principal} from "../../src/core/identity.js";
import type {Clock} from "../../src/core/ports.js";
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

const guestEmail = "greg@example.test";
const guestCredential = "page-data-renewal-guest";
const accessLifetimeMilliseconds = 15 * 60 * 1_000;

let guestMemberId = "member_not_yet_known";
const verifier: BearerCredentialVerifier = {
  verify: (credential) => Redacted.value(credential) === guestCredential
    ? Effect.succeed<Principal>({
      authorizedByPrincipalId: null,
      capabilities: [],
      displayName: "Greg",
      email: guestEmail,
      id: guestMemberId,
      installationId: "local",
      kind: "human",
      membershipRole: "guest",
    })
    : Effect.fail(new AuthenticationRequired({message: "Unknown test credential."})),
};

class MutableClock implements Clock {
  #current: Date;

  constructor(initial: Date) {
    this.#current = initial;
  }

  advance(milliseconds: number): void {
    this.#current = new Date(this.#current.getTime() + milliseconds);
  }

  now(): Date {
    return new Date(this.#current);
  }
}

const leaseSchema = z.object({baseUrl: z.url(), expiresAt: z.string()});
const bootstrapSchema = z.object({bootstrapUrl: z.url(), expiresAt: z.string()});
const membersSchema = z.object({
  members: z.array(z.object({email: z.string(), id: z.string()}).loose()),
});
const listSchema = z.object({
  entries: z.array(z.object({key: z.string(), value: z.json()}).loose()),
});

interface Cookies {
  readonly csrf: string;
  readonly header: string;
}

describe("a page that stays open keeps its access to its saved data", () => {
  let clock: MutableClock;
  let installation: TestInstallation;
  let server: RunningTestServer;
  let owner: Cookies;
  let page: PublishResponse;

  beforeEach(async () => {
    clock = new MutableClock(new Date());
    installation = await createTestInstallation();
    server = await startTestServer(installation, {
      clock,
      externalApiBearerVerifier: verifier,
    });
    owner = await administratorCookies(server, installation);
    page = (await publishNew(server, installation, {
      accessSetting: "account_required",
      content: "<!doctype html><title>Avis</title>",
      idempotencyKey: "page-data-renewal-fixture-0001",
      name: "Avis clients",
    })).body;
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("a Review lease writes and reads for exactly 15 minutes after it is issued, and nothing extends it", async () => {
    expect.hasAssertions();
    const issuedAt = clock.now().getTime();
    const lease = await issueLease(owner);
    expect(Date.parse(lease.expiresAt) - issuedAt).toBe(accessLifetimeMilliseconds);

    clock.advance(accessLifetimeMilliseconds - 1_000);
    expect((await leaseWrite(lease.baseUrl, "choix", "a 14 min 59 s")).status).toBe(200);
    expect((await leaseRead(lease.baseUrl)).status).toBe(200);

    // WHY: the writes above are use of the lease; the server must not treat use as renewal.
    clock.advance(1_000);
    const late = await leaseWrite(lease.baseUrl, "choix", "a 15 min");
    expect(late.status).toBe(401);
    expect(late.headers.get("access-control-allow-origin")).toBe("*");
    expect((await leaseRead(lease.baseUrl)).status).toBe(401);
  });

  test("a page opened straight on its host has a session of exactly 15 minutes that use does not extend", async () => {
    expect.hasAssertions();
    const issuedAt = clock.now().getTime();
    const issued = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/versions/${page.version.id}/content-sessions`,
      {headers: mutationHeaders(server.baseUrl, owner), method: "POST"},
    );
    const {bootstrapUrl} = bootstrapSchema.parse(await issued.json());
    const opened = await fetchVersion(server, bootstrapUrl);
    const cookie = opened.headers.get("set-cookie")?.split(";", 1)[0] ?? "";
    expect(Date.parse(/Expires=([^;]+)/u.exec(opened.headers.get("set-cookie") ?? "")?.[1] ?? "") - issuedAt)
      .toBeLessThanOrEqual(accessLifetimeMilliseconds);
    const write = () => fetchVersion(
      server,
      `${page.links.version}__artifact-data/choix`,
      "PUT",
      {
        "Content-Type": "application/json",
        Cookie: cookie,
        Origin: new URL(page.links.version).origin,
        "Sec-Fetch-Site": "same-origin",
      },
      JSON.stringify({value: "direct"}),
    );
    clock.advance(accessLifetimeMilliseconds - 1_000);
    expect((await write()).status).toBe(200);
    clock.advance(1_000);
    expect((await write()).status).toBe(401);
  });

  test("a new lease issued by the open Review tab lets the page write after the first lease's time, and the saved values are still there", async () => {
    expect.hasAssertions();
    const first = await issueLease(owner);
    expect((await leaseWrite(first.baseUrl, "avant", "ecrit avec le premier bail")).status).toBe(200);

    clock.advance(10 * 60 * 1_000);
    const renewed = await issueLease(owner);
    expect(renewed.baseUrl).not.toBe(first.baseUrl);

    clock.advance(6 * 60 * 1_000);
    expect(clock.now().getTime()).toBeGreaterThan(Date.parse(first.expiresAt));
    expect((await leaseWrite(first.baseUrl, "apres", "premier bail")).status).toBe(401);
    expect((await leaseWrite(renewed.baseUrl, "apres", "ecrit avec le bail renouvele")).status).toBe(200);
    const read = await leaseRead(renewed.baseUrl);
    expect(listSchema.parse(await read.json()).entries.map(({key, value}) => [key, value])).toEqual([
      ["apres", "ecrit avec le bail renouvele"],
      ["avant", "ecrit avec le premier bail"],
    ]);
  });

  test("a page that is closed stops asking, so its last lease still runs out", async () => {
    expect.hasAssertions();
    const first = await issueLease(owner);
    clock.advance(10 * 60 * 1_000);
    const last = await issueLease(owner);
    clock.advance(accessLifetimeMilliseconds - 1_000);
    expect((await leaseWrite(last.baseUrl, "choix", "dernier instant")).status).toBe(200);
    clock.advance(1_000);
    expect((await leaseWrite(last.baseUrl, "choix", "trop tard")).status).toBe(401);
    expect((await leaseWrite(first.baseUrl, "choix", "trop tard")).status).toBe(401);
    expect((await leaseRead(last.baseUrl)).status).toBe(401);
  });

  test("a revoked lease stops at once, and the person who lost the share cannot get another", async () => {
    expect.hasAssertions();
    await share("comment");
    const members = membersSchema.parse(await (await fetch(`${server.baseUrl}/api/v1/members`, {
      headers: {Cookie: owner.header},
    })).json()).members;
    guestMemberId = members.find((member) => member.email === guestEmail)?.id ?? guestMemberId;

    const lease = await issueGuestLease();
    expect((await leaseWrite(lease.baseUrl, "choix", "avec le partage")).status).toBe(200);
    clock.advance(5 * 60 * 1_000);

    const removed = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/shares?email=${guestEmail}`,
      {headers: {Authorization: `Bearer ${installation.apiToken}`}, method: "DELETE"},
    );
    expect(removed.status).toBe(204);
    expect((await leaseWrite(lease.baseUrl, "choix", "apres le retrait")).status).toBe(401);
    expect((await leaseRead(lease.baseUrl)).status).toBe(401);
    const renewal = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/versions/${page.version.id}/preview-leases`,
      {headers: {Authorization: `Bearer ${guestCredential}`}, method: "POST"},
    );
    expect(renewal.status).toBe(404);
  });

  test("a permission lowered to read stops writes on a lease that is renewed", async () => {
    expect.hasAssertions();
    await share("comment");
    const members = membersSchema.parse(await (await fetch(`${server.baseUrl}/api/v1/members`, {
      headers: {Cookie: owner.header},
    })).json()).members;
    guestMemberId = members.find((member) => member.email === guestEmail)?.id ?? guestMemberId;
    const before = await issueGuestLease();
    expect((await leaseWrite(before.baseUrl, "choix", "avec comment")).status).toBe(200);
    await share("read");
    clock.advance(5 * 60 * 1_000);
    const renewed = await issueGuestLease();
    expect((await leaseWrite(renewed.baseUrl, "choix", "apres read")).status).toBe(403);
    expect((await leaseRead(renewed.baseUrl)).status).toBe(200);
  });

  async function issueLease(cookies: Cookies) {
    const response = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/versions/${page.version.id}/preview-leases`,
      {headers: mutationHeaders(server.baseUrl, cookies), method: "POST"},
    );
    expect(response.status).toBe(201);
    return leaseSchema.parse(await response.json());
  }

  async function issueGuestLease() {
    const response = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/versions/${page.version.id}/preview-leases`,
      {headers: {Authorization: `Bearer ${guestCredential}`}, method: "POST"},
    );
    expect(response.status).toBe(201);
    return leaseSchema.parse(await response.json());
  }

  function share(permission: "comment" | "read"): Promise<Response> {
    return fetch(`${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/shares`, {
      body: JSON.stringify({email: guestEmail, permission}),
      headers: {Authorization: `Bearer ${installation.apiToken}`, "Content-Type": "application/json"},
      method: "PUT",
    });
  }

  function leaseWrite(baseUrl: string, key: string, value: string): Promise<Response> {
    return fetchVersion(
      server,
      new URL(`/__artifact-data/${key}`, baseUrl).toString(),
      "PUT",
      new Headers({"Content-Type": "application/json", Origin: "null", "Sec-Fetch-Site": "cross-site"}),
      JSON.stringify({value}),
    );
  }

  function leaseRead(baseUrl: string): Promise<Response> {
    return fetchVersion(
      server,
      new URL("/__artifact-data", baseUrl).toString(),
      "GET",
      new Headers({Origin: "null", "Sec-Fetch-Site": "cross-site"}),
    );
  }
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
