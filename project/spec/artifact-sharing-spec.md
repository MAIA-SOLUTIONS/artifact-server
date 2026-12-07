# Sharing an artifact with a person

**Status:** Accepted; local behavior verified. Postgres, packaged deployment, and browser evidence remain to be recorded.
**Date:** December 7, 2026
**Companion documents:** [OIDC automatic browser admission](./oidc-auto-admission-spec.md),
[Conformance ledger](./conformance.yml)

## Purpose

An installation can show one artifact to one person without making the person a
member of everything. Owners (the `administrator` role) see and manage every
artifact. A guest (the `guest` role) sees only the artifacts shared with their
email, at the permission given. The legacy `member` role stays in the code for
compatibility and is no longer offered by the screens.

## Model

| Concept | Rule |
| --- | --- |
| Share | One row per artifact and email: `(artifact, email, permission, created by, created at, updated at)`. The email is lowercase and need not belong to a person who has signed in. |
| Permission | `read` sees the artifact and its versions. `comment` also reads and writes comments. `edit` also publishes a new version of that artifact. Each includes the one before. |
| Guest | Lists only shared artifacts, never creates an artifact or a project, never changes visibility, tags, versions, or shares, never uses agents, dispatches, or git history. A guest with no share sees an empty list. |
| Right to share | Owners, and service keys carrying `artifact:manage:any` or `artifact:share`. Nobody else creates, changes, or removes a share. |
| Public link | Unchanged and independent: a `public_link` artifact stays public, and a guest does not list it without a share. |

An artifact a guest has no share on answers as a missing artifact (404). A guest
whose share is lower than the operation needs is refused (403).

Sharing with an email that has no member invites it: the address is admitted as an
active guest, so it appears under Settings > Members and can sign in. A member who
is inactive is not reactivated by a share.

## Effect on open sessions

Removing a share ends the person's content sessions and bootstraps for that
artifact. Deactivating a person, or turning a person into a guest, ends every
content session they hold. Permissions are read from storage on each request, so
lowering a share applies to the next request.

## Admission

`ARTIFACT_SERVER_OIDC_AUTO_ADMIT_ROLE` (`guest` or `member`, default `member`)
sets the role of a person admitted by their first browser login. The first
administrator bootstrap is unchanged. A guest cannot hold a member-bound API key.

## Interfaces

| Surface | Contract |
| --- | --- |
| HTTP | `GET`, `PUT` (`{email, permission}`), and `DELETE` (`?email=` or `{email}`) on `/api/v1/artifacts/:id/shares`. `GET /api/v1/members` adds `sharedArtifactCount`. `POST /api/v1/members` and `POST /api/v1/members/:id/role` accept `guest`. A `new_artifact` commit target accepts `share: [{email, permission}]`. |
| MCP | `artifact_share_list`, `artifact_share_set`, `artifact_share_remove`; `share` on the `new_artifact` target of `artifact_commit_upload`. |
| CLI | `artifactserver publish ... --share email:permission`, repeatable, for a new artifact only. |
| Storage | The Cloudflare Worker deployment (D1) does not implement sharing. Table `artifact_shares` in SQLite (schema 14) and Postgres (migration 13); the member role check accepts `guest`. Existing rows are untouched. |

## Conformance requirements

| ID | Test |
| --- | --- |
| SHR-001-B | A guest lists and opens exactly the artifacts shared with their email. |
| SHR-001-F | A guest without a share sees an empty list, a missing-artifact answer on any other artifact, and cannot prepare an upload. |
| SHR-002-B | An `edit` share lets a guest publish a new version of that artifact. |
| SHR-002-F | `read` cannot comment, `comment` cannot publish, no share cannot publish, and a guest never creates an artifact. |
| SHR-003-B | Owners and keys carrying the right to share create, change, and remove shares; invalid emails and permissions are rejected. |
| SHR-003-F | A guest never reads, creates, changes, or removes a share and never changes visibility or tags. |
| SHR-004-B | Removing or lowering a share applies on the next request. |
| SHR-004-F | Deactivating a person ends every content session they hold. |
| SHR-005-B | A share list given at publication is applied to the new artifact. |
| SHR-005-F | Without the right to share, a publication that carries a share list is refused and publishes nothing. |
| SHR-006-B | Sharing with an unknown email invites a guest who appears with a page count. |
| SHR-006-F | A person can be admitted as a guest; a guest cannot hold a member-bound API key. |
| SHR-007-B | A configured admission role makes the first login a guest. |
| SHR-007-F | Only `guest` or `member` is accepted as the admission role. |
| SHR-008-B | An existing SQLite installation gains the guest role without losing a member, binding, or session. |
| SHR-008-F | The rebuilt member table leaves no broken foreign key. |
| SHR-009-B | MCP shares at commit and lists, changes, and removes shares. |
| SHR-009-F | MCP refuses an invalid email. |
| SHR-010-B | The CLI publishes with `--share`. |
| SHR-010-F | The CLI refuses a malformed share and `--share` on a new version. |
| SHR-011-B | The authorization policy lets a guest list, read, and comment, and lets owners and sharing keys share. |
| SHR-011-F | The authorization policy refuses a guest creation, management, dispatch, and version publication, and refuses sharing to guests, members, and creators. |
