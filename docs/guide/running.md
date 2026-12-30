# Running a factory

This factory runs on one always-on machine with Bun, Postgres, herdr-core, `agw` and Claude Code subscriptions. The code reaches each through a port, so each is replaceable. Four rules carry over to any host: secrets resolve at runtime, a route with no row is shut, a deploy refuses to start what it cannot undo, and the server itself never calls a model.

## Try it without a host

`make demo` runs one Issue from filed to verified on fakes, with no `agw`, terminal host or account.

- It needs Bun, git and a local Postgres install (`initdb` on the PATH, or `PG_BIN_DIR`).
- It builds the Console, starts the real server on a private Postgres with a fake `hc` and `agw`, and reads no setting of your host.
- You see the Issue filed from a plan row of a scratch repo, then settled, admitted, a lead on a fake terminal, a commit, shipped, watched and closed done.
- It prints the Console's address and stays up until you interrupt it; `DEMO_ONCE=1 make demo` exits once the Issue has closed.

## What one host needs

- **Bun** runs the server, the CLI and the tests, on exact pinned versions.
- **Postgres** holds the state in the schema `factory`; the contents of artifacts and the pictures of marks are files under `FACTORY_DATA_DIR`, so a backup needs both. Migrations apply at start and are never edited once applied.
- **herdr-core** owns the terminals, so a lead outlives a server restart.
- **agw** is where every judgment goes. No model SDK is in the repo.
- **Claude Code subscriptions** run the leads, always interactive; up to two at once may run on OpenCode with a metered key while its credit lasts (`FACTORY_OPEN_WHEN`).

```sh
bun install
DATABASE_URL=postgres://… PORT=7793 FACTORY_TOKEN='<owner-token>' bun apps/server/src/main.ts
```

The values are yours to fill in; the owner's token needs 16 characters or more. The shipped launchers show one wiring for macOS and are not meant to be copied unchanged.

## Settings

- **Secrets are refs, never values.** `.env.tpl` lists one reference per line, the launcher resolves them at start and refuses to start unless every one resolves.
- **Everything else is a plain file** in the user's config directory. A script allow-lists its keys and refuses a wrong mode or owner, a symlink or an unknown line: a setting silently ignored is worse than a launch that says why.
- **Read at launch only.** An edit takes a restart.

Every name is in the [settings reference](reference/settings.md). What a repo declares about itself is in its `project.yaml`: [project file keys](reference/project-file.md).

Code: [`env-file.sh`](https://github.com/jkrumm/software-factory/blob/master/scripts/env-file.sh), [`launch.sh`](https://github.com/jkrumm/software-factory/blob/master/scripts/launch.sh).

## Deploy and rollback

A deploy exports one immutable release of a commit and switches the service to it. It never writes to the live release.

- `make deploy`, `make rollback` and `make verify` act on the host only. `DRY_RUN=1` prints the plan and changes nothing.
- `FACTORY_REF=<branch>` proves a branch live before it merges.
- Migrations are dry-run in a rolled-back transaction before anything stops.
- Health decides: `/health` must report the new commit, or the previous release boots again.
- A release boots on a schema ahead of it, so a rollback across a migration comes up.
- A deploy waits for the load to fall before it stops anything.

Code: [`deploy.sh`](https://github.com/jkrumm/software-factory/blob/master/scripts/deploy.sh). Variables and timings: [`docs/operations.md`](https://github.com/jkrumm/software-factory/blob/master/docs/operations.md).

## The CLI

`factory` is one vocabulary for you, your delegate and every lead.

- **Generated, not written.** The commands come from the server's OpenAPI document, and `make check` fails when they are stale.
- **The contract is `agw`'s:** `--format json|plain`, data on stdout, messages on stderr, never a prompt.
- **One exit-code table.** A caller branches on the code.

Every verb is in the [command reference](reference/cli.md).

## Callers

A caller is decided by its bearer token alone, and one table says which caller each route admits.

| Caller | Token | May |
|-|-|-|
| `owner` | `FACTORY_TOKEN`, required | every route, including the person-only ones |
| `orchestrator` | `FACTORY_ORCHESTRATOR_TOKEN` | the owner's rights bar those, so the log tells them apart |
| `iris` | `FACTORY_IRIS_CALLER_TOKEN` | `POST /v1/threads/say` alone: it names the chat and a memo's id, and the factory reads the owner's words from the memo itself |
| `hermes` | `FACTORY_HERMES_TOKEN` | the owner's verbs bar the owner's own judgment and hands (a verdict, an Errand approve, an annotation, the read and visit marks outside a chat), an Errand's done, the away record, the holds on marks and the team record; every write in a chat bar `take`; recorded as `owner:hermes`, and a message it passes on is stored as the owner's only when the factory cut it from a memo he spoke |
| `agent` | `FACTORY_AGENT_TOKEN`, and each lead's own, derived from `FACTORY_TOKEN`, never stored | a lead's verbs on its own Issue, and reads |
| `machine` | `FACTORY_DOOR_TOKEN` | alerts, feedback and door reports |
| `signal` | `FACTORY_SIGNAL_TOKEN` | filing signals, as one narrow filer |
| `read` | `FACTORY_READ_TOKEN` | reads, and never a work repo's words; one artifact's content by id, never a work repo's or a Decision's |
| `thread` | derived from `FACTORY_TOKEN` for a chat's number, never stored | what a member reads; take, say, tell a landed plan, name, the notes page and the rhythm on its own chat |
| `member` | derived from `FACTORY_TOKEN` for each team member's name, never stored | the team's verbs beside the owner's (filing, amends, seats, priorities, edges, notes, a cancel, an Errand turned back or closed on evidence), recorded as the member, and every read a lead has; never a wake, a queue switch or drain, a pause or reopen, a capacity write, a loop run, an answer, a verdict or an approval |

A caller whose token is unset does not exist; a member exists for each name the server knows. Only `GET /health` is public.

Code: [`policy.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/api/policy.ts).

## The trust boundary

The owner's and the orchestrator's tokens can start agent sessions with permission prompts off. That makes the choice of repo the security boundary.

- A spawn's repo must be inside `FACTORY_REPO_ROOTS` after `realpath` on both sides. `FACTORY_REPO_ALLOW` admits a single repo outside by name, never its parent.
- The API is loopback only. The Console listener is a second loopback port with its own short list of write verbs.
- A work repo hears you and a lead; the read token sees none of its text.

Code: [`repos.ts`](https://github.com/jkrumm/software-factory/blob/master/apps/server/src/adapters/git/repos.ts), [`AGENTS.md`](https://github.com/jkrumm/software-factory/blob/master/AGENTS.md).

## What is specific to this host

Each is one wiring of a part you can replace.

- macOS LaunchAgents run the server and the door from release directories.
- A secrets shim over a password manager resolves the refs, because a biometric prompt cannot be answered on a headless machine.
- The accounts are read in the server's own process from `packages/accounts`; `claude-account` is the same code as a command.
- A push topic pages the owner, and an uptime monitor reads `/health`.
- The capacity numbers are settings tuned to this machine.
