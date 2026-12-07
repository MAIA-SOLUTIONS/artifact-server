import {Effect, Redacted} from "effect";
import {afterEach, beforeEach, describe, expect, test} from "vitest";
import {z} from "zod";

import type {BearerCredentialVerifier} from
  "../../src/application/authentication.js";
import {AuthenticationRequired} from "../../src/core/errors.js";
import type {Principal} from "../../src/core/identity.js";
import {
  commitStagedUpload,
  createStagedUpload,
  publishNew,
  type PublishResponse,
  type TestSiteFile,
  uploadStagedFile,
} from "../support/publishing.js";
import {
  apiHeaders,
  createTestInstallation,
  removeTestInstallation,
  type RunningTestServer,
  startTestServer,
  type TestInstallation,
} from "../support/runtime-harness.js";

const guestEmail = "greg@example.test";
const guestCredential = "sharing-guest-greg";
const strangerCredential = "sharing-guest-stranger";
const editorWithoutShareCredential = "sharing-key-create-only";
const shareKeyCredential = "sharing-key-share";
const manageKeyCredential = "sharing-key-manage";

const guestPrincipal = (credential: string, id: string, email: string): Principal => ({
  authorizedByPrincipalId: null,
  capabilities: [],
  displayName: credential,
  email,
  id,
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
const principals: ReadonlyMap<string, Principal> = new Map([
  [guestCredential, guestPrincipal(guestCredential, "member_greg", guestEmail)],
  [
    strangerCredential,
    guestPrincipal(strangerCredential, "member_stranger", "stranger@example.test"),
  ],
  [editorWithoutShareCredential, servicePrincipal("service:create-only", [
    "artifact:create",
    "artifact:publish:any",
    "artifact:read",
  ])],
  [shareKeyCredential, servicePrincipal("service:share", [
    "artifact:read",
    "artifact:share",
  ])],
  [manageKeyCredential, servicePrincipal("service:manage", [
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

const pageSchema = z.object({
  artifacts: z.array(z.object({
    artifact: z.object({id: z.string(), name: z.string()}).loose(),
  }).loose()),
}).transform(({artifacts}) => ({items: artifacts.map(({artifact}) => artifact)}));
const sharesSchema = z.object({
  artifactId: z.string(),
  shares: z.array(z.object({
    email: z.string(),
    permission: z.enum(["read", "comment", "edit"]),
  }).loose()),
});

describe("sharing an artifact with a person", () => {
  let installation: TestInstallation;
  let server: RunningTestServer;
  let read: PublishResponse;
  let comment: PublishResponse;
  let edit: PublishResponse;
  let unshared: PublishResponse;
  let publicLink: PublishResponse;

  beforeEach(async () => {
    installation = await createTestInstallation();
    server = await startTestServer(installation, {
      externalApiBearerVerifier: verifier,
    });
    const publish = async (name: string, accessSetting: "account_required" | "public_link") =>
      (await publishNew(server, installation, {
        accessSetting,
        content: `<!doctype html><title>${name}</title>`,
        idempotencyKey: `sharing-fixture-${name}`.padEnd(24, "-"),
        name,
      })).body;
    read = await publish("Read page", "account_required");
    comment = await publish("Comment page", "account_required");
    edit = await publish("Edit page", "account_required");
    unshared = await publish("Unshared page", "account_required");
    publicLink = await publish("Public page", "public_link");
    await setShare(installation.apiToken, read, " Greg@Example.TEST ", "read");
    await setShare(installation.apiToken, comment, guestEmail, "comment");
    await setShare(installation.apiToken, edit, guestEmail, "edit");
  });

  afterEach(async () => {
    await server.stop();
    await removeTestInstallation(installation);
  });

  test("SHR-001-B: a guest lists and opens only the pages shared with their email", async () => {
    expect.hasAssertions();
    const listed = await get(guestCredential, "/api/v1/artifacts");
    expect(listed.status).toBe(200);
    const names = pageSchema.parse(await listed.json()).items.map((item) => item.name);
    expect(names.toSorted()).toEqual(["Comment page", "Edit page", "Read page"]);

    const statuses = await Promise.all([read, comment, edit].flatMap((page) => [
      get(guestCredential, `/api/v1/artifacts/${page.artifact.id}`),
      get(guestCredential, `/api/v1/artifacts/${page.artifact.id}/versions`),
    ]));
    expect(statuses.map((response) => response.status)).toEqual([200, 200, 200, 200, 200, 200]);
    const viewerPermissions = await Promise.all([read, comment, edit].map(async (page) =>
      z.object({viewerPermission: z.string().nullable()}).parse(
        await (await get(guestCredential, `/api/v1/artifacts/${page.artifact.id}`)).json(),
      ).viewerPermission));
    expect(viewerPermissions).toEqual(["read", "comment", "edit"]);
    const ownerView = z.object({viewerPermission: z.string().nullable()}).parse(
      await (await get(installation.apiToken, `/api/v1/artifacts/${read.artifact.id}`)).json(),
    );
    expect(ownerView.viewerPermission).toBeNull();
    const hidden = await Promise.all([unshared, publicLink].flatMap((page) => [
      get(guestCredential, `/api/v1/artifacts/${page.artifact.id}`),
      get(guestCredential, `/api/v1/artifacts/${page.artifact.id}/versions`),
    ]));
    expect(hidden.map((response) => response.status)).toEqual([404, 404, 404, 404]);

    const owner = await get(installation.apiToken, "/api/v1/artifacts");
    expect(pageSchema.parse(await owner.json()).items).toHaveLength(5);
  });

  test("SHR-001-F: a guest with no share sees an empty list and cannot prepare uploads", async () => {
    expect.hasAssertions();
    const listed = await get(strangerCredential, "/api/v1/artifacts");
    expect(listed.status).toBe(200);
    expect(pageSchema.parse(await listed.json()).items).toEqual([]);
    const file = testHtml("stranger");
    const planned = await fetch(`${server.baseUrl}/api/v1/uploads`, {
      body: JSON.stringify({
        entryPath: file.path,
        files: [await declared(file)],
        routingMode: "static",
      }),
      headers: bearer(strangerCredential),
      method: "POST",
    });
    expect(planned.status).toBe(403);
  });

  test("SHR-002-F: read lets a guest see but not comment, comment lets them comment, neither lets them publish", async () => {
    expect.hasAssertions();
    const commentOn = (page: PublishResponse, key: string) =>
      fetch(
        `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}` +
          `/versions/${page.version.id}/comments`,
        {
          body: JSON.stringify({body: "A remark.", path: "index.html"}),
          headers: bearer(guestCredential, key),
          method: "POST",
        },
      );
    expect((await commentOn(read, "sharing-comment-read-0001")).status).toBe(403);
    expect((await commentOn(comment, "sharing-comment-comm-0001")).status).toBe(201);
    expect((await commentOn(edit, "sharing-comment-edit-0001")).status).toBe(201);
    expect((await commentOn(unshared, "sharing-comment-none-0001")).status).toBe(404);

    const readComments = await get(
      guestCredential,
      `/api/v1/artifacts/${read.artifact.id}/comments`,
    );
    expect(readComments.status).toBe(200);
    const hiddenComments = await get(
      guestCredential,
      `/api/v1/artifacts/${unshared.artifact.id}/comments`,
    );
    expect(hiddenComments.status).toBe(404);

    const toRead = await guestPublishVersion(comment, "sharing-version-comment-1");
    expect(toRead.status).toBe(403);
    const toUnshared = await guestPublishVersion(unshared, "sharing-version-none-0001");
    expect(toUnshared.status).toBe(404);
  });

  test("SHR-002-B: edit lets a guest publish a new version of that page only, never a new page", async () => {
    expect.hasAssertions();
    const published = await guestPublishVersion(edit, "sharing-version-edit-00001");
    expect(published.status).toBe(201);

    const file = testHtml("new page");
    const planned = await createUploadAs(guestCredential, file);
    await uploadStagedFile(
      {...installation, apiToken: guestCredential},
      planned.files[0] ?? failure("The upload plan has no file."),
      file.bytes,
    );
    const created = await fetch(planned.commitUrl, {
      body: JSON.stringify({target: {
        accessSetting: "account_required",
        kind: "new_artifact",
        name: "Guest page",
      }}),
      headers: bearer(guestCredential, "sharing-new-page-by-guest-1"),
      method: "POST",
    });
    expect(created.status).toBe(403);

    await setShare(installation.apiToken, edit, guestEmail, "comment");
    const downgraded = await guestPublishVersion(edit, "sharing-version-edit-00002");
    expect(downgraded.status).toBe(403);
  });

  test("SHR-003-F: a guest never creates, changes, or reads shares, and never changes a page's settings", async () => {
    expect.hasAssertions();
    const base = `/api/v1/artifacts/${edit.artifact.id}/shares`;
    expect((await get(guestCredential, base)).status).toBe(403);
    const put = await fetch(`${server.baseUrl}${base}`, {
      body: JSON.stringify({email: guestEmail, permission: "edit"}),
      headers: bearer(guestCredential),
      method: "PUT",
    });
    expect(put.status).toBe(403);
    const del = await fetch(`${server.baseUrl}${base}?email=${guestEmail}`, {
      headers: bearer(guestCredential),
      method: "DELETE",
    });
    expect(del.status).toBe(403);
    const tags = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${edit.artifact.id}/tags`,
      {
        body: JSON.stringify({
          expectedCurrentVersionId: edit.version.id,
          tags: ["x"],
        }),
        headers: bearer(guestCredential, "sharing-tags-by-guest-0001"),
        method: "PATCH",
      },
    );
    expect(tags.status).toBe(403);
    const visibility = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${edit.artifact.id}/access`,
      {
        body: JSON.stringify({
          accessSetting: "public_link",
          expectedCurrentVersionId: edit.version.id,
        }),
        headers: bearer(guestCredential, "sharing-access-by-guest-001"),
        method: "PATCH",
      },
    );
    expect(visibility.status).toBe(403);
  });

  test("SHR-004-B: removing a share or lowering it takes effect on the next request", async () => {
    expect.hasAssertions();
    const removed = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${read.artifact.id}/shares?email=${guestEmail}`,
      {headers: bearer(installation.apiToken), method: "DELETE"},
    );
    expect(removed.status).toBe(204);
    expect((await get(guestCredential, `/api/v1/artifacts/${read.artifact.id}`)).status)
      .toBe(404);
    const names = pageSchema.parse(
      await (await get(guestCredential, "/api/v1/artifacts")).json(),
    ).items.map((item) => item.name);
    expect(names).not.toContain("Read page");

    await setShare(installation.apiToken, comment, guestEmail, "read");
    const commentAfterLowering = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${comment.artifact.id}` +
        `/versions/${comment.version.id}/comments`,
      {
        body: JSON.stringify({body: "Too late.", path: "index.html"}),
        headers: bearer(guestCredential, "sharing-after-lowering-0001"),
        method: "POST",
      },
    );
    expect(commentAfterLowering.status).toBe(403);
  });

  test("SHR-003-B: only owners and keys that carry the right to share can change a share", async () => {
    expect.hasAssertions();
    const base = `/api/v1/artifacts/${unshared.artifact.id}/shares`;
    const put = (credential: string) => fetch(`${server.baseUrl}${base}`, {
      body: JSON.stringify({email: "newcomer@example.test", permission: "read"}),
      headers: bearer(credential),
      method: "PUT",
    });
    expect((await put(editorWithoutShareCredential)).status).toBe(403);
    expect((await put(shareKeyCredential)).status).toBe(200);
    expect((await put(manageKeyCredential)).status).toBe(200);
    expect((await put(installation.apiToken)).status).toBe(200);

    const listed = await get(installation.apiToken, base);
    expect(sharesSchema.parse(await listed.json()).shares).toEqual([
      expect.objectContaining({email: "newcomer@example.test", permission: "read"}),
    ]);
    const invalid = await fetch(`${server.baseUrl}${base}`, {
      body: JSON.stringify({email: "not-an-email", permission: "read"}),
      headers: bearer(installation.apiToken),
      method: "PUT",
    });
    expect(invalid.status).toBe(422);
    const badPermission = await fetch(`${server.baseUrl}${base}`, {
      body: JSON.stringify({email: "a@example.test", permission: "owner"}),
      headers: bearer(installation.apiToken),
      method: "PUT",
    });
    expect(badPermission.status).toBe(422);
  });

  test("SHR-005-B SHR-005-F: the share list given at publication is applied, and refused without the right to share", async () => {
    expect.hasAssertions();
    const file = testHtml("with shares");
    const planned = await createStagedUpload(server, installation, file.path, [file]);
    await uploadStagedFile(installation, planned.body.files[0] ?? failure("No file."), file.bytes);
    const published = await commitStagedUpload(
      installation,
      planned.body,
      "sharing-publish-with-share-1",
      {
        accessSetting: "account_required",
        kind: "new_artifact",
        name: "Shared at publication",
        share: [
          {email: "Anna@Example.test", permission: "comment"},
          {email: "bob@example.test", permission: "read"},
        ],
      },
    );
    expect(published.response.status).toBe(201);
    const listed = await get(
      installation.apiToken,
      `/api/v1/artifacts/${published.body.artifact.id}/shares`,
    );
    expect(sharesSchema.parse(await listed.json()).shares.map(
      ({email, permission}) => `${email}:${permission}`,
    ).toSorted()).toEqual(["anna@example.test:comment", "bob@example.test:read"]);

    const refusedPlan = await createUploadAs(editorWithoutShareCredential, file);
    await uploadStagedFile(
      {...installation, apiToken: editorWithoutShareCredential},
      refusedPlan.files[0] ?? failure("No file."),
      file.bytes,
    );
    const refused = await fetch(refusedPlan.commitUrl, {
      body: JSON.stringify({target: {
        accessSetting: "account_required",
        kind: "new_artifact",
        name: "Refused share",
        share: [{email: "anna@example.test", permission: "read"}],
      }}),
      headers: bearer(editorWithoutShareCredential, "sharing-publish-refused-0001"),
      method: "POST",
    });
    expect(refused.status).toBe(403);
    const names = pageSchema.parse(
      await (await get(installation.apiToken, "/api/v1/artifacts")).json(),
    ).items.map((item) => item.name);
    expect(names).not.toContain("Refused share");
  });

  async function setShare(
    credential: string,
    page: PublishResponse,
    email: string,
    permission: "comment" | "edit" | "read",
  ): Promise<void> {
    const response = await fetch(
      `${server.baseUrl}/api/v1/artifacts/${page.artifact.id}/shares`,
      {
        body: JSON.stringify({email, permission}),
        headers: bearer(credential),
        method: "PUT",
      },
    );
    if (response.status !== 200) {
      throw new Error(`Sharing failed with ${response.status}.`);
    }
  }

  function get(credential: string, pathname: string): Promise<Response> {
    return fetch(`${server.baseUrl}${pathname}`, {headers: bearer(credential)});
  }

  function bearer(credential: string, idempotencyKey?: string): Headers {
    return apiHeaders(
      {...installation, apiToken: credential},
      idempotencyKey ?? "sharing-default-key-0001",
    );
  }

  async function createUploadAs(
    credential: string,
    file: TestSiteFile,
  ): Promise<{
    commitUrl: string;
    files: {method: "PUT"; path: string; size: number; uploadUrl: string}[];
  }> {
    const response = await fetch(`${server.baseUrl}/api/v1/uploads`, {
      body: JSON.stringify({
        entryPath: file.path,
        files: [await declared(file)],
        routingMode: "static",
      }),
      headers: bearer(credential),
      method: "POST",
    });
    if (response.status !== 201) {
      throw new Error(`The upload plan failed with ${response.status}.`);
    }
    return z.object({
      commitUrl: z.string(),
      files: z.array(z.object({
        method: z.literal("PUT"),
        path: z.string(),
        size: z.number(),
        uploadUrl: z.string(),
      })),
    }).parse(await response.json());
  }

  async function guestPublishVersion(
    page: PublishResponse,
    idempotencyKey: string,
  ): Promise<Response> {
    const file = testHtml(`next ${idempotencyKey}`);
    const planned = await fetch(`${server.baseUrl}/api/v1/uploads`, {
      body: JSON.stringify({
        entryPath: file.path,
        files: [await declared(file)],
        routingMode: "static",
      }),
      headers: bearer(guestCredential),
      method: "POST",
    });
    if (planned.status !== 201) return planned;
    const plan = z.object({
      commitUrl: z.string(),
      files: z.array(z.object({uploadUrl: z.string()})),
    }).parse(await planned.json());
    const uploaded = await fetch(plan.files[0]?.uploadUrl ?? failure("No file."), {
      body: new Blob([new Uint8Array(file.bytes)]),
      headers: {Authorization: `Bearer ${guestCredential}`},
      method: "PUT",
    });
    expect(uploaded.status).toBe(200);
    return fetch(plan.commitUrl, {
      body: JSON.stringify({target: {
        artifactId: page.artifact.id,
        expectedCurrentVersionId: page.version.id,
        kind: "new_version",
      }}),
      headers: bearer(guestCredential, idempotencyKey),
      method: "POST",
    });
  }
});

function testHtml(label: string): TestSiteFile {
  return {
    bytes: new TextEncoder().encode(`<!doctype html><title>${label}</title>`),
    mediaType: "text/html; charset=utf-8",
    path: "index.html",
  };
}

async function declared(file: TestSiteFile) {
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(file.bytes));
  return {
    mediaType: file.mediaType,
    path: file.path,
    sha256: Buffer.from(digest).toString("hex"),
    size: file.bytes.byteLength,
  };
}

function failure(message: string): never {
  throw new Error(message);
}
