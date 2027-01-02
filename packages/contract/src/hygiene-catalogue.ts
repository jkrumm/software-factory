import * as z from 'zod'

/**
 * The hygiene catalogue: every probe the weekly and daily passes can run, what it checks, whether it is on, when and at what
 * cost, and how a project silences it. The one source for `docs/hygiene.md` (generated; `make check` fails when it is stale),
 * the project page's Setup view and `factory read project-hygiene`; the server's probe order, the cadence of a pass, the keys `hygiene.skip` accepts are all read from here.
 */

/** `on`: every project; `auto`: on when detection finds what it reads; `opt-in`: only where the project declares it. */
export const PROBE_ENABLEMENTS = ['on', 'auto', 'opt-in'] as const
/** `file`: reads tracked files; `tool`: runs an analyzer or asks the network; `make`: runs the project's own make target; `agent`: one model call on the cheap seat. */
export const PROBE_COSTS = ['file', 'tool', 'make', 'agent'] as const
/** `daily`: a pass of the cheap probes every day; `weekly`: only the weekly pass (and a busy repo's early one). */
export const PROBE_CADENCES = ['daily', 'weekly'] as const

export const HygieneCatalogueEntry = z
  .strictObject({
    /** the probe's name; a declared probe is `probe` */
    name: z.string(),
    /** one sentence: what it checks */
    summary: z.string(),
    enabled: z.enum(PROBE_ENABLEMENTS),
    /** for `auto`: what turns it on; for `opt-in` how the project asks; null for `on` */
    detect: z.string().nullable(),
    cost: z.enum(PROBE_COSTS),
    cadence: z.enum(PROBE_CADENCES),
    /** whether `hygiene.skip` may name it; the others are silenced the way `silence` says */
    skippable: z.boolean(),
    /** how a project silences it, always with a reason */
    silence: z.string(),
    /** on a repo with no commit for `HYGIENE_DEFAULTS.idleAfterDays`: `monthly` runs it in the monthly pass only; absent, as often as `cadence` */
    idle: z.literal('monthly').optional(),
    /**
     * The deterministic fix the pass runs before it files (absent: none). `keys` are the finding keys it covers, `does` what
     * the script does, `lands` where its result goes. The probe, run again, is the proof; a failed fix files the finding with
     * the script's output attached.
     */
    fix: z
      .strictObject({ keys: z.array(z.string()).min(1).readonly(), does: z.string(), lands: z.string() })
      .optional(),
  })
  .meta({ id: 'HygieneCatalogueEntry' })
export type HygieneCatalogueEntry = z.infer<typeof HygieneCatalogueEntry>

/**
 * The numbers the hygiene loop decides by, one place: a project overrides them under `hygiene` in `project.yaml`, with its reason.
 * `idleAfterDays`: a repo whose default branch has no commit for this long is idle, and its `idle: 'monthly'` probes (and the
 * document judgment) run every `monthlyDays`; 0 in a project is never idle. `deps`: the bar a dependency refresh must clear
 * before it is filed (`runtimeStaleDays`: a runtime dependency a minor or more behind whose latest is this old; `behindRows`:
 * rows behind in all, after the cooldown). Measured on the 60 readings of 2026-11-08 to 11-18: 22 filed, flat from 8 to 15 rows
 * and from 14 to 60 days (`docs/decisions.md`).
 */
export const HYGIENE_DEFAULTS = {
  idleAfterDays: 30,
  monthlyDays: 30,
  deps: { runtimeStaleDays: 30, behindRows: 10 },
} as const

/** The `project` probe's bar: a plan holding more done rows than this that no open or waiting row names in `after` is a finding. */
export const MAX_UNNEEDED_DONE_ROWS = 20

export interface DepsThresholds {
  runtimeStaleDays: number
  behindRows: number
}

const SKIP = 'Name it under `hygiene.skip` in `project.yaml` with a reason; the pass shows the reason.'

