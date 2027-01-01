# Hermes

Hermes is the owner's delegate client: it reads and steers the factory with its own token, under the owner's rights less the verbs below. The `fleet` skill (`fleet/SKILL.md`) teaches it the factory's words, how to read fleet state and how to put work in. It acts on the owner's word: a verdict, an Errand's approval and the owner's read mark stay his.

## Verbs

Hermes may call every owner verb except the owner's own judgment and hands (a verdict, an Errand approve, an artifact annotation, the read and visit marks), an Errand's done and the team record. The verb list is the CLI's, for the caller Hermes runs as, so it is never copied here:

```sh
FACTORY_CALLER=hermes factory --help
```

- Read: `factory read overview|needs|flow|chain|sessions|friction|health|plan-roadmap|runway`, and `factory artifact list` with `factory read artifact-view <id>` for the page. Under the read token the server withholds the text of work repos (WorkRoot). One issue: `factory issue show <id>`, as the `fleet` skill uses.
- Accounts: `factory accounts status` (GET /v1/accounts).
- Signal, under the signal token: `factory signal file --from owner:hermes --repo <repo> --title … --text -`. One signal per distinct request; triage decides what it becomes.

## Credentials

Each lives in Hermes' `.env.tpl`, resolved by `secrets-run`:

- `FACTORY_HERMES_TOKEN`: the token Hermes calls the API with, set as `FACTORY_TOKEN` in its environment; its acts are recorded as `owner:hermes`. The owner's own token never goes in that file.
- `FACTORY_READ_TOKEN`: the CLI's fallback when `FACTORY_TOKEN` is unset, so every `factory read` uses it.
- `FACTORY_SIGNAL_TOKEN`: set as `FACTORY_TOKEN` for the one `signal file` command, so the server accepts `--from owner:hermes` as the owner's.

## Install

hermes-agent `make setup` symlinks `fleet/` into `~/.hermes/skills/fleet`. This copy is the source.

The link puts every edit of Hermes into this repo's main checkout, so the skill is locked on the dev host (`hermes curator lock fleet`, `hermes curator status` lists it): Hermes then refuses its own writes there, and files a wanted change as a signal (`fleet/SKILL.md` "Changing this skill"). A fresh Hermes profile needs the lock again.
