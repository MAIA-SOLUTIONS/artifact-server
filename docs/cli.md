# Command-line interface

Agents normally publish through the [Artifact Server Skill](../skills/artifact-server/SKILL.md) or [MCP](./mcp.md). Use the CLI when you want to publish directly or run operator commands from a terminal.

A packaged release will provide the `artifactserver` command. Its download, verification, and `PATH` setup commands will be added on release day. Until then, run the examples from a source checkout by replacing `artifactserver` with `pnpm artifactserver`.

## Publish an artifact

Publish one finished file or a complete directory:

```sh
artifactserver publish ./report.pdf
artifactserver publish ./dist --public --name "Product prototype" --tag prototype
```

Publication returns JSON with these browser links:

| Link | Purpose |
| --- | --- |
| `links.latestReview` | Opens the artifact full screen with comments, always on the newest version. Share this link first. |
| `links.review` | Opens the same page pinned to this exact version. |
| `links.artifact` | The public stable link that follows the current version. It only works for public artifacts. |
| `links.version` | Opens the immutable raw version without the Artifact Server interface. |

## Use a remote server

Sign in once, save a named profile, and use it when publishing:

```sh
artifactserver auth login https://artifacts.example.com --name team
artifactserver publish ./dist --profile team
```

## Publish another version

Provide the artifact ID and expected current version:

```sh
artifactserver publish ./dist \
  --artifact art_example \
  --expected-version ver_example
```

The expected version prevents an old client from replacing a newer current pointer.

## Share an artifact with people

`--share email:permission` gives a person access to a new artifact as it is
published. Repeat the option for more people:

```sh
artifactserver publish ./dist \
  --name "Blog articles for December" \
  --share greg@example.com:comment \
  --share anna@example.com:read
```

| Permission | The person can |
| --- | --- |
| `read` | See the artifact and its versions. |
| `comment` | Also read and write comments. |
| `edit` | Also publish a new version of this artifact. |

The email is lowercased and need not belong to someone who has signed in yet.
The publishing credential must be an owner or carry `artifact:manage:any` or
`artifact:share`; otherwise the publication is refused before anything is stored.
`--share` applies only to a new artifact; it is refused together with
`--artifact`. Shares of an existing artifact change in Share, in Settings, or
through `/api/v1/artifacts/:id/shares`.

## Move an artifact to another project

```sh
artifactserver move art_example --project prj_destination --from-project prj_source
artifactserver move art_example --project prj_destination --expected-version ver_example
```

The artifact keeps its identifier, versions, comments, shares and links; only
its project changes. Give `--expected-version` (the current version ID), or
`--from-project` so the command reads it. The credential must be an owner or
carry `artifact:manage:any`. The same action is `POST
/api/v1/artifacts/:id/move` with `{projectId, expectedCurrentVersionId}`.

## Page data

```sh
artifactserver data list art_example
artifactserver data get art_example reponse-12
artifactserver data set art_example reponse-12 --json '{"choix":"valider"}'
artifactserver data set art_example consigne --file consigne.json
artifactserver data delete art_example reponse-12
```

Reads and writes the values an interactive page saved on the server with
`window.artifactData` (never `localStorage`), so a script can read the choices of a
page or prepare and reset them. Every command prints the JSON answer
(`entries`, or one `entry` with `value`, `revision`, `updatedAt` and `updatedBy`).
`set` takes the value from exactly one of `--json` or `--file`, and checks that it
is valid JSON before any request. The artifact identifier is enough; `--project`
only checks the project. Reading needs `artifact:read`; writing needs an owner, a
key with `comment:write`, or `artifact:manage:any`. The same data is
`/api/v1/artifacts/:id/data[/:key]` (`PUT` takes `{"value": ...}`).

Run `artifactserver --help` or `artifactserver <command> --help` for the complete command reference.