/** In the order the probes file their findings when the pass budget is short (the server's `PROBES` is this list's names). */
export const HYGIENE_CATALOGUE = [
  {
    name: 'check',
    summary:
      "`make check` on the default branch in a throwaway checkout, inside a test slot, on a step host where the repo allows it; red is one finding with the tail of the output, confirmed in the project's own checkout when that is clean at the same commit. A project whose red default branch the intake's check watch files (`checks.ci: true` or `signals.github.checks: true`, the watch not off) skips this probe, so the one fact has one detector. A project with a `batch:` block that the checks watch reads skips it too: its batch runs every test and the watch files the red.",
    enabled: 'on',
    detect: null,
    cost: 'make',
    cadence: 'weekly',
    skippable: false,
    silence:
      'Set `hygiene: { check: false, reason: <why> }` when the gate needs a lab this host lacks; a red `doctor` skips it on its own.',
  },
  {
    name: 'advisories',
    summary:
      'Known security advisories of severity high and up in the lockfiles: `bun audit` for a `bun.lock`, `osv-scanner` for `Cargo.lock`, `uv.lock`, `requirements*.txt` and `Package.resolved`. An advisory with a fixed version files the `deps` refresh; one with none is listed on the tab and read again every pass, never filed.',
    enabled: 'auto',
    detect:
      'a lockfile of one of those kinds is tracked; on a host without `osv-scanner` the Cargo, Python and Swift ones count as a check that did not run',
    cost: 'tool',
    cadence: 'weekly',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'links',
    summary: 'Relative links in the living Markdown documents that point at a file that does not exist.',
    enabled: 'on',
    detect: null,
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'retired',
    summary:
      "The repo's own retired-words check (`scripts/retired-words.ts`) over the living documents `make check` does not scan.",
    enabled: 'auto',
    detect: 'the repo has `scripts/retired-words.ts`',
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'project',
    fix: {
      keys: ['project:docs/plan'],
      does: "Closed rows still among a plan folder's open ones are moved to `done/` by `factory plan tidy` and read by `factory plan check`. The other `project` findings are a lead's.",
      lands:
        'On a green check, a `chore(plan)` commit pushed straight to the default branch, in a pull-request repo too (it changes plan files only). A push the branch moved under is asked again at the next pass; a red check or any other failure pushes nothing and goes to a lead with the output.',
    },
    summary:
      'The `project.yaml` itself, linted like `factory project check`: keys nothing reads, a `make` target the Makefile lacks, a header that cites a missing document, a `doctor` or `verify` target the Makefile has but the file does not name, deploy targets with mode `none`, constants without a stated reason. And its `docs/plan.yaml`, which holds open rows only (`docs/plan.md` "Pruning"): more than 20 done rows that no open or waiting row names in `after` are one finding that names them. And its held rows, of `docs/plan.yaml` or the plan folder: a row with `after_needs: shipped` (in a folder, `needs`) that waits held (a row it needs closed `dropped` or `cancelled`) while rows not yet done wait for it is one finding that names it and what it blocks. And its plan folder `docs/plan/`: row files whose Issue is closed and that still sit outside `done/` are one finding that names them (`factory plan tidy` moves them); it is filed anew at most once a day, never reopened. And, until the move to plan folders is over, a `docs/plan.yaml` that still holds rows in a repo with no `docs/plan/` is one finding with the row count and the procedure to split it (`factory plan split`); it names a repo whose file is the same byte for byte, and none is filed for a drained project or the factory itself.',
    enabled: 'auto',
    detect: 'the repo has a `project.yaml`',
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'deps',
    fix: {
      keys: ['deps'],
      does: "For `bun`: each patch past its cooldown that the root's or a workspace's `package.json` declares (`bun outdated --recursive`) is set with `bun add --exact <name>@<version>` in that package's directory (an exact pin stays exact, a caret range gets its caret back), a package of several workspaces in all of them. A minor, a major (the version `basalt-server` names in its `versions.json` for `elysia` or an `@elysia/*` package included) and every runtime pin are never scripted: a bump is not taken blind, a lead reads its release notes first. A held version is left; a patch past a peer pin is taken only beside its pinner. Then the repo's check runs in a test slot.",
      lands:
        "On green, a `chore(deps)` commit: pushed to the default branch of a repo that ships by push, or, for one that ships by pull request, opened as a pull request inside the repo's merge window, merged once its CI and the merge guard are green (a red CI closes it). Neither deploys: the next ship of the repo does. A red check, every minor, major and runtime pin, a version in its cooldown and every other ecosystem go to a lead; the check's output is on the Issue.",
    },
    summary:
      "Outdated dependencies and the advisories above, as one refresh per repo: `bun outdated` for a `package.json`, and the versions pinned in `Cargo.toml`, `pyproject.toml` or `requirements*.txt`, `Package.swift`, Dockerfile and compose images and GitHub Actions `uses:` lines. A `uses:` line pinned to a commit is read at the version its comment states (`@<commit> # v1.2.3`) and is raised by writing the new tag's commit and that comment together, which no script does; a commit without a version comment is not looked up, and the run's detail gives their number. Nothing under `docs/evidence/` is read: a frozen record of a measured run is never built or shipped. The Bun and Node pins are one more ecosystem, read wherever the repo names its runtime: `packageManager` of every `package.json`, `.bun-version`, `.nvmrc`, `.node-version`, `.tool-versions`, `mise.toml`, the `bun-version` of `oven-sh/setup-bun` and the `node-version` of `actions/setup-node` in a workflow or composite action, and the tags of the `oven/bun` and `node` images in Dockerfiles and compose files. They are judged against the npm package `bun` and nodejs.org (a Node pin against its own line while that is one of the three newest LTS lines, else the newest LTS), count as runtime dependencies under the bar below (a patch behind counts toward `behindRows`), and every pin of one runtime in the repo is one batch of the plan, so no file stays on another version. A tag that moves (`latest`, `1-alpine`, `lts/*`, `bun-version: latest`) is a row too, naming the exact version to write. One finding `deps` is filed only when the refresh clears the bar (below); it carries a section and an upgrade plan per ecosystem (versions younger than 7 days, 14 for a major, held back; patches and minors, packages that move together, and each major in batches) and the procedure a light lead follows: release notes read through `/research` for every minor, major and runtime-pin bump (one call per batch, breaking changes into the commit body with a source link), and for a deployed service the ship ends in deploy and the verify of the repo, a red verify reverting the batch. Held rows never count toward the bar and are listed with why: an installed package that peer-depends on an exact version holds its peer at it while that package has nothing newer to take (a peer installed below the pin is offered exactly it; a version `basalt-server` names in its `versions.json` goes before any peer pin), and `hygiene.holds` in `project.yaml` holds a version line with its reason. Below the bar nothing is filed and the Setup view names what is behind.",
    enabled: 'auto',
    detect: 'a package file or a runtime pin of one of those kinds is tracked; every ecosystem is one finding',
    cost: 'tool',
    cadence: 'weekly',
    idle: 'monthly',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'ci',
    summary:
      'The workflow files: a private repo runs on `[self-hosted, vps]` and never a hosted runner, `uses:` lines are pinned to a version or a sha (to a commit, `actions/` and `github/` aside, in a job that reads a secret other than `GITHUB_TOKEN` or holds `id-token`, `contents` or `packages: write`), and, for a project whose `checks` says `ci: true`, a workflow calls the same `make` target the project names as its full check (judged where that check is one `make <target>`), or, where the Makefile rule of that target only lists prerequisites, each of them (a gate split into lane jobs); the finding names the parts no step runs. One finding `ci:landing` per repo lists every way its CI breaks the landing rules, one line per fault. A job without `timeout-minutes` is a fault in every repo. Only where `project.yaml` has a `batch` or a `deploy.cadence`, so are a batch workflow still started by a branch push and a job that deploys on a push beside the cadence (publishing GitHub Pages is not a deploy). As its own finder, it files one Issue at a time across all repos until one has closed.',
    enabled: 'auto',
    detect: 'the repo has `.github/workflows/*.yml`',
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'agentsmd',
    summary:
      'The repo contract for agent files (dotfiles `docs/agents-md.md`): no `CLAUDE.md` or `CLAUDE.local.md`, no `@imports` in an `AGENTS.md`, no `ask` rules in a checked-in `.claude/settings.json`. A `CLAUDE.md` under a `fixtures/` directory is a documented benchmark fixture and is not a finding.',
    enabled: 'auto',
    detect: 'the repo has an `AGENTS.md`, a `CLAUDE.md` or a `.claude/settings.json`',
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'readme',
    summary:
      'Every command (`make <target>`, `bun run <script>`) and path a `README.md` names exists in the repo. The root `README.md` also has no shields licence badge that names a licence other than the one in `LICENSE` (MIT, GPL-3.0, AGPL-3.0 or Apache-2.0; any other text is not judged), and a public GitHub repo with no `about` record has an About line (with a record the `about` probe judges it); with `hygiene.readme: sells` it shows a picture (not a badge) before its first shell command or inline `make`/`bun` command. The detail line gives the words outside code of each README; length is reported, never refused.',
    enabled: 'auto',
    detect: 'the repo has a `README.md`',
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'about',
    summary:
      "The places that describe the project, against the `about` record of its `project.yaml`: the README block (when the README holds the two marker lines), the npm package fields, the GitHub About line, homepage and topics (as sets; an empty homepage is none), the repo's visibility against `private`, and the credit file of its site, which holds the title of every project `uses` names. One finding a kind, key `about:<kind>`; the lines give the field, what is wanted and what is found, and the README and package ones name `factory about render --write`. A `gh` that does not answer leaves the GitHub kinds unjudged. Where a record exists the `readme` probe does not file the empty About line.",
    enabled: 'auto',
    detect: 'the `project.yaml` has an `about` block',
    cost: 'tool',
    cadence: 'daily',
    skippable: false,
    silence: 'Remove the `about` block from `project.yaml`; the record is how the project says what it is.',
  },
  {
    name: 'need',
    summary:
      'A published file (Markdown, MDX, Astro, HTML or an `llms.txt`, outside the archive directories) that holds `[NEED`, the mark of a fact nobody supplied. A mention in a code span or fence passes.',
    enabled: 'auto',
    detect: 'the repo has a `README.md`, an `llms.txt` or an `astro.config.*`',
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'offers',
    summary:
      "The provider's offers that are kept by hand (`packages/accounts/src/offers.json`): a list whose `checkedAt` is more than seven days old, or that does not read, is one finding that says to read the help pages and correct it and `factors.json`. A running offer with no `words` (its line for a person, which the Subscriptions page shows) is one finding too: write the line in the file.",
    enabled: 'auto',
    detect: 'the repo has `packages/accounts/src/offers.json`',
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'stale',
    fix: {
      keys: ['stale:branches', 'stale:worktrees'],
      does: 'Deletes the remote branches merged into the default branch, or whose pull request merged at the tip of the branch (a squash or rebase merge), or whose pull request closed unmerged at the tip (GitHub keeps that head, so no commit is lost; a branch of a lead is never one of these), with `git push --force-with-lease` on the tip it was judged at (a branch that moved since is refused); prunes worktrees git calls prunable and removes the merged ones that are idle (`git worktree remove`, never `--force`: a dirty or locked one stays). The worktree of a lead (branch `factory/<issue>-<attempt>`, or its directory `factory-<issue>-<attempt>` once the branch is gone) is never touched: its finalization removes it.',
      lands:
        'On the remote and the project checkout at once. Branches only untouched for 30 days (unless their pull request closed unmerged at the tip, or they head an open one) and worktrees only untouched are not deleted: they stay a finding for a lead.',
    },
    summary:
      "Remote branches merged into the default branch (or whose pull request merged at their tip) or untouched for 30 days (unless one heads an open pull request), and linked worktrees that git calls prunable, that are merged and idle for two days, or that are untouched for 30 days (never a lead's).",
    enabled: 'on',
    detect: null,
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'deadcode',
    summary:
      'Unused files, exports and dependencies of a JavaScript or TypeScript repo (fallow, the analyzer behind the `analyze` skill); only the top findings.',
    enabled: 'auto',
    detect: 'the repo has a `package.json`; on a host without `fallow` it counts as a check that did not run',
    cost: 'tool',
    cadence: 'weekly',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'runrules',
    summary:
      "The owner's rules for what runs on the Mac mini (restart policy, memory limit, port binding, healthcheck, registered jobs), read from the files before a change reaches the host.",
    enabled: 'auto',
    detect: 'the repo has a root `mini-services.yaml`, or a deploy target on host `mini` in `project.yaml`',
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'browser',
    summary:
      "The owner's browser rule for suites and agent tooling: Playwright's bundled headless shell unless a line states why not, never headed, a command-line tool and a skill instead of an MCP server.",
    enabled: 'on',
    detect: null,
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'context',
    summary:
      'The byte budgets of the files an agent loads every turn (12,000 bytes for the root `AGENTS.md`, 8,000 for a nested one) and of the documents `budgets.documents` in `project.yaml` names.',
    enabled: 'auto',
    detect: 'the repo has an `AGENTS.md` or declares `budgets.documents`',
    cost: 'file',
    cadence: 'daily',
    skippable: true,
    silence: SKIP,
  },
  {
    name: 'dependabot',
    summary:
      "The open Dependabot pull requests of the repo on GitHub (`gh pr list --author app/dependabot --state open`, with the work account for a work repo), not the checkout: an evidence line for each of the first pull requests (the count says how many: past 100 unheld it says more than 100, and a listing full at 1000 says more than 1000). A pull request labelled `escalated` (a person owns it: the procedure escalates it to Jira and labels it) is held: it raises no line, the run's detail names it, and the Issue heals once every open one is held, merged or closed. None red is green; a `gh` failure is a failed run, never green. A home project's `members` are asked too, one finding per repo (`dependabot:<path>`); a member that cannot be read is a failed run that names it. The finding carries the procedure a light lead follows: read each pull request's review findings and the release notes, fix on its branch and validate, bump everything in one change, escalated ones aside, and land it, then land any follow-up, escalate what a bump cannot settle to Jira, and leave the process better than the run found it.",
    enabled: 'opt-in',
    detect: 'the project lists it under `hygiene.only` in `project.yaml`',
    cost: 'tool',
    cadence: 'daily',
    skippable: false,
    silence: 'Remove it from `hygiene.only`.',
  },
  {
    name: 'probe',
    summary:
      "The project's own probes: each is `make <target>` in the throwaway checkout, red on any exit but 0, filed as `probe:<name>`; a probe may print finding lines that file in the repo that owns each subject (`probe:<name>:<key>`).",
    enabled: 'opt-in',
    detect: 'the project lists it under `hygiene.probes` in `project.yaml`',
    cost: 'make',
    cadence: 'weekly',
    skippable: false,
    silence: 'Remove it from `hygiene.probes`.',
  },
  {
    name: 'judgment',
    summary:
      "One agent reads the living documents whose code moved on since they were last edited, and those edited lately, and files `stale` and `slop` findings; the factory checks every answer again. The documents are the Markdown ones, every `llms.txt` and `llms-full.txt`, and the files `hygiene.pages` names, a page `against` another project read beside that project's code.",
    enabled: 'on',
    detect: null,
    cost: 'agent',
    cadence: 'weekly',
    idle: 'monthly',
    skippable: false,
    silence:
      "Not switchable: it takes the sections the probes leave of the pass's five, at least two, and a muted finder stops it.",
  },
] as const satisfies readonly HygieneCatalogueEntry[]

