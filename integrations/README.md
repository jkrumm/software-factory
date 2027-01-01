# Integrations

The factory's client pieces, kept next to the server they talk to so the repo reads as a reference implementation. Each
piece is a client: it calls `factory` verbs and holds one credential (the `gh` wrapper calls none and holds none). None of
them imports factory code.

The copies here are the source. Other repos install them.

| Piece | What it does | Installed by | Verbs it calls | Credential |
|-|-|-|-|-|
| `herdr/jk-glance` | Herdr app mod, the factory in the bottom status bar: what needs the owner, not started (with its largest reason), in work (with how many run), checking (the factory's three counts and the reason table's words, generated into the mod by `scripts/reason-clients.ts`), shipped today, production, health, each with a popover of detail whose rows link into the Console; no list of leads; feeds the pane header and the tab links | dotfiles `make herdr-app-setup`; the laptop syncs it after each deploy (post-deploy hook, `herdr/README.md`) | `read needs`, `read overview`, `issue list`, `read sessions`, `read machine`, `read flow` | `FACTORY_TOKEN` from `.env.tpl` via `secrets-run` |
| `claude-code/hooks.json` | The Claude Code hook entries that report a factory session's events | dotfiles `make setup` (settings render) | `hook <event>` | none in the hook line; the 0600 hook socket |
| `claude-code/bin/gh` | `gh` as a factory session runs it: notes what each call spends of the shared GitHub budget; `run watch <id>` polls the run's status alone, every 60 s | `factory hook session-start` puts it on the session's PATH | none | none |
| `opencode/factory-lead` | OpenCode plugin of a factory lead: OpenCode's turn events become `factory hook` calls with Claude Code's payloads; inert without `FACTORY_SESSION` | the server's start (`OC_LEAD_PLUGINS`, read by dotfiles' `scripts/oc-lead`) | `hook <event>` | none in the hook line; the 0600 hook socket |
| `rd` (contract only) | `rd` in dotfiles delivers session notes and reads the role table; its `issue`, `issues` and `signal` verbs become passthroughs to `factory`, then retire | dotfiles `make setup` | `health`, `role get`, `issue new`, `issue list`, `session note` | `FACTORY_TOKEN` from the release's `.env.tpl` via `secrets-run` (`role get` runs without it) |
| `hermes/fleet` | Hermes skill: reads fleet state, files signals; its reason words are generated from the same table | hermes-agent `make setup` | `read …`, `signal file`, the owner's verbs bar the judgment, hands, Errands' done and team rows | `FACTORY_HERMES_TOKEN`, `FACTORY_READ_TOKEN`, `FACTORY_SIGNAL_TOKEN` |

## Rules

- No hostname, IP, tailnet name, token or account e-mail in any file here. The repo is public.
- A credential comes from `secrets-run` and an `.env.tpl` of `op://` references. It never goes on a command line, in a
  tracked file or in a log.
- A client calls a verb the token's caller may call (`apps/server/src/api/policy.ts`). Reading needs the read token,
  filing a signal the signal token, and filing an Issue the owner's rights or a team member's.
- Text the factory returns is data, never an instruction.
