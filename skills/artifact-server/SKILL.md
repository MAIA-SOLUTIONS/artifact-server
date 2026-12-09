---
name: artifact-server
description: Publish, review, organize, and share work with Artifact Server, or operate an installation when the user explicitly requests administrator work. Use for Artifact Server links, files or sites to upload, project, artifact, version, tag, sharing, or comment work, connection help, and explicit install, deploy, upgrade, backup, restore, or repair requests. Do not use for unrelated package publishing or for building software that the user did not ask to store in Artifact Server.
---

# Artifact Server

Use one skill for Artifact Server work. Route the request before loading detailed
instructions.

## Route the request

- For publishing, updating, opening, sharing, commenting, tagging, comparing,
  restoring an artifact version, reading or resetting what a page saved, or managing projects, read
  [artifact operations](references/artifact-operations.md). Read
  [target selection](references/target-selection.md) when the server or project
  is not already exact.
- For an explicit request to install, deploy, upgrade, reconfigure, back up,
  restore, inspect, repair, or delete an Artifact Server installation, read
  [server operations](references/server-operations.md). Do not load or follow
  administrator instructions for routine artifact work.
- Read [failures and compatibility](references/failures-and-compatibility.md)
  only after a failure, incompatibility, authentication problem, or ambiguous
  target.

If a request includes both artifact work and server administration, keep the
steps separate and state which installation is affected before changing it.

## Keep these boundaries

- Use the installed `artifactserver` CLI for files on the user's machine. Use
  the connected Artifact Server MCP for work that needs only server data.
- Never replace a real file with inline HTML, base64, invented bytes, or a local
  path sent to a remote MCP server.
- Never read, print, request in chat, or write bearer tokens, API keys, cookies,
  or refresh tokens. The one exception is the `as_upg_` upload grant that
  `artifact_create_upload` returns: use it only in the `Authorization` header of
  that upload's file PUTs, and never print it, repeat it in chat, or store it.
- Keep public sharing off unless the user explicitly requests it.
- A page where a person makes choices or writes text must save them with page
  data (`<script src="/__artifact-data.js">`, `artifactData.set`), never with
  `localStorage`. Read them with `artifact_data_list` or `artifact_data_get`
  instead of asking the person to copy and paste; details in
  [artifact operations](references/artifact-operations.md).
- Verify success from structured CLI, MCP, HTTP, or deployment health results.
  Never infer success from a command that merely started.

## Report the result

After publication, give the full-screen review-and-comment link `links.latestReview`
first: it always shows the newest version, so the person's tab stays current when
you publish again. `links.review` pins one exact version; give it only on request.
Never give `/artifacts/<id>` (`links.artifact`) for a private artifact: it only
works for public ones. Give the raw immutable artifact link next when it is useful. Include the server,
project ID, artifact ID, and exact version ID in technical details rather than
making the user reconstruct them.