export type CatalogueName = (typeof HYGIENE_CATALOGUE)[number]['name']

/** The probes a project may name under `hygiene.only`: the opt-in built-in probes that run nothing of the project's own (`probe` does). */
export type OnlyProbe = Exclude<Extract<(typeof HYGIENE_CATALOGUE)[number], { enabled: 'opt-in' }>['name'], 'probe'>

export const ONLY_PROBES = HYGIENE_CATALOGUE.filter((entry) => entry.enabled === 'opt-in' && entry.cost !== 'make').map(
  (entry) => entry.name,
) as [OnlyProbe, ...OnlyProbe[]]

/** The probes a sweep runs by name, in the order they file: every entry but the project's own `probe`s and the document judgment. */
export const BUILT_IN_PROBE_NAMES = HYGIENE_CATALOGUE.map((entry) => entry.name).filter(
  (name): name is Exclude<CatalogueName, 'probe' | 'judgment'> => name !== 'probe' && name !== 'judgment',
)

/** The built-in probes `hygiene.skip` may name (`check` has `check: false`). */
export const SKIPPABLE_PROBES = HYGIENE_CATALOGUE.filter((entry) => entry.skippable).map((entry) => entry.name) as [
  Exclude<CatalogueName, 'check' | 'probe' | 'judgment' | 'dependabot'>,
  ...Exclude<CatalogueName, 'check' | 'probe' | 'judgment' | 'dependabot'>[],
]

export const catalogueEntry = (name: string): HygieneCatalogueEntry | undefined =>
  HYGIENE_CATALOGUE.find((entry) => entry.name === name)

/** The class a hygiene key names: a probe's first segment, a judgment's kind, a declared probe's name. */
export function hygieneFinder(key: string): string {
  const [head = '', second = ''] = key.split(':')
  return head === 'judgment' || head === 'probe' ? second : head
}
