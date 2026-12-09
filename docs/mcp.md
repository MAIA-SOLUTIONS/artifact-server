# Connect AI agents with MCP

Artifact Server exposes one MCP endpoint at `POST /mcp`. MCP uses the same product operations and permissions as the CLI and HTTP API.

## Connect a local client

Run the automatic connection command:

```sh
artifactserver connect
```

If more than one supported client is installed, select one client:

```sh
artifactserver connect codex
artifactserver connect claude
artifactserver connect cursor
artifactserver connect vscode
```

Inspect or remove a managed connection:

```sh
artifactserver doctor codex
artifactserver disconnect codex
```

The command registers a local stdio bridge. The bridge starts or locates the local service and handles its private credential.

The credential does not appear in client configuration, command output, or startup logs.

## Connect to a team server

Add the exact MCP address to the client:

```text
https://artifacts.example.com/mcp
```

The client opens the configured identity provider. Complete browser authorization, then return to the client.

The access token is valid for that exact `/mcp` resource. A token for another installation or application resource does not qualify.

## Publish from an agent

MCP sends metadata and small results. Artifact files use the staged upload API.

An agent uses this sequence:

1. Call `artifact_capabilities` to read limits and available features.
2. Call `artifact_create_upload` with each path, size, media type, and SHA-256 fingerprint.
3. Upload each file to its returned opaque upload URL.
4. Call `artifact_commit_upload` with the publication target and idempotency key.

When the agent publishes a new version, it first reads the current version ID. It sends that ID as `expectedCurrentVersionId`.

## Use the publication result

Every successful publication returns structured data and a short text summary.

```json
{
  "links": {
    "latestReview": "https://artifacts.example.com/review?artifact=art_example&project=prj_example&view=focus",
    "review": "https://artifacts.example.com/review?...&version=ver_example&view=focus",
    "artifact": "https://artifacts.example.com/artifacts/art_example",
    "version": "https://ver-example.content.example.com/"
  }
}
```

The server instructions tell the agent to share `links.latestReview` first. This link opens the artifact full screen with comments and has no `version` parameter, so the page always shows the newest version: a tab or bookmark the person keeps follows later publications on its own.

`links.review` is the same page pinned to this exact version (it carries `version=`); give it only when the person asks for that exact version. `links.version` opens the immutable raw artifact without the Artifact Server interface.

`links.artifact` (`/artifacts/<id>`) only answers for artifacts whose access is a public link; for a private artifact it returns `CONTENT_NOT_PUBLIC`. Agents must not hand it to a person for a private artifact.

The agent must not place bootstrap URLs, access tokens, or credentials in chat.

Read operations use the same link roles. `artifact_get.links.latestReview` and
`artifact_open.latestReviewUrl` open the newest version in full-screen Review and
are the links to hand people. `artifact_get.current.links.review` opens the
current exact version, `artifact_open.reviewUrl` the selected exact version, and
`artifact_open.browserUrl` its raw immutable content.

## Tool groups

| Group | Tools |
| --- | --- |
| Discovery | `artifact_capabilities` |
| Projects | `project_list`, `project_create`, `project_rename`, `project_archive`, `project_unarchive` |
| Artifacts | `artifact_list`, `artifact_get`, `artifact_open`, `artifact_version_list`, `artifact_diff` |
| Publication | `artifact_create_upload`, `artifact_commit_upload` |
| Management | `artifact_set_visibility`, `artifact_set_tags`, `artifact_move`, `artifact_restore_version`, `artifact_delete` |
| Sharing | `artifact_share_list`, `artifact_share_set`, `artifact_share_remove` |
| Page data | `artifact_data_list`, `artifact_data_get`, `artifact_data_set`, `artifact_data_delete` |
| Comments | `comment_list`, `comment_get`, `comment_create`, `comment_reply`, `comment_update`, `comment_resolve`, `comment_delete` |
| Git history planning | `project_git_history_status`, `project_git_history_estimate` |

Linked-artifact tools appear only when the deployment enables linked artifacts.

## Move an artifact to another project

`artifact_move` files an existing artifact under another project: `{artifactId,
targetProjectId, expectedCurrentVersionId, idempotencyKey?}`. The artifact keeps
its identifier, versions, comments, shares, content tokens and links; only its
project changes, and the action history records a `move`. It needs an owner or a
key carrying `artifact:manage:any`. The destination must exist and not be
archived. A conflict (409) means the artifact has a newer version or its comments
are held by an agent dispatch that is not delivered yet. Moving to the project the
artifact is already in changes nothing.

The HTTP equivalent is `POST /api/v1/artifacts/:artifactId/move` with
`{projectId, expectedCurrentVersionId}` and an optional `Idempotency-Key` header.

## Share with specific people

An owner (or a key carrying `artifact:manage:any` or `artifact:share`) can share
one artifact with people by email. A share has one permission: `read` (see the
artifact and its versions), `comment` (also read and write comments), or `edit`
(also publish a new version of that artifact). The person need not have signed in
yet; the share follows their lowercase email.

- At publication, pass `share: [{email, permission}]` in the `new_artifact` target of
  `artifact_commit_upload`. It sits on the commit because the commit creates the
  artifact. Without the right to share, the commit fails before anything is stored.
- On an existing artifact, `artifact_share_list` lists the shares,
  `artifact_share_set` creates a share or changes its permission in place, and
  `artifact_share_remove` removes it. Removing a share also ends the pages the
  person already has open.

The HTTP equivalents are `GET`, `PUT` (`{email, permission}`), and `DELETE`
(`?email=`) on `/api/v1/artifacts/:artifactId/shares`.

## Page data: what a page saves on the server

A page where a person makes choices or writes text (validating answers, filling a
form, leaving a "consigne" for the bot) must keep them with **page data**, never
with `localStorage` or `sessionStorage`. Browser storage stays in one browser and
every version is served from its own origin, so it is lost when the agent
publishes a new version, and the agent can never read it. Page data is stored on
the server, tied to the **artifact** (not to a version), so it survives every new
version, and the agent reads it with a tool instead of asking the person to copy
and paste. Comments stay the way to comment on a page; page data is for the
page's own state.

### In the page

```html
<script src="/__artifact-data.js"></script>
<script>
  const saved = await artifactData.get("reponse-12");            // value, or undefined
  await artifactData.set("reponse-12", {choix: "valider"});     // any JSON value
  const all = await artifactData.list();                         // [{key, value, revision, updatedAt, updatedBy}]
  await artifactData.remove("reponse-12");
</script>
```

Load it with a classic `<script src>` tag, and save at each change rather than at
the end: a failed write rejects with an `artifactData.ArtifactDataError`
(`status`, `code`). The browser only sees values of the page it is on, from its
own origin; the list is read when the page opens, so a page restores its state
after a reload or after the agent published a new version.

The script talks to `/__artifact-data` on the origin it came from. The same
routes can be called without the script (every body is `{"value": <JSON>}`, answers
carry `{artifactId, entry}` or `{artifactId, entries}`):

| Route (page origin) | Effect |
| --- | --- |
| `GET /__artifact-data` | Every entry. |
| `GET /__artifact-data/<key>` | One entry, or 404 `ARTIFACT_DATA_NOT_FOUND`. |
| `PUT /__artifact-data/<key>` | Save `{"value": ...}` (`Content-Type: application/json`). |
| `DELETE /__artifact-data/<key>` | Remove the key; 204 even when it was not there. |

Every entry carries `revision` (writes of that key), `updatedAt`, and
`updatedBy: {name, principalId}`. The path `/__artifact-data*` is reserved on
every content host: a published file with that path is not served.

Rules the page code can rely on:

- **Who may read and write.** The person who opened the page, through the content
  session the browser already holds (or, inside Review, the lease in the host
  name). Reading needs the right to see the page; writing needs at least the right
  to comment (owner, administrator, or a `comment` or `edit` share). A guest with a
  `read` share can read and gets 403 on a write. A public page opened without a
  session cannot read or write (401): page data is not made public by the link.
- **Same origin only.** Cookie requests must come from the page itself
  (`Sec-Fetch-Site: same-origin`, `Origin` equal to the page host, `Content-Type:
  application/json` for writes); another page of the same domain is refused (403).
- **Session length.** The access of a page lasts 15 minutes from the moment it is
  issued and the server never extends it by use. Inside Review, when a request
  answers 401 the script asks the open Review tab, which holds the person's
  session, for a new lease and repeats the request once, so a page that stays open
  keeps working; a closed page cannot ask and loses its access. If Review does not
  renew, the call rejects with `ArtifactDataError` code `SESSION_EXPIRED`. A page
  opened straight on its host (raw link) has no tab to ask: after 15 minutes it
  answers 401 until the person opens it again from Artifact Server.
- **Limits.** A key has 1 to 128 characters (letters, digits, and `_ . : @ ~ -`,
  starting with a letter, a digit, or `_`), a value is at most 262144 bytes of JSON, a page
  holds at most 500 keys; past a limit the answer is 413
  `ARTIFACT_DATA_LIMIT_EXCEEDED`. `artifact_capabilities.pageData` reports them.
- **Last write wins.** There is no merge: write the part of the state that belongs
  to one key under that key.

### For the agent

`artifact_data_list {artifactId}` returns every saved entry, `artifact_data_get
{artifactId, key}` one entry, `artifact_data_set {artifactId, key, value}`
prepares or resets a value (the page and the person see it at once), and
`artifact_data_delete {artifactId, key}` removes a key. The artifact identifier is
enough. Reading needs `artifact:read`; writing needs an owner, a key with
`comment:write`, or `artifact:manage:any`; a guest key follows its share. Every
write adds one `data_set` or `data_delete` line to the action history.

The HTTP equivalents are `GET /api/v1/artifacts/:artifactId/data`, and `GET`,
`PUT` (`{"value": ...}`) and `DELETE` on
`/api/v1/artifacts/:artifactId/data/:key`.

Page data is stored in SQLite and PostgreSQL. A page moved to another project
keeps its data, and deleting a page erases it. The Cloudflare D1 deployment refuses
page data explicitly.

`project_set_git_history` enables one project only after an authorized caller confirms a fresh estimate. Provider configuration alone copies nothing. Agents should report the returned project state and must not describe `waiting`, `degraded`, or `budget-limited` history as ready.

## Install the Artifact Server skill

Install the portable Agent Skill:

```sh
npx skills add plannotator/artifact-server
```

The skill routes artifact work and explicit server-administration work to separate internal instructions. It uses the CLI for files on the developer machine and MCP for server data and agent-held context.

In clients that expose installed skills as slash commands, publish finished work with a request such as:

```text
/artifact-server upload that HTML design doc
```

The agent returns the full-screen review link first so the recipient can view and comment on the exact version.

Read the [MCP product baseline](../project/spec/artifact-server-mcp-baseline.md) for the protocol and authorization contracts.
