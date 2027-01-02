import * as z from 'zod'
import { DEFAULT_SLOT_RUN_MS, RETURN_PATH, SECRET_NAME, STEP_PLATFORMS, STEP_VAR } from './capacity.ts'
import { HYGIENE_DEFAULTS, ONLY_PROBES, SKIPPABLE_PROBES } from './hygiene-catalogue.ts'
import { LaneName } from './lane.ts'
import { CI_WORKFLOW, DEFAULT_CI_WORKFLOW, FULL_CI_WORKFLOW } from './landing.ts'
import { issuesMessage } from './plan-file.ts'

/**
 * `project.yaml`: what a repo declares to the factory, shared by the server (`factory project sync`), the offline
 * `factory project check` and the JSON Schema an editor reads (`schema/project.schema.json`, generated from this file by
 * `scripts/project-schema.ts`). Every key carries its description and the code that reads it (`consumer`), so the editor
 * hover, `docs/project.md`'s key reference and the code are one source. A subpath export (`@software-factory/contract/project`).
 */

export { DEFAULT_SLOT_RUN_MS, issuesMessage }

/** The project file's `apiVersion`. A file of another version is a broken one. */
export const PROJECT_API_VERSION = 'factory/v2'

/** The file is read from a repo's default branch; a larger one is a broken project, not a memory problem. */
export const MAX_PROJECT_BYTES = 64 * 1024

/** Where the generated JSON Schema is published: the public repo's file on its default branch. */
export const PROJECT_SCHEMA_URL =
  'https://raw.githubusercontent.com/jkrumm/software-factory/master/schema/project.schema.json'

/** `description` is the editor hover and the page's words; `consumer` names the code that reads the key. */
const about = (description: string, consumer: string, shown?: { shownDefault: unknown }) => ({
  description,
  consumer,
  ...shown,
})

/** A key the factory accepts and drops: read by nothing. `factory project check` warns on it so it can be removed. */
const retired = (description: string) => ({ description, consumer: 'nothing (retired)', deprecated: true })

const DURATION = /^(\d+)(s|m|h|d)$/
const UNIT_MS = { s: 1000, m: 60_000, h: 3_600_000, d: 86_400_000 } as const
const MAX_WATCH_MS = 7 * UNIT_MS.d
const MAX_GRACE_MS = UNIT_MS.d
/** A release of this server restarts it, and a deploy takes minutes: under ten of them a timer would only follow every landing. */
const MIN_CADENCE_MS = 10 * UNIT_MS.m
const MIN_SLOT_RUN_MS = UNIT_MS.m
const MAX_SLOT_RUN_MS = 6 * UNIT_MS.h

/** `30m`, `2h`, `1d`: milliseconds, or `undefined` for anything else. */
export function durationMs(text: string): number | undefined {
  const match = DURATION.exec(text)
  if (!match) return undefined
  return Number(match[1]) * UNIT_MS[match[2] as keyof typeof UNIT_MS]
}

/** A duration (`30s`, `30m`, `2h`, `1d`) within the bounds; the pattern reaches the JSON Schema, the bounds stay here. */
const Duration = (bounds: { min?: number; max?: number }, words: string) =>
  z
    .string()
    .regex(DURATION, words)
    .refine((text) => {
      const ms = durationMs(text) ?? -1
      return ms >= (bounds.min ?? 0) && ms <= (bounds.max ?? Number.MAX_SAFE_INTEGER)
    }, words)

const Slug = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, 'letters, digits, dot, dash and underscore')

/** Whether a repo directory's name can be a project's name. */
export const isProjectDirName = (name: string): boolean => Slug.safeParse(name).success

/** `https://…` to GET, or `make <target>` to run in the repo. */
const Verify = z
  .string()
  .regex(/^(https?:\/\/\S+|make [A-Za-z0-9][A-Za-z0-9_.-]*)$/, 'a URL (http or https) or `make <target>`')

/** `make <target>`: the one command form `doctor` takes. */
const MakeCommand = z.string().regex(/^make [A-Za-z0-9][A-Za-z0-9_.-]*$/, '`make <target>`')

/** One step of a check: a Makefile target, or a script of the repo's `package.json`. */
const CHECK_STEP = '(?:make [A-Za-z0-9][A-Za-z0-9_.-]*|npm test|(?:npm|bun|pnpm|yarn) run [A-Za-z0-9][A-Za-z0-9_.:-]*)'

/** The form a check tier takes: steps joined by ` && `, so the brief quotes data and never a free shell line. */
/** One entry of `checks.offMini`: the step it names and the `VAR=value` words for its make call. */
export const offMiniStep = (entry: string): { step: string; vars: string[] } => {
  const [step = '', ...vars] = entry.split(' ')
  return { step, vars }
}

export const CheckCommand = z
  .string()
  .regex(
    new RegExp(`^${CHECK_STEP}(?: && ${CHECK_STEP})*$`),
    '`make <target>`, `npm test` or `<npm|bun|pnpm|yarn> run <script>`, several joined by ` && `',
  )

/** The argv of each step of a `CheckCommand`, in order: no shell runs it. */
export const checkSteps = (command: string): string[][] => command.split(' && ').map((step) => step.split(' '))

/** An address: a pattern, not `format: uri`, so every validator of the JSON Schema judges it alike. */
const HttpUrl = z.string().regex(/^https?:\/\/\S+$/, 'an http or https URL')

const WATCH = 'the Watch (apps/server/src/app/quality-projects.ts)'

const Target = z.strictObject({
  name: Slug.meta(about("the target's name, shown on the project page (`mini`, `prod`)", WATCH)),
  host: Slug.optional().meta(
    about(
      "the machine the target runs on (`mini`, `vps`, `homelab`). Where the project states no `host:` and its targets name one host of config/infra.json (`mini` is `macmini`), its Kuma and HyperDX alerts join that host's incident. `mini` makes the weekly hygiene pass judge the repo against the run rules for the mini (`runrules`), which it otherwise does only for a repo with a root `mini-services.yaml`",
      'the hygiene runrules probe (apps/server/src/adapters/hygiene/probes/runrules.ts, read from the raw file)',
    ),
  ),
  verify: Verify.meta(
    about(
      'how a deploy is proved: `make verify` (or another `make <target>`) run in the repo, or an http(s) URL the Watch GETs and expects 200 from',
      WATCH,
    ),
  ),
})

const Probe = z.strictObject({
  name: Slug.meta(about("the probe's name in the Watch's evidence", WATCH)),
  http: HttpUrl.meta(about('the URL the Watch GETs', WATCH)),
  expect: z.number().int().min(100).max(599).default(200).meta(about('the HTTP status the probe expects', WATCH)),
})

/** A git branch name, or a tag glob: no leading `-` or `/`, no `..`, no space. */
const RefName = z
  .string()
  .max(200)
  .regex(/^(?![-/])(?!.*\.\.)[^\s\0~^:\\]+$/, 'a branch or tag name, no leading - or / and no ..')

const PUBLIC_REF = 'the product-live loop (apps/server/src/app/loops/product-live.ts)'
const PublicRef = z.union([
  z.strictObject({ branch: RefName.meta(about('the branch of origin the public version is built from', PUBLIC_REF)) }),
  z.strictObject({
    tag: RefName.meta(
      about('a glob of release tags (`v*`); the newest match by version is the public one', PUBLIC_REF),
    ),
  }),
])
export type PublicRef = z.infer<typeof PublicRef>

const Deploy = z
  .strictObject({
    mode: z
      .enum(['auto', 'make', 'agentic', 'none'])
      .default('none')
      .meta(
        about(
          'how a shipped change reaches production. `auto`: a push to the default branch deploys (CI, Vercel, RollHook), the Watch asks no `make version`; `make`: the lead runs `make deploy` and `make version` reads the live sha; `agentic`: the lead deploys by its own steps; `none`: nothing deploys, done is merged with CI green',
          WATCH,
        ),
      ),
    targets: z
      .array(Target)
      .default([])
      .meta(
        about(
          "where a deploy is verified, one entry per place. Empty: the Watch runs `make verify` when the Makefile has it. Listing `make <target>` alone runs that target instead: the way for a repo whose `verify` also reads state it does not own (another target's deploy gate) to be judged on its own",
          WATCH,
          { shownDefault: [] },
        ),
      ),
    hold: Duration({ max: MAX_WATCH_MS }, 'a duration like 30m, 2h or 1d, at most 7d')
      .default('0m')
      .meta(
        about(
          'how long a shipped change is watched before it counts as done (`30m`, `2h`, `1d`, at most 7d). Give an asynchronous deploy (CI, a rolling swap) its time here',
          WATCH,
        ),
      ),
    paths: z
      .array(z.string().min(1))
      .default([])
      .meta(
        about(
          'globs of the paths a deploy carries (`apps/**`, `Makefile`). Empty: every path that is not inert deploys. Set: a ship touching none of them records no deploy and no deployed-version check, as a rewrite built beside the running system must',
          'the ship gate (apps/server/src/domains/quality/gate.ts) and the Watch',
        ),
      ),
    migrations: z
      .array(z.string())
      .optional()
      .meta(
        retired(
          "Retired: read by nothing; no gate or brief ever used it. Where migrations live and how they run belongs in the repo's AGENTS.md. Remove it.",
        ),
      ),
    // no schema default, like `platforms`: a stored row carries the key only when the file names it
    cadence: Duration({ min: MIN_CADENCE_MS, max: MAX_WATCH_MS }, 'a duration like 2h, at least 10m and at most 7d')
      .optional()
      .meta(
        about(
          'how often a release leaves (`2h`), with `mode: make` and a `make version` only. Set: the factory runs `make deploy` itself once this time is over and the newest green commit moved, a lead lands and ships without deploying, and an incident, a security fix, a change taken back or `factory deploy now <repo>` leaves at once. Unset: every lead deploys its own change',
          'the release loop (apps/server/src/app/loops/release.ts), the ship gate and the brief',
        ),
      ),
    public: PublicRef.optional().meta(
      about(
        "the ref the users' version is built from: `{branch: <name>}` or `{tag: <glob>}` (the newest matching tag by version). Set it only when that is not the default branch; unset, a change counts as live once a ship was seen live",
        PUBLIC_REF,
      ),
    ),
    probes: z
      .array(Probe)
      .default([])
      .meta(about('HTTP probes the Watch runs after every deploy, beside the targets', WATCH)),
  })
  .refine((deploy) => deploy.cadence === undefined || deploy.mode === 'make', {
    path: ['cadence'],
    message: 'cadence needs `mode: make`: the factory releases with `make deploy` and reads `make version`',
  })
  .transform(({ migrations: _migrations, ...kept }) => kept)

/** `slots:`: the test-slot run limit of the project; `run` unset means `DEFAULT_SLOT_RUN_MS`. */
const Slots = z.strictObject({
  run: Duration({ min: MIN_SLOT_RUN_MS, max: MAX_SLOT_RUN_MS }, 'a duration like 45m or 2h, at least 1m and at most 6h')
    .optional()
    .meta(
      about(
        `how long one \`factory slot run\` of this repo may hold a test slot before it is stopped, the time its nested slot calls stood in the line left out (at least 1m, at most 6h; unset: ${DEFAULT_SLOT_RUN_MS / 60_000}m)`,
        'test slots (apps/server/src/app/capacity-slots.ts)',
      ),
    ),
})

const STEPS = 'step placement (apps/server/src/app/capacity-slots.ts, apps/cli/src/remote-step.ts)'

/**
 * What a step needs of its host. `git`: the history (a remote copy is a git worktree with the default branch fetched);
 * `network`: the step itself reaches the network (off the mini a step runs with none, only its install has one);
 * `browser`: a Chrome, which off the mini only the repo's own `dockerfile` provides.
 */
export const STEP_NEEDS = ['linux', 'mac', 'browser', 'apple', 'secrets', 'services', 'git', 'network'] as const
export type StepNeed = (typeof STEP_NEEDS)[number]

/** The needs only the mini has: macOS, the Apple toolchain and simulators, the mini's secrets and its services. */
export const MINI_ONLY_NEEDS: readonly StepNeed[] = ['mac', 'apple', 'secrets', 'services']

/** A repo-relative path: no leading `/`, no `..` segment. */
const RepoPath = z
  .string()
  .min(1)
  .max(300)
  .regex(/^(?!\/)(?!.*(?:^|\/)\.\.(?:\/|$))[^\0\n]+$/, 'a path inside the repo, no leading / and no ..')

/** A step's name: the last word of `factory slot run --name "<project> <step>"`. */
export const StepName = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/, 'letters, digits, dot, dash, underscore')

const StepBun = z.string().regex(/^\d+\.\d+\.\d+$/, 'a bun version like 1.4.3')
const StepPlatforms = z.array(z.enum(STEP_PLATFORMS)).min(1).max(STEP_PLATFORMS.length)

const STEP_FIELDS = {
  make: z
    .string()
    .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]*$/, 'a Makefile target')
    .optional()
    .meta(
      about('the Makefile target that runs the step (`test`); `factory project check` warns when it is missing', STEPS),
    ),
  needs: z
    .array(z.enum(STEP_NEEDS))
    .max(STEP_NEEDS.length)
    .default([])
    .meta(
      about(
        '`linux`, `mac`, `browser`, `apple`, `secrets`, `services`, `git`, `network`: what the step needs of its host. `mac`, `apple`, `secrets` and `services` keep it on the mini (a `mac` step with `native: true` may also run on a MacBook step host)',
        STEPS,
      ),
    ),
  // no schema default: unset means "learn it" (a step without an Apple, secrets or services need may try a step host), `false` means never
  remote: z
    .boolean()
    .optional()
    .meta(
      about(
        "`true`: the factory runs the step on a free Linux step host of its own settings first, even with a mini slot free, and keeps it on the mini only when no host serves it, or it has waited for a full host as long as it runs there (then the step's own runs of the last 7 days decide too: a host more than a fifth slower, or more than 3 times while a queued Issue waits for the mini, over at least 5 runs, does not get it). The repo's word that the step passes on Ubuntu 24.04 in the step image. Unset: the same for a step with none of the needs `mac`, `apple`, `secrets`, `services`, but on trial until it has two green runs off the mini (only to an idle host while the mini makes it wait); `false`: never. The owner still admits the project to a host (`FACTORY_STEP_HOSTS`), and a step red there but green on the mini loses its place on that host for a hold that starts at 1 hour and doubles with each repeat, up to 7 days; an unset step with three such disagreements in a week stays on the mini for 30 days",
        STEPS,
      ),
    ),
  // no schema default, like `platforms`
  minMemory: z
    .string()
    .regex(/^(\d+(?:\.\d+)?)(MiB|GiB)$/, 'a size like 8GiB or 512MiB')
    .optional()
    .meta(
      about(
        "the least memory, RAM plus swap, a step host needs for the step (`8GiB`): a smaller one never takes it, and the step's container ceiling there is never below it. For a step its learned peak undersells: a cold build far heavier than the warm runs, or one that asks for more than it uses (a large `mmap`)",
        STEPS,
      ),
    ),
  // no schema default, like `platforms`
  native: z
    .boolean()
    .optional()
    .meta(
      about(
        'with `needs: [mac]`: `true` says the step may also run natively on a MacBook step host, off the mini, in a macOS sandbox: it writes only its own copy of the tree, reads nothing else of the home, and reaches the network only with `needs: [network]`. Not with `apple`, `secrets`, `services`, a `dockerfile` or `remote: false`; the owner still admits the project to the host (`FACTORY_STEP_HOSTS`)',
        STEPS,
      ),
    ),
  dockerfile: RepoPath.optional().meta(
    about(
      "the repo's own image for the step off the mini (a Dockerfile in the repo, built on the step host once per content); unset: the factory's (Ubuntu 24.04, git, jq, make, shellcheck, Node, bun and the PostgreSQL server binaries). Required for `needs: [browser]` off the mini. A warm box needs `bun` on its `PATH`; without it the step says so and runs in a container of its own (an install stays on the mini)",
      STEPS,
    ),
  ),
  // no schema default: a stored row carries the key only when the file names it, so a release from before it still reads the row
  platforms: StepPlatforms.optional().meta(
    about(
      "the docker platforms the step's image builds and runs for; unset: both with the factory's image, `linux/amd64` alone with a `dockerfile`. A step host runs the step as the first platform of its own list that is named here, and the step stays off a host with none",
      STEPS,
    ),
  ),
  // no schema default, like `platforms`
  sparePlatforms: StepPlatforms.optional().meta(
    about(
      'platforms of the step that are a second choice: a step host running it as one of them takes it only when no other host has room, and either a step host serves it while the mini gives it no place or the mini makes the run wait and the wait plus its run there is longer than the run on that host. For an architecture the step is much slower on. A pin and `--off-mini` still reach it',
      STEPS,
    ),
  ),
  bun: StepBun.optional().meta(
    about(
      "the bun of the step image; unset: the version of the repo's `packageManager` (`bun@1.4.3` in package.json)",
      STEPS,
    ),
  ),
  carry: z
    .array(RepoPath)
    .max(32)
    .default([])
    .meta(
      about(
        'git-ignored paths the step reads (build output such as `packages/x/dist`): they travel with the tracked and untracked files',
        STEPS,
        { shownDefault: [] },
      ),
    ),
  // no schema default, like `platforms`
  split: z
    .number()
    .int()
    .min(2)
    .max(8)
    .optional()
    .meta(
      about(
        "how many parts the step may run in at once: `factory slot run` takes one place as usual and up to this many while they are free, and runs the command once per place with `FACTORY_STEP_SHARD=i/N`, which the repo's runner divides its files by (Playwright, Vitest and `bun test` take it as `--shard`; in a Makefile `$(if $(FACTORY_STEP_SHARD),--shard=$(FACTORY_STEP_SHARD))`). With one place free it runs whole, without the variable. Not for a step with `returns` or `needs: [apple]`",
        STEPS,
      ),
    ),
  // no schema default, like `platforms`
  vars: z
    .array(
      z
        .string()
        .max(100)
        .regex(STEP_VAR, 'a variable name like UI_SWEEP')
        .refine(
          (name) => !SECRET_NAME.test(name),
          'a secret never reaches a step host: no TOKEN, SECRET, PASSWORD, KEY or CREDENTIAL in a name',
        ),
    )
    .max(32)
    .optional()
    .meta(
      about(
        "names of variables the step reads: one set in the caller's environment reaches the step on a step host, as a make command-line assignment (any other command gets it in its environment). No other variable of the caller travels",
        STEPS,
      ),
    ),
  returns: z
    .array(
      z
        .string()
        .max(300)
        .regex(RETURN_PATH, 'a path inside the repo, no leading or trailing /, no .., .git or node_modules'),
    )
    .max(32)
    .optional()
    .meta(
      about(
        'files or directories the step writes that the caller reads: they travel to the step host and are copied back after the run. A directory is mirrored, deletions included, only after exit 0; a file the worktree changed meanwhile is kept',
        STEPS,
      ),
    ),
}

/** A step as the factory reads and stores it: the old words only (`expandSteps` writes the new ones into them). */
const Step = z.strictObject(STEP_FIELDS).superRefine((step, ctx) => {
  if (step.split !== undefined && (step.returns?.length || step.needs.includes('apple')))
    ctx.addIssue({
      code: 'custom',
      path: ['split'],
      message: 'a step with `returns` or `needs: [apple]` runs whole: its parts would write over each other',
    })
  if (step.native === true) {
    const beside = step.needs.filter((need) => need !== 'mac' && MINI_ONLY_NEEDS.includes(need))
    const problem = !step.needs.includes('mac')
      ? '`native` is for a step with `needs: [mac]`'
      : beside.length > 0
        ? `a step that needs ${beside.join(', ')} runs on the mini only`
        : step.dockerfile !== undefined
          ? 'a native step runs on macOS itself, in no image'
          : step.remote === false
            ? '`remote: false` keeps the step on the mini'
            : null
    if (problem !== null) ctx.addIssue({ code: 'custom', path: ['native'], message: problem })
  }
  if (step.remote !== true) return
  const held = step.needs.filter((need) => MINI_ONLY_NEEDS.includes(need))
  if (held.length > 0)
    ctx.addIssue({
      code: 'custom',
      path: ['remote'],
      message: `a step that needs ${held.join(', ')} runs on the mini only`,
    })
  if (step.needs.includes('browser') && step.dockerfile === undefined)
    ctx.addIssue({
      code: 'custom',
      path: ['dockerfile'],
      message: 'a step that needs a browser off the mini names the Dockerfile that provides it',
    })
})
export type Step = z.output<typeof Step>

const StepImage = RepoPath.optional().meta(
  about("`dockerfile` by its new name: the repo's own image for the step", STEPS),
)
const StepNetwork = z.boolean().optional().meta(about('`true`: the same as `needs: [network]`', STEPS))
const StepGit = z.boolean().optional().meta(about('`true`: the same as `needs: [git]`', STEPS))

/** A step as a file writes it: the old words and, beside each, the new one. */
const AuthoredStep = z.strictObject({
  ...STEP_FIELDS,
  image: StepImage,
  network: StepNetwork,
  git: StepGit,
  writes: STEP_FIELDS.returns.meta(
    about('`returns` by its new name: the files or directories the step writes back', STEPS),
  ),
  where: z
    .literal('mini')
    .optional()
    .meta(
      about(
        '`mini`: the step never leaves the mini, in place of `remote: false` and the needs `mac`, `apple`, `secrets`, `services`; needs `why`. Unset: the step may leave',
        STEPS,
      ),
    ),
  why: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional()
    .meta(about('why the step stays on the mini; with `where` only', STEPS)),
})

/** `steps.defaults`: what a step takes where it sets none itself. */
export const StepDefaults = z.strictObject({
  image: StepImage,
  platforms: StepPlatforms.optional().meta(about('the `platforms` of every step that states none', STEPS)),
  network: StepNetwork,
  git: StepGit,
  bun: StepBun.optional().meta(about('the `bun` of every step that states none', STEPS)),
  where: z
    .literal('mini')
    .optional()
    .meta(
      about(
        '`mini`: no step of the repo leaves the mini, a step the file does not name included, unless it says `remote` or `native: true` itself; needs `why`',
        STEPS,
      ),
    ),
  why: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .optional()
    .meta(about('why the repo stays on the mini, shown where a step was placed; with `where` only', STEPS)),
})

/**
 * Writes the new words and the defaults into today's `Step` words, so placement reads one shape. A step that says one
 * thing in an old and a new word is refused with the line to write.
 */
function expandSteps(
  { defaults: stated, ...steps }: { defaults?: z.output<typeof StepDefaults> } & Record<string, unknown>,
  ctx: z.RefinementCtx,
): { steps: Record<string, z.input<typeof Step>>; defaults?: z.output<typeof StepDefaults> } {
  const defaults: Partial<z.output<typeof StepDefaults>> = stated ?? {}
  const bare = (message: string) => ctx.addIssue({ code: 'custom', path: ['defaults', 'why'], message })
  if (defaults.where !== undefined && defaults.why === undefined)
    bare('`where: mini` needs the reason: write `why: <why it stays on the mini>`')
  if (defaults.where === undefined && defaults.why !== undefined)
    bare('`why` explains `where: mini`: write `where: mini` or remove `why`')
  const expanded = Object.entries(steps as Record<string, z.output<typeof AuthoredStep>>).map(
    ([name, authored]): [string, z.input<typeof Step>] => {
      const { image, network, git, writes, where, why, ...step } = authored
      const refuse = (key: string, message: string) => ctx.addIssue({ code: 'custom', path: [name, key], message })
      if (image !== undefined && step.dockerfile !== undefined)
        refuse('dockerfile', `write \`image: ${image}\` and remove \`dockerfile\``)
      if (writes !== undefined && step.returns !== undefined)
        refuse('returns', `write \`writes: [${writes.join(', ')}]\` and remove \`returns\``)
      for (const [need, word] of [['network', network] as const, ['git', git] as const]) {
        if (word !== undefined && step.needs.includes(need))
          refuse('needs', `write \`${need}: ${word}\` and remove \`${need}\` from \`needs\``)
      }
      if (where !== undefined) {
        const line = `write \`where: mini\` with its \`why\``
        if (why === undefined) refuse('why', '`where: mini` needs the reason: write `why: <why it stays on the mini>`')
        if (step.remote !== undefined) refuse('remote', `${line} and remove \`remote\``)
        const held = step.needs.filter((need) => MINI_ONLY_NEEDS.includes(need))
        if (held.length > 0) refuse('needs', `${line} and remove ${held.join(', ')} from \`needs\``)
      } else if (why !== undefined) refuse('why', '`why` explains `where: mini`: write `where: mini` or remove `why`')
      // the repo's own word holds a step that says nothing of where it runs
      const repoStays =
        defaults.where !== undefined && where === undefined && step.remote === undefined && step.native !== true

      const added = (['network', 'git'] as const).filter(
        (need) => !step.needs.includes(need) && (authored[need] ?? defaults[need]) === true,
      )
      // a native step runs in no image, so the default one is not its own
      const dockerfile = step.dockerfile ?? image ?? (step.native === true ? undefined : defaults.image)
      const platforms = step.platforms ?? defaults.platforms
      const bun = step.bun ?? defaults.bun
      const returns = step.returns ?? writes
      // a key is written only where it has a value: a stored row from before it must still read
      return [
        name,
        {
          ...step,
          needs: [...step.needs, ...added],
          ...(dockerfile !== undefined && { dockerfile }),
          ...(platforms !== undefined && { platforms }),
          ...(bun !== undefined && { bun }),
          ...(returns !== undefined && { returns }),
          ...((where !== undefined || repoStays) && { remote: false }),
        },
      ]
    },
  )
  return { steps: Object.fromEntries(expanded), defaults: stated }
}

/** `steps:` as a file writes it, read as the factory stores it: defaults and new words written into each step. */
export const ProjectSteps = z
  .object({
    defaults: StepDefaults.optional().meta(about('what every step takes where it sets none itself; not a step', STEPS)),
  })
  .catchall(AuthoredStep)
  // the catchall states no key pattern to an editor; `z.record(StepName, …)` below is what refuses a name
  .meta({ propertyNames: { pattern: '^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$' } })
  .transform(expandSteps)
  .pipe(z.object({ steps: z.record(StepName, Step), defaults: StepDefaults.optional() }))

const SIZE = /^(\d+(?:\.\d+)?)(MiB|GiB)$/
const PERCENT = /^(\d+(?:\.\d+)?)%$/
const DOCUMENT_SIZE = /^(\d+(?:\.\d+)?)(KiB|MiB)$/
/** A path inside the repo as git lists it: relative, no `.` or `..` segment, no backslash. */
const TRACKED_PATH = /^(?!\/)(?!(?:.*\/)?\.{1,2}(?:\/|$))[^\\]+$/
const THROUGHPUT = 'the throughput loop (apps/server/src/app/loops/throughput.ts)'

/** A `SIZE` in MiB; null: none stated. */
export const sizeMib = (size: string | undefined): number | null => {
  const match = size === undefined ? null : SIZE.exec(size)
  return match ? Number(match[1]) * (match[2] === 'GiB' ? 1024 : 1) : null
}

const Budgets = z.strictObject({
  fast: Duration({ min: 1000 }, 'a duration like 90s or 2m')
    .optional()
    .meta(
      about(
        "the most the median of a day's runs of the `checks.quick` target, else of `checks.fast`, may take (`5m`; with `checks.quick` and a `batch:` block, 5m unwritten); without `checks:`, of its `make check` runs; runs on a maintenance branch are not counted",
        THROUGHPUT,
      ),
    ),
  peak: z
    .string()
    .regex(SIZE, 'a size like 2GiB or 512MiB')
    .optional()
    .meta(
      about(
        'the most peak memory one check step may take (`4GiB`); steps on a maintenance branch are not counted, and a step that is no check counts once two sessions ran it within a week (a step the factory mutes, `MUTED_STEPS` in `throughput-loop.ts`, never counts)',
        THROUGHPUT,
      ),
    ),
  fail: z
    .string()
    .regex(PERCENT, 'a share like 10%')
    .refine((text) => {
      const share = Number(PERCENT.exec(text)?.[1])
      return share > 0 && share <= 100
    }, 'a share like 10%')
    .optional()
    .meta(
      about(
        "the most of a day's check steps that may exit non-zero (`30%`); a lead branch's steps before its merge and a maintenance branch's steps are not counted, and a breach needs the share on two days in a row",
        THROUGHPUT,
      ),
    ),
  documents: z
    .record(
      z.string().regex(TRACKED_PATH, 'a path inside the repo, such as docs/architecture.md'),
      z.string().regex(DOCUMENT_SIZE, 'a size like 60KiB or 1MiB'),
    )
    .optional()
    .meta(
      about(
        'byte budgets of named documents, a tracked path to a size (`docs/architecture.md: 60KiB`); a file over its size, or a path git does not track, is a hygiene finding of the `context` probe',
        'the hygiene context probe (apps/server/src/adapters/hygiene/probes/context.ts)',
      ),
    ),
})

/** The `budgets.documents` of a project as bytes, in the file's order; empty when it declares none. */
export function documentBudgetsOf(project: Pick<ProjectFile, 'budgets'>): { path: string; bytes: number }[] {
  return Object.entries(project.budgets.documents ?? {}).map(([path, text]) => {
    const size = DOCUMENT_SIZE.exec(text)
    return { path, bytes: Math.floor(Number(size?.[1]) * (size?.[2] === 'MiB' ? 1024 * 1024 : 1024)) }
  })
}

/** The `fast` budget of a project that states `checks.quick` and a `batch:` block and writes none: five minutes. */
const QUICK_BATCH_BUDGET_MS = 5 * 60_000

/**
 * A project's budgets as numbers: milliseconds, MiB, a share of 1; each `null` when the project sets none. `fastTarget`
 * is the last word (the make target or script) of the check a lead runs before each push: `checks.quick` where it states one, else `checks.fast`, without `checks:` the full gate's `check`:
 * `fast` judges the steps whose name ends in it.
 */
export function budgetsOf(project: Pick<ProjectFile, 'budgets' | 'checks'> & { batch?: unknown }): {
  fastTarget: string
  /** the measured check is `checks.quick`: its runs are judged as quick runs (a `quick_slow` signal) */
  quick: boolean
  fastMs: number | null
  peakMib: number | null
  failShare: number | null
} {
  const { fast, peak, fail } = project.budgets
  const share = fail === undefined ? null : PERCENT.exec(fail)
  const quick = project.checks?.quick !== undefined
  return {
    fastTarget: (project.checks?.quick ?? project.checks?.fast ?? 'make check').split(' ').at(-1) ?? 'check',
    quick,
    fastMs:
      fast !== undefined
        ? (durationMs(fast) ?? null)
        : quick && project.batch !== undefined
          ? QUICK_BATCH_BUDGET_MS
          : null,
    peakMib: sizeMib(peak),
    failShare: share ? Number(share[1]) / 100 : null,
  }
}

const LEAD_START = "the lead's start (apps/server/src/app/leads-start.ts, apps/server/src/adapters/hc/terminals.ts)"
const BRIEF = "the lead's brief (apps/server/src/domains/leads/brief.ts)"

/** The most variables a project's `env` may set, and the longest value: a lead's environment is a few switches, not a config store. */
const MAX_ENV_ENTRIES = 32
const MAX_ENV_VALUE = 500

/**
 * Names the factory or the host owns: the lead's identity and credentials (`FACTORY_`, `CLAUDE`, `ANTHROPIC_`,
 * `USAGE_`), and what changes how any program starts (`PATH`, `HOME`, `SHELL`, `USER`, the loader and shell-startup
 * variables). A project sets its own tools' switches, never these.
 */
const RESERVED_ENV =
  /^(?:FACTORY_|CLAUDE|ANTHROPIC_|USAGE_|LD_|DYLD_)|^(?:PATH|HOME|SHELL|USER|NODE_OPTIONS|BASH_ENV|ENV)$/

const EnvName = z
  .string()
  .regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'a variable name: letters, digits and underscore, not starting with a digit')
  .refine(
    (name) => !RESERVED_ENV.test(name),
    'a name the factory or the host owns (FACTORY_*, CLAUDE*, PATH, HOME, ...)',
  )

/** A string on one line: a number or a boolean in YAML is refused, so `1` and `true` are written quoted and mean what they say. */
const EnvValue = z
  .string()
  .max(MAX_ENV_VALUE)
  // oxlint-disable-next-line no-control-regex -- a value with a line break or NUL is not one environment entry
  .regex(/^[^\0\r\n]*$/, 'one line, no NUL')

const OffMiniCall = z
  .string()
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}(?: [A-Za-z_][A-Za-z0-9_]*=[A-Za-z0-9_./-]+)*$/,
    'a step name, its variables after it (`e2e E2E_SHARD=1/3`)',
  )

const Checks = z.strictObject({
  fast: CheckCommand.meta(
    about('what a lead runs locally before each push (`make check-fast`, `npm run typecheck && npm test`)', BRIEF),
  ),
  quick: CheckCommand.optional().meta(
    about(
      'what a lead runs before it takes the line in push mode (`make quick`); its run is the step `<project> quick`, which `budgets.fast` judges as a quick run and a `quick_slow` signal files',
      BRIEF,
    ),
  ),
  full: CheckCommand.default('make check').meta(
    about('the complete gate; `factory land` runs it where no CI proves the head', 'the brief and `factory land`'),
  ),
  ci: z
    .boolean()
    .default(false)
    .meta(
      about(
        "`true`: CI runs `full` on the pull request head (a push repo: on the pushed head), so the lead runs only `fast` and relies on that run (`make merge-guard` still demands it green; a push repo's `factory land` checks a rebased head with `fast`)",
        'the brief and `factory land`',
      ),
    ),
  ownSlots: z
    .boolean()
    .optional()
    .meta(
      about(
        "`true`: `fast` and `full` take their own test slots inside, so a lead's `factory slot run` around either one takes none and each inner step is queued and placed on its own. Leave it out where a check has no inner slot step: its load would go uncounted. No whole run is recorded, so a `budgets.fast` needs an inner step named with the check's last word",
        '`factory slot run` and the brief',
      ),
    ),
  offMini: z
    .array(
      z.union([
        OffMiniCall,
        z.strictObject({
          step: OffMiniCall.meta(
            about('the step name, its variables after it, as in the short form', '`factory land`'),
          ),
          jobs: z
            .array(z.string().min(1).max(100))
            .min(1)
            .max(8)
            .meta(about('the names of the CI jobs that hold the same tests as the step', '`factory land`')),
        }),
      ]),
    )
    .min(1)
    .max(32)
    .optional()
    .meta(
      about(
        'the steps that together are the full gate off the mini. Each entry names a step of `steps` with `remote: true`, or is `{ step, jobs }` with the names of the CI jobs that hold the same tests. Where those jobs wait for a hosted runner, `factory land` runs the step on the step hosts; a step is proven by green jobs or a green run there, and the head lands once all are. An entry with no job starts when any job waits. Unset: the land waits for CI',
        '`factory land`',
      ),
    ),
})
export type CheckTiers = z.output<typeof Checks>

/** The most probes a project may declare: each is a `make` run per weekly pass, and the pass files at most 3 probe findings. */
const MAX_DECLARED_PROBES = 16

const HYGIENE = 'the hygiene loop (apps/server/src/app/loops/hygiene.ts)'

const DeclaredProbe = z.strictObject({
  name: z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/, 'lowercase letters, digits and dashes, at most 64')
    .meta(about("the probe's name; a finding is keyed `probe:<name>`", HYGIENE)),
  target: z
    .string()
    .regex(/^[a-z0-9-]{1,64}$/, 'a Makefile target of lowercase letters, digits and dashes')
    .meta(
      about(
        'the Makefile target the loop runs as `make <target>` in a throwaway checkout; any exit but 0 is a finding',
        HYGIENE,
      ),
    ),
})

const SkippedProbe = z.strictObject({
  probe: z.enum(SKIPPABLE_PROBES).meta(about('the built-in probe switched off', HYGIENE)),
  reason: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .meta(about('why: a probe is never switched off without one; the pass shows it', HYGIENE)),
})

const MAX_WAIVERS = 50

const WaivedFinding = z.strictObject({
  key: z
    .string()
    .trim()
    .min(1)
    .max(300)
    .regex(/^[^\0\r\n]*$/, 'one line, no NUL')
    .refine((key) => key !== 'check', '`check` is not waived: set `hygiene.check: false`')
    .meta(
      about(
        "the finding's exact key, as the Issue and the project page show it (`links:docs/a.md`, `probe:<name>`, `judgment:<kind>:<path>`)",
        HYGIENE,
      ),
    ),
  reason: z.string().trim().min(1).max(300).meta(about('why this one stays', HYGIENE)),
  until: z
    .string()
    .regex(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'a day as YYYY-MM-DD')
    .optional()
    .meta(
      about(
        'the last day the waiver holds: from the next day on the finding is filed again. Unset: it holds until removed',
        HYGIENE,
      ),
    ),
})

/** The most page globs a project may declare. */
const MAX_PAGES = 8

const HygienePageEntry = z.strictObject({
  glob: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .meta(
      about(
        'tracked files (a glob from the repo root) the weekly document judgment reads with the Markdown ones; every `llms.txt` and `llms-full.txt` is read without a declaration',
        HYGIENE,
      ),
    ),
  against: z
    .string()
    .regex(/^[A-Za-z0-9._-]{1,64}$/, 'the name of another project')
    .optional()
    .meta(
      about(
        "the project whose product these files make claims about: they are judged against that project's code at its default branch; never a work project",
        HYGIENE,
      ),
    ),
})
export type HygienePage = z.output<typeof HygienePageEntry>

/** The ecosystems the `deps` probe reads. */
const DEPENDENCY_ECOSYSTEMS = ['npm', 'cargo', 'python', 'swift', 'docker', 'actions', 'runtime'] as const
export type DependencyEcosystem = (typeof DEPENDENCY_ECOSYSTEMS)[number]

const MAX_HOLDS = 50

const DependencyHoldEntry = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(214)
    .meta(
      about(
        'the dependency as the refresh names it: a package, a crate, an image, `owner/repo` of an action, `bun` or `node` for a runtime',
        HYGIENE,
      ),
    ),
  version: z
    .string()
    .regex(/^\d+(\.\d+)*(-[0-9A-Za-z.-]+)?$/, 'a version line in quotes, like "4" or "9.3"')
    .meta(
      about(
        'the version line not taken: `"4"` holds every 4.x and lapses when 5 is the newest. While the newest version is on the line, an older newer one is not offered either',
        HYGIENE,
      ),
    ),
  reason: z.string().trim().min(1).max(300).meta(about('why: the plan and the Setup view show it', HYGIENE)),
  ecosystem: z
    .enum(DEPENDENCY_ECOSYSTEMS)
    .default('npm')
    .meta(about(`whose dependency it is (${DEPENDENCY_ECOSYSTEMS.join(', ')}; default npm)`, HYGIENE)),
})
export type DependencyHold = z.output<typeof DependencyHoldEntry>

const DepsBar = z.strictObject({
  runtimeStaleDays: z
    .number()
    .int()
    .min(1)
    .max(365)
    .optional()
    .meta(
      about(
        `a runtime dependency a minor or more behind whose latest version is at least this many days old files the \`deps\` refresh (default ${HYGIENE_DEFAULTS.deps.runtimeStaleDays}); needs \`reason\``,
        HYGIENE,
      ),
    ),
  behindRows: z
    .number()
    .int()
    .min(1)
    .max(1000)
    .optional()
    .meta(
      about(
        `this many dependencies behind in all (after their cooldown, patches and dev tools included) file the \`deps\` refresh (default ${HYGIENE_DEFAULTS.deps.behindRows}); needs \`reason\``,
        HYGIENE,
      ),
    ),
})

const Hygiene = z
  .strictObject({
    check: z
      .boolean()
      .default(true)
      .meta(
        about(
          "`false`: the repo's `make check` needs a lab the factory host does not have, so the weekly pass skips its `check` probe (with `reason`)",
          HYGIENE,
        ),
      ),
    reason: z
      .string()
      .trim()
      .min(1)
      .max(300)
      .optional()
      .meta(
        about(
          'why `check` is false, or why `idleAfterDays` or `deps` depart from the defaults; required then',
          HYGIENE,
        ),
      ),
    idleAfterDays: z
      .number()
      .int()
      .min(0)
      .max(3650)
      .optional()
      .meta(
        about(
          `days without a commit on the default branch after which the repo is idle: its \`deps\` refresh and document judgment run monthly instead of weekly (default ${HYGIENE_DEFAULTS.idleAfterDays}); 0 is never idle; needs \`reason\``,
          HYGIENE,
        ),
      ),
    deps: DepsBar.optional().meta(
      about('the bar the `deps` refresh must clear before it is filed; a key left out keeps its default', HYGIENE),
    ),
    readme: z
      .literal('sells')
      .optional()
      .meta(
        about(
          'the repo sells: the `readme` probe also refuses a README with no picture before its first command (absent: no picture is asked for)',
          HYGIENE,
        ),
      ),
    pages: z
      .array(HygienePageEntry)
      .max(MAX_PAGES)
      .default([])
      .meta(
        about(
          `pages beyond the Markdown documents that make claims about code, at most ${MAX_PAGES}; a file two globs match takes the first`,
          HYGIENE,
        ),
      ),
    holds: z
      .array(DependencyHoldEntry)
      .max(MAX_HOLDS)
      .default([])
      .meta(
        about(
          "dependency versions the repo cannot take, each with its reason: held rows never count toward the `deps` bar and the scripted fix leaves them. A high advisory with a fixed version still files. An installed package's exact peer dependency holds without an entry",
          HYGIENE,
        ),
      ),
    waive: z
      .array(WaivedFinding)
      .max(MAX_WAIVERS)
      .refine((list) => new Set(list.map((entry) => entry.key)).size === list.length, 'a key is named once')
      .default([])
      .meta(
        about(
          `single findings the repo keeps as they are, each with its reason, at most ${MAX_WAIVERS}: the pass neither files nor reopens that key, and no scripted fix touches it; removing the line or passing its \`until\` lifts it`,
          HYGIENE,
        ),
      ),
    skip: z
      .array(SkippedProbe)
      .max(SKIPPABLE_PROBES.length)
      .refine((list) => new Set(list.map((entry) => entry.probe)).size === list.length, 'a probe is named once')
      .default([])
      .meta(
        about(`built-in probes the repo opts out of, each with its reason (${SKIPPABLE_PROBES.join(', ')})`, HYGIENE),
      ),
    only: z
      .array(z.enum(ONLY_PROBES))
      .max(ONLY_PROBES.length)
      .refine((list) => new Set(list).size === list.length, 'a probe is named once')
      .default([])
      .meta(
        about(
          `the repo is swept for these opt-in probes (${ONLY_PROBES.join(', ')}) and nothing else: no \`make check\`, no document judgment, none of its documents read. It is also the one way a work or host-local project is swept at all (NL78); without it those stay skipped`,
          HYGIENE,
        ),
      ),
    probes: z
      .array(DeclaredProbe)
      .max(MAX_DECLARED_PROBES)
      .refine((list) => new Set(list.map((probe) => probe.name)).size === list.length, 'probe names are unique')
      .default([])
      .meta(about(`the repo's own weekly probes, at most ${MAX_DECLARED_PROBES}`, HYGIENE)),
  })
  .refine(
    (hygiene) =>
      hygiene.reason !== undefined ||
      (hygiene.check && hygiene.idleAfterDays === undefined && hygiene.deps === undefined),
    {
      message: '`reason` is required when `check` is false or `idleAfterDays` or `deps` is set',
      path: ['reason'],
    },
  )

/** The most leads a repo, or a lane of it, may state: a value above is clamped to it, with a warning, never refused. */
export const MAX_LEADS = 64

/**
 * The leads of a repo whose `project.yaml` states none (and of a repo with none): no cap beyond the host, whose memory
 * fit, load and accounts hold work back. A `leads: N` below it is an exception the file gives its reason for (NL32).
 */
export const DEFAULT_LEADS = MAX_LEADS

/**
 * What a comment beside a `leads:` cap says it is for, as the factory reads it (docs/decisions.md, NL48). A cap holds work back
 * for a resource, and a resource the factory already models needs none: the merge window is `factory merge-lock`'s, the
 * deploy queue `factory deploy-lock`'s, disk is admitted by the learned size of a worktree. `unrecorded` is a comment that says
 * no reason was recorded; `other` is a resource the factory does not model, which a cap may stand for.
 */
export type CapReason = 'merge' | 'deploy' | 'disk' | 'unrecorded' | 'other'

const CAP_REASONS: readonly { reason: Exclude<CapReason, 'other'>; pattern: RegExp; hint: string }[] = [
  {
    reason: 'unrecorded',
    pattern: /no reason (was |has been )?(recorded|given|stated)/i,
    hint: 'a cap with no reason is a claim about a resource nobody measured: remove it',
  },
  {
    reason: 'merge',
    pattern: /merge[- ](window|queue|lock)/i,
    hint: 'the merge window is serialised by `factory merge-lock`, so a lead that waits for it costs the host next to nothing: remove the cap',
  },
  {
    reason: 'deploy',
    pattern: /deploy[- ](queue|window|lock)/i,
    hint: 'the deploy queue is serialised by `factory deploy-lock`: remove the cap',
  },
  {
    reason: 'disk',
    pattern: /\bdisk\b|\btarget\/|worktree size|gib each|gb each/i,
    hint: 'disk is admitted by the learned size of a worktree against the free disk (a lead that does not fit stays queued): remove the cap',
  },
]

/** The resource a cap's comment names, with where the factory holds it instead (`hint`). */
export function capReasonOf(comment: string | null): { reason: CapReason; hint: string | null } {
  const found = comment === null ? undefined : CAP_REASONS.find((r) => r.pattern.test(comment))
  return found ? { reason: found.reason, hint: found.hint } : { reason: 'other', hint: null }
}

const ADMISSION = 'admission (apps/server/src/app/capacity-admit.ts)'

const LaneLeads = z.number().int().min(1).max(MAX_LEADS)

/** One lane as a file writes it: a cap on its leads, as a number or `{leads}`. */
const AuthoredLane = z.union([
  LaneLeads.meta(about('how many leads of the lane run at once', ADMISSION)),
  z
    .strictObject({
      leads: LaneLeads.meta(about('how many leads of the lane run at once', ADMISSION)),
      memory: z
        .unknown()
        .optional()
        .meta(retired('Retired: no admission reserves memory for a lane. Accepted and dropped. Remove it.')),
    })
    .transform(({ memory: _memory, ...kept }) => kept),
])

/** A lane as stored. */
const toStoredLane = (lane: z.output<typeof AuthoredLane>): { leads: number } =>
  typeof lane === 'number' ? { leads: lane } : lane

const ShipRule = z
  .strictObject({
    paths: z
      .array(z.string().min(1))
      .min(1)
      .optional()
      .meta(
        retired(
          'Retired: read by nothing; no code ever matched a change against these globs. The factory reads only whether any rule ships `via: pr`. Remove it.',
        ),
      ),
    via: z
      .enum(['push', 'pr'])
      .meta(
        about(
          '`pr`: changes land through a pull request, so the Watch expects CI on the head; `push`: straight to the default branch',
          WATCH,
        ),
      ),
  })
  .transform(({ paths: _paths, ...kept }) => kept)

const INTAKE = 'intake (apps/server/src/domains/planning/signals.ts)'

const Signals = z.strictObject({
  github: z
    .strictObject({
      label: z
        .string()
        .min(1)
        .max(50)
        .regex(/^[A-Za-z0-9 ._-]+$/, 'letters, digits, space, dot, dash and underscore')
        .default('factory')
        .meta(about('a GitHub issue with this label is filed as a signal, whoever opened it', INTAKE)),
      checks: z
        .boolean()
        .optional()
        .meta(
          about(
            "a red check on the default branch's head is filed as an incident, healed when green; watched for every project but a work one, with or without this block, until `false`",
            INTAKE,
            { shownDefault: true },
          ),
        ),
      author: z
        .string()
        .regex(/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/, 'a GitHub login')
        .optional()
        .meta(about('every new issue this login opens is filed without the label; set together with `since`', INTAKE)),
      since: z
        .string()
        .regex(/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2})?Z)?$/, 'YYYY-MM-DD or YYYY-MM-DDTHH:MM(:SS)Z')
        .refine((value) => !Number.isNaN(Date.parse(value)), 'a real date')
        .optional()
        .meta(about('issues of `author` opened before this are never filed; set together with `author`', INTAKE)),
    })
    .refine((github) => (github.author === undefined) === (github.since === undefined), {
      message: '`author` and `since` are set together: both or neither',
    })
    .optional()
    .meta(about("which of the repo's GitHub issues come in as signals, and `checks: false`", INTAKE)),
  launchd: z
    .array(z.string().min(1).max(200))
    .max(64)
    .optional()
    .meta(
      about(
        'LaunchAgent labels on the mini whose crash or failed exit is filed as a signal on this repo',
        'launchd intake (apps/server/src/adapters/intake/launchd.ts)',
      ),
    ),
})

const BATCH = 'the batch loop (apps/server/src/app/loops/batch.ts)'

const Batch = z.strictObject({
  changes: z
    .number()
    .int()
    .min(1)
    .max(100)
    .default(10)
    .meta(about('so many landed changes since the last tested commit start a run', BATCH)),
  after: Duration({ min: UNIT_MS.m, max: UNIT_MS.d }, 'a duration like 30m or 2h, at least 1m and at most 1d')
    .default('60m')
    .meta(about('the oldest untested change waits at most this long for a run', BATCH)),
  workflow: z
    .string()
    .regex(CI_WORKFLOW, 'a workflow file name in .github/workflows, such as full.yml')
    .default(FULL_CI_WORKFLOW)
    .meta(
      about(
        'the workflow that runs the batch: started with the input `sha`, its run named `CI full run of <sha>`',
        BATCH,
      ),
    ),
  inputs: z
    .record(
      z.string().regex(/^(?!sha$)[A-Za-z_][A-Za-z0-9_-]*$/, 'an input name of the workflow other than sha'),
      z.string().max(200),
    )
    .refine((inputs) => Object.keys(inputs).length <= 9, 'at most 9 inputs besides sha')
    .default({})
    .meta(about('inputs the workflow is started with besides `sha`', BATCH)),
  paths: z
    .array(z.string().min(1).max(200))
    .max(50)
    .default([])
    .meta(
      about(
        'globs of the files the batch tests (`*` within a folder, `**` across folders): a change that touches none counts as tested without a run. Empty: every file',
        BATCH,
      ),
    ),
})

const HealRule = z.strictObject({
  when: z
    .string()
    .regex(
      /^(kuma|hyperdx|github|checks|launchd)\.down$/,
      '`<source>.down` of kuma, hyperdx, github, checks or launchd',
    )
    .meta(about('`<source>.down`: the alert this rule settles', 'intake (apps/server/src/app/intake.ts)')),
  grace: Duration({ max: MAX_GRACE_MS }, 'a duration like 30s, 30m, 2h or 1d, at most 1d').meta(
    about(
      'how long the `down` waits for its `up` before it is filed (at most 1d)',
      'intake (apps/server/src/app/intake.ts)',
    ),
  ),
  runbook: z
    .literal('make restart')
    .optional()
    .meta(about('run first, before the grace starts', 'intake (apps/server/src/app/intake.ts)')),
  max: z
    .number()
    .int()
    .min(1)
    .max(5)
    .default(1)
    .meta(about('how many heals in a row before it is filed anyway', 'intake (apps/server/src/app/intake.ts)')),
})

/** Who merges a change of a repo. */
export const MERGERS = ['factory', 'person'] as const
export type Merger = (typeof MERGERS)[number]

const MAX_ACCOUNTS = 8
const MAX_RULES = 8
const MERGE_CONSUMER =
  'factory land (apps/cli/src/land.ts) and the lead brief (apps/server/src/domains/leads/brief.ts), through projectMerger'
const ACCOUNTS_CONSUMER = 'admission and the account move (apps/server/src/domains/capacity/accounts.ts, pickAccount)'
const RULES_CONSUMER = 'the lead brief (apps/server/src/domains/leads/brief.ts, apps/server/src/app/leads-checks.ts)'

/** A Claude account's name in the accounts registry. */
const AccountName = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/, 'an account name: lowercase letters, digits and dash')

/** A rules file: a path inside the repo (no `..` segment) or an absolute path on the host; one line, no backslash. */
const RulesPath = z
  .string()
  .min(1)
  .max(300)
  .regex(/^[^\0\n\\]+$/, 'a path on one line, no backslash')
  .refine((path) => !path.endsWith('/') && !/(?:^|\/)\.\.(?:\/|$)/.test(path), 'a file path with no .. segment')

/** How a plan folder's rows are filed: `ready`, each when what it waits for is done; `merge`, every row once its file lands. */
export const PLAN_FILINGS = ['ready', 'merge'] as const
export type PlanFilingMode = (typeof PLAN_FILINGS)[number]

const PLANNING_PASS = 'the planning pass (apps/server/src/app/planning-pass.ts)'

const PlanFiling = z.strictObject({
  filing: z
    .enum(PLAN_FILINGS)
    .default('ready')
    .meta(
      about(
        "`ready`: a folder row is filed when every row it waits for is done and its time has come. `merge`: every open folder row is filed on the first planning pass after its file lands, in dependency order, its `after`, `needs`, `follows` and `supersedes` written as the Issue's edges and its `gates` as its gates; a wait on a row not filed yet holds the Issue until that row files. Rows of `docs/plan.yaml` file as `ready` either way. Switching back files the rest the old way and no row twice",
        PLANNING_PASS,
      ),
    ),
})

const ABOUT = 'the project check (packages/project-lint/src/index.ts); no other code reads it yet'

/** Words on one line: a heading, a list entry or a label takes no line break. */
const OneLine = z.string().regex(/^\S.*$/, 'one line that starts with no space')

/** One line of prose, closed with a full stop. */
const Sentence = z.string().regex(/^\S.*\.$/, 'one line that ends in a full stop')

export const AboutPackage = z.strictObject({
  registry: z.enum(['npm', 'ghcr', 'brew']).meta(about('where the package is published', ABOUT)),
  name: z
    .string()
    .regex(/^\S+$/, 'a package name without spaces')
    .meta(
      about(
        'its full name there (`basalt-ui`, `ghcr.io/<owner>/<image>`, `<owner>/tap/<formula>` for Homebrew). The README badge depends on registry and name: npm shows the npm version, ghcr and tap brew names (with a slash) the latest GitHub release, other brew names the Homebrew formula version',
        ABOUT,
      ),
    ),
})

export const AboutFigure = z.strictObject({
  label: OneLine.meta(about('what the number counts (`users`)', ABOUT)),
  url: HttpUrl.meta(about('the address that answers with JSON', ABOUT)),
  path: z
    .string()
    .regex(/^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/, 'keys or indexes joined by dots, like data.0.count')
    .meta(about('where the number sits in the answer: keys or list indexes joined by dots (`data.0.count`)', ABOUT)),
  floor: z.number().int().min(1).meta(about('the number is rounded down to a multiple of this (`1000`)', ABOUT)),
})

/**
 * `about:`: the one public record of the project, from which every place that describes it is written. It names other
 * projects (`parent`, `uses`) that this file cannot see, so whether they exist is not judged here.
 */
const About = z.strictObject({
  title: OneLine.max(40).meta(about('the display name, at most 40 characters', ABOUT)),
  line: Sentence.max(100).meta(
    about(
      'the short description: one line of at most 100 characters that ends in a full stop and starts with what the project is',
      ABOUT,
    ),
  ),
  text: Sentence.max(240).meta(
    about('the long description: one line of at most 240 characters that ends in a full stop', ABOUT),
  ),
  state: z
    .enum(['live', 'beta', 'building', 'personal'])
    .meta(
      about(
        'how far it is. `live`: in use and supported; `beta`: usable, may still break; `building`: not released; `personal`: built for its owner, public to read',
        ABOUT,
      ),
    ),
  group: z
    .enum(['product', 'stack'])
    .meta(
      about('the group it is shown in: `product` for people to use, `stack` for what products are built with', ABOUT),
    ),
  parent: Slug.optional().meta(about('the project it is shown under, by its `name`; never itself', ABOUT)),
  site: HttpUrl.optional().meta(about("the project's own site", ABOUT)),
  docs: HttpUrl.optional().meta(about('its documentation, when that has an address of its own', ABOUT)),
  packages: z.array(AboutPackage).optional().meta(about('the packages it publishes, the main one first', ABOUT)),
  topics: z
    .array(z.string().regex(/^[a-z0-9-]{1,50}$/, 'lowercase letters, digits and hyphens, at most 50 characters'))
    .max(8)
    .refine((topics) => new Set(topics).size === topics.length, 'a topic is named twice')
    .meta({
      ...about(
        'up to 8 different topics for GitHub and the package keywords: lowercase letters, digits and hyphens, at most 50 characters each',
        ABOUT,
      ),
      uniqueItems: true,
    }),
  uses: z
    .array(Slug)
    .meta(about('the sibling projects it is built with, by their `name`; `[]` for none, never itself', ABOUT)),
  facts: z
    .array(OneLine.max(110))
    .min(3)
    .max(5)
    .meta(about('three to five facts a visitor can check, each one line of at most 110 characters', ABOUT)),
  figures: z
    .array(AboutFigure)
    .max(3)
    .optional()
    .meta(about('up to 3 live numbers, each read from a JSON answer', ABOUT)),
  credit: RepoPath.optional().meta(
    about("the file of the project's site whose footer names each project of `uses`", ABOUT),
  ),
  private: z.boolean().default(false).meta(about('`true`: the GitHub repo is private, so nothing links to it', ABOUT)),
  show: z.boolean().default(false).meta(about('`true`: the project is in the public list', ABOUT)),
})

/** How many member repos one home project may list. */
const SHIPPING = 'the landing read and the Setup view (apps/server/src/read/landing-shipping.ts)'

const Shipping = z.strictObject({
  noBatch: OneLine.max(200)
    .optional()
    .meta(about('why all tests do not run in batches although the limit is passed; refused beside `batch`', SHIPPING)),
  noCadence: OneLine.max(200)
    .optional()
    .meta(
      about(
        'why releases do not leave on a timer although the limit is passed; refused beside `deploy.cadence`',
        SHIPPING,
      ),
    ),
})

const MAX_MEMBERS = 50

const MEMBER_CONSUMERS =
  'the dependabot probe (apps/server/src/adapters/hygiene/probes/dependabot.ts), factory land (apps/cli/src/land.ts), the lead brief (apps/server/src/domains/leads/brief.ts) and factory issue ship --repo (apps/server/src/app/quality-ship.ts)'

/** One clone under a home project's checkout, and who merges a change of it. */
const Member = z
  .strictObject({
    path: RepoPath.meta(
      about(
        "the member's checkout, relative to the project's checkout (`repos/some-service`); it must stay inside it, links followed",
        MEMBER_CONSUMERS,
      ),
    ),
    merge: z
      .enum(MERGERS)
      .default('person')
      .meta(about('who merges an ordinary change of the member', MEMBER_CONSUMERS)),
    dependabot: z
      .enum(MERGERS)
      .optional()
      .meta(
        about(
          'who merges a pull request that app/dependabot opened, by its author on GitHub and never its branch name; unset: as `merge`',
          MEMBER_CONSUMERS,
        ),
      ),
  })
  .transform((member) => ({ ...member, dependabot: member.dependabot ?? member.merge }))
export const Members = z
  .array(Member)
  .max(MAX_MEMBERS)
  .refine((list) => new Set(list.map((member) => member.path)).size === list.length, 'a member is named once')
export type ProjectMember = z.output<typeof Member>

/** The author GitHub reports for a pull request Dependabot opened. */
export const DEPENDABOT_LOGIN = 'app/dependabot'

/** Why a committed file with `members` is refused. */
export const COMMITTED_MEMBERS =
  'members is a key of a host-local project file only: a committed project.yaml cannot say who merges other repos'

const projectObject = () =>
  z
    .strictObject({
      apiVersion: z
        .literal(PROJECT_API_VERSION)
        .meta(
          about(
            `the file format; \`${PROJECT_API_VERSION}\`, any other is a broken file`,
            'sync (apps/server/src/domains/planning/sync.ts)',
          ),
        ),
      name: Slug.meta(
        about(
          "the repo's directory name; in a lead's clone `project check` and `land` read the one its `hub/<name>.git` origin names; any other name is refused",
          'sync (apps/server/src/domains/planning/sync.ts)',
        ),
      ),
      host: Slug.optional().meta(
        about(
          "the host the repo's alerts sit on, a key of config/infra.json's hosts (`macmini`, which `mini` also names), so its Kuma and HyperDX alerts join that host's incident; it wins over the hosts of `deploy.targets`",
          INTAKE,
        ),
      ),
      deploy: Deploy.default(() => Deploy.parse({})).meta(
        about('how a shipped change is deployed and watched', WATCH, { shownDefault: {} }),
      ),
      // no schema default, like `deploy.public`: a stored row carries the key only when the file names it
      views: z
        .array(z.string().min(1))
        .optional()
        .meta(
          about(
            'globs of the files that draw what a user sees (`App/Sources/History*.swift`). A ship that landed one of them takes `--picture <file>` or `--no-picture "<why>"`, else it is refused. Unset: no ship is asked',
            'the ship gate (apps/server/src/domains/quality/gate.ts)',
          ),
        ),
      ship: z
        .array(ShipRule)
        .min(1)
        .default(() => [{ via: 'push' as const }])
        .meta(
          about('how a change lands: a list of `{ via }` rules; any `via: pr` makes the Watch expect CI', WATCH, {
            shownDefault: [{ via: 'push' }],
          }),
        ),
      work: z
        .boolean()
        .default(false)
        .meta(
          about(
            '`true`: the repo stays a work repo though it has a project.yaml: the read token never sees its words and it hears the owner and the lead of an Issue only. For a repo of another organisation the factory builds in',
            'read redaction and intake (apps/server/src/domains/planning/signals.ts, apps/server/src/api/planning.ts)',
          ),
        ),
      merge: z
        .enum(MERGERS)
        .optional()
        .meta(
          about(
            'who merges a change of this repo: `factory` (the lead lands it, by an admin merge where the forge wants a review) or `person` (a person approves it: `factory land` waits for the approval and holds no merge window). Unset: `person` for a host-local file, `factory` for a committed one',
            MERGE_CONSUMER,
          ),
        ),
      // no schema default: a stored row carries the key only when the file names it, so an older release still reads the row
      members: Members.optional().meta(
        about(
          'only in a host-local file: the repos cloned under this checkout that the project covers. A member with a project file of its own follows that file instead',
          MEMBER_CONSUMERS,
        ),
      ),
      accounts: z
        .array(AccountName)
        .max(MAX_ACCOUNTS)
        .optional()
        .meta(
          about(
            "the Claude accounts (names in the factory's accounts registry, `me2`) that may work in this repo; unset: every account",
            ACCOUNTS_CONSUMER,
          ),
        ),
      rules: z
        .array(RulesPath)
        .max(MAX_RULES)
        .optional()
        .meta(
          about(
            `where the repo's own rules are, up to ${MAX_RULES} files: a path inside the repo (\`docs/rules.md\`) or an absolute one on the host. The lead's brief points at them`,
            RULES_CONSUMER,
          ),
        ),
      leads: z
        .number()
        .int()
        .min(1)
        .max(MAX_LEADS)
        .default(DEFAULT_LEADS)
        .meta(
          about(
            `how many leads may work in the repo at once (one more for a fix while the line is stopped). Unset: ${DEFAULT_LEADS}, no cap beyond the host's memory, load and accounts; a value above ${MAX_LEADS} is clamped with a warning. A lower cap is an exception the file gives its reason for (NL32)`,
            ADMISSION,
          ),
        ),
      lanes: z
        .record(LaneName, AuthoredLane)
        .transform((lanes) =>
          Object.fromEntries(Object.entries(lanes).map(([name, value]) => [name, toStoredLane(value)])),
        )
        .default({})
        .meta(
          about(
            'resources inside the repo: `{apple: 1}` (or `{apple: {leads: 1}}`) lets one lead of lane apple run at once. A lane a row or Issue names and this does not declare is unlimited within `leads`',
            ADMISSION,
            { shownDefault: {} },
          ),
        ),
      env: z
        .record(EnvName, EnvValue)
        .refine((env) => Object.keys(env).length <= MAX_ENV_ENTRIES, `at most ${MAX_ENV_ENTRIES} variables`)
        .default({})
        .meta(
          about(
            `variables exported into every lead's session in this repo (\`ORB_FORMAT: json\`), at start and when a dormant lead is resumed; values are strings of one line, at most ${MAX_ENV_VALUE} characters, and this file is public: never a secret. A name the factory or the host owns (\`FACTORY_*\`, \`CLAUDE*\`, \`ANTHROPIC_*\`, \`USAGE_*\`, \`PATH\`, \`HOME\`, ...) is refused`,
            LEAD_START,
            { shownDefault: {} },
          ),
        ),
      slots: Slots.default({}).meta(
        about("the repo's test-slot limits", 'test slots (apps/server/src/app/capacity-slots.ts)'),
      ),
      steps: ProjectSteps.default({ steps: {} }).meta(
        about(
          "the repo's named steps (`unit`, `layout`): the Makefile target, what each needs and where the factory may run it. A step not named has no declared need, so the factory learns it like one that says nothing about `remote`; where the file has `steps.defaults` it takes them, else it takes the `mac` and `browser` needs of the other steps, and with either stays on the mini",
          STEPS,
          { shownDefault: {} },
        ),
      ),
      budgets: Budgets.default({}).meta(
        about(
          "what the repo's checks may cost; a day over one is a signal on the repo. A key left out is no budget",
          THROUGHPUT,
        ),
      ),
      checks: Checks.nullable()
        .default(null)
        .meta(
          about(
            "check tiers: a fast local check and the full gate (CI's when `ci` is true). Unset: the lead runs `make check`",
            BRIEF,
          ),
        ),
      ciWorkflow: z
        .string()
        .regex(CI_WORKFLOW, 'a workflow file name in .github/workflows, such as ci.yml')
        .default(DEFAULT_CI_WORKFLOW)
        .meta(
          about(
            "the file name of the repo's CI workflow (`ci.yml`, `build.yml`; `ci.yml` in a repo that holds no such file and one other workflow means that workflow): the run of it on the head is the CI `factory land` waits for and `make merge-guard` (`MERGE_GUARD_WORKFLOW`) judges",
            'the land verb (apps/cli/src/land.ts)',
          ),
        ),
      batch: Batch.optional().meta(
        about(
          'when all tests run on the default branch: the batch workflow is started on its newest commit. Unset: never',
          BATCH,
        ),
      ),
      // no schema default, like `views`: a stored row carries the key only when the file names it
      shipping: Shipping.optional().meta(
        about(
          'why a project over a limit keeps testing or releasing change by change. Both ways are derived from the file and the last seven days; write a sentence only where `factory read landing` says one is missing. Unset: none',
          SHIPPING,
        ),
      ),
      doctor: MakeCommand.nullable()
        .default(null)
        .meta(
          about(
            '`make doctor`: a read-only command of seconds that exits 0 when this host can run the project, else non-zero with one line per missing prerequisite and its fix. Red keeps every lead of the repo from being admitted (but the lead of the Issue self-watch files to fix it) and the hygiene `check` probe from running',
            `${ADMISSION} and ${HYGIENE}`,
          ),
        ),
      hygiene: Hygiene.default(() => Hygiene.parse({})).meta(
        about('what the weekly hygiene pass runs on the repo', HYGIENE),
      ),
      signals: Signals.default({}).meta(
        about('which automatic sources the repo listens to; a work repo lists none and hears the owner only', INTAKE),
      ),
      plan: PlanFiling.default(() => PlanFiling.parse({})).meta(
        about('how the rows of the plan folder (`docs/plan/`) become Issues', PLANNING_PASS, {
          shownDefault: { filing: 'ready' },
        }),
      ),
      about: About.optional().meta(
        about(
          'the public record of the project: its name, descriptions, state, links, packages, topics and facts, in one place. Unset: the project has none. A work repo cannot have one',
          ABOUT,
        ),
      ),
      heal: z
        .array(HealRule)
        .max(32)
        .default([])
        .meta(
          about(
            'alerts that wait for their own recovery before they are filed',
            'intake (apps/server/src/app/intake.ts)',
          ),
        ),
      policy: z
        .unknown()
        .optional()
        .meta(
          retired(
            'Retired: a Decision takes its default or reaches the owner, with no policy. Accepted and dropped. Remove it.',
          ),
        ),
      jobs: z.unknown().optional().meta(retired('Retired with the old core; accepted and dropped. Remove it.')),
      ticktick: z.unknown().optional().meta(retired('Retired with the old core; accepted and dropped. Remove it.')),
    })
    .superRefine((project, ctx) => {
      project.checks?.offMini?.forEach((entry, i) => {
        const refuse = (message: string) => ctx.addIssue({ code: 'custom', path: ['checks', 'offMini', i], message })
        const { step: name, vars } = offMiniStep(typeof entry === 'string' ? entry : entry.step)
        const step = project.steps.steps[name]
        if (step?.remote !== true) return refuse(`"${name}" names no step of \`steps\` with \`remote: true\``)
        const unknown = vars.map((word) => word.split('=')[0]).filter((word) => !step.vars?.includes(word ?? ''))
        if (unknown.length > 0) refuse(`step "${name}" declares no \`vars\` ${unknown.join(', ')}`)
      })
    })
    .superRefine((project, ctx) => {
      const refuse = (key: string, message: string) =>
        ctx.addIssue({ code: 'custom', path: ['shipping', key], message })
      if (project.shipping?.noBatch !== undefined && project.batch !== undefined)
        refuse('noBatch', '`noBatch` says why there is no `batch`: remove one of the two')
      if (project.shipping?.noCadence !== undefined && project.deploy.cadence !== undefined)
        refuse('noCadence', '`noCadence` says why there is no `deploy.cadence`: remove one of the two')
    })
    .superRefine((project, ctx) => {
      if (project.about === undefined) return
      const refuse = (path: (string | number)[], message: string) => ctx.addIssue({ code: 'custom', path, message })
      if (project.work) refuse(['about'], 'a work repo is not described in public: remove `about`')
      if (project.about.parent === project.name) refuse(['about', 'parent'], 'a project is not its own parent')
      project.about.uses.forEach((name, i) => {
        if (name === project.name) refuse(['about', 'uses', i], 'a project does not use itself')
      })
    })
    .transform(({ jobs: _jobs, ticktick: _ticktick, steps, ...kept }) => ({
      ...kept,
      steps: steps.steps,
      // the file's `steps.defaults`: what a step the file does not name takes (`unnamedStep`); stored beside the steps
      stepDefaults: steps.defaults,
    }))

/**
 * `project.yaml` as a file writes it. A key the schema does not know is an error, so a typo is not read as a default;
 * a retired key is accepted and dropped so a file written before it was retired still parses.
 */
export const ProjectFile = projectObject()
export type ProjectFile = z.output<typeof ProjectFile>

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value)

/** A lane stored while a lane reserved memory carries `memoryMib`: dropped, so the row still reads. */
const withoutLaneMemory = (lanes: Record<string, unknown>): Record<string, unknown> =>
  Object.fromEntries(
    Object.entries(lanes).map(([name, lane]) => {
      if (!isRecord(lane)) return [name, lane]
      const { memoryMib: _memoryMib, ...kept } = lane
      return [name, kept]
    }),
  )

/**
 * A stored project read back: the file's output. A row stored while `signals` was loose may still carry `kuma` or
 * `hyperdx`, and one stored while a lane reserved memory a lane's `memoryMib` (all read by nothing): they are dropped, so
 * the row still reads.
 */
const withoutRetiredStored = (row: Record<string, unknown>): Record<string, unknown> => {
  const next = isRecord(row.lanes) ? { ...row, lanes: withoutLaneMemory(row.lanes) } : row
  if (!isRecord(next.signals)) return next
  const { kuma: _kuma, hyperdx: _hyperdx, ...signals } = next.signals
  return { ...next, signals }
}

const storedObject = projectObject()

/**
 * A stored project read back: the file's output. A row stored while `signals` was loose may still carry `kuma` or
 * `hyperdx`, and one stored while a lane reserved memory a lane's `memoryMib` (all read by nothing): they are dropped, so
 * the row still reads. `stepDefaults` is read beside the steps, not through them: the stored steps are expanded already, and
 * the file's defaults applied to them again would give back a `network` or `git` that a step set to false.
 */
export const StoredProjectFile = z.unknown().transform((stored, ctx) => {
  if (!isRecord(stored)) {
    ctx.addIssue({ code: 'custom', message: 'a stored project is an object' })
    return z.NEVER
  }
  const { stepDefaults, ...row } = withoutRetiredStored(stored)
  const parsed = storedObject.safeParse(row)
  const defaults = StepDefaults.optional().safeParse(stepDefaults)
  if (!parsed.success || !defaults.success) {
    for (const issue of [
      ...(parsed.success ? [] : parsed.error.issues),
      ...(defaults.success ? [] : defaults.error.issues),
    ]) {
      ctx.addIssue({ code: 'custom', path: issue.path, message: issue.message })
    }
    return z.NEVER
  }
  return { ...parsed.data, stepDefaults: defaults.data }
})

/**
 * Who merges a change of a repo: the file's `merge`, else `person` for a host-local file (a shadow project: colleagues
 * review it, so a person's approval merges) and `factory` for a committed one or none. `source` is `ProjectView.source`.
 */
export function projectMerger(project: { merge?: Merger | undefined }, source: 'file' | 'local' | 'defaults'): Merger {
  return project.merge ?? (source === 'local' ? 'person' : 'factory')
}

/** What a repo without a `project.yaml` runs on: `DEFAULT_LEADS` leads, no deploy, ship by push. */
export const defaultProject = (name: string): ProjectFile =>
  ProjectFile.parse({ apiVersion: PROJECT_API_VERSION, name })

export type ProjectParse = { ok: true; project: ProjectFile; warnings: string[] } | { ok: false; message: string }

/**
 * A `leads` above `MAX_LEADS`, of the repo or of a lane, is clamped to it and named in a warning: a value over a bound
 * must not take the whole file out of force. Anything else that is not a whole number from 1 stays the schema's error.
 */
function clampLeads(raw: unknown): { raw: unknown; warnings: string[] } {
  if (!isRecord(raw)) return { raw, warnings: [] }
  const warnings: string[] = []
  const clamp = (value: unknown, where: string): unknown => {
    if (typeof value !== 'number' || !Number.isInteger(value) || value <= MAX_LEADS) return value
    warnings.push(`${where} is ${value}, above the most a repo or lane takes: clamped to ${MAX_LEADS}`)
    return MAX_LEADS
  }
  const next: Record<string, unknown> = { ...raw, ...('leads' in raw ? { leads: clamp(raw.leads, 'leads') } : {}) }
  if (isRecord(raw.lanes)) {
    next.lanes = Object.fromEntries(
      Object.entries(raw.lanes).map(([name, lane]) => [
        name,
        isRecord(lane) && 'leads' in lane
          ? { ...lane, leads: clamp(lane.leads, `lanes.${name}.leads`) }
          : clamp(lane, `lanes.${name}`),
      ]),
    )
  }
  return { raw: next, warnings }
}

/** The clamped document and the result of the schema, before the name is compared with the directory. */
export function readProject(raw: unknown): {
  clamped: unknown
  warnings: string[]
  parsed: ReturnType<typeof ProjectFile.safeParse>
} {
  const { raw: clamped, warnings } = clampLeads(raw)
  return { clamped, warnings, parsed: ProjectFile.safeParse(clamped) }
}

/** A parsed YAML document as a project whose name is the directory's, with the warnings of what was clamped. Never throws. */
export function parseProject(raw: unknown, directoryName: string): ProjectParse {
  const { parsed, warnings } = readProject(raw)
  if (!parsed.success) return { ok: false, message: issuesMessage(parsed.error) }
  if (parsed.data.name !== directoryName) {
    return { ok: false, message: `name is "${parsed.data.name}", the directory is "${directoryName}"` }
  }
  return { ok: true, project: parsed.data, warnings }
}

/**
 * The JSON Schema of the file as an author writes it (draft-07, the widest editor support): the descriptions are the
 * hover text, `consumer` names what reads a key, `deprecated` marks a retired one. Committed as
 * `schema/project.schema.json`.
 */
export function projectJsonSchema(): Record<string, unknown> {
  const schema = z.toJSONSchema(ProjectFile, {
    io: 'input',
    target: 'draft-7',
    unrepresentable: 'any',
    // zod drops the default of a key whose value is transformed (input mode); `shownDefault` puts the author's default back
    override: ({ zodSchema, jsonSchema }) => {
      const shown = z.globalRegistry.get(zodSchema)?.shownDefault
      if (shown === undefined) return
      delete (jsonSchema as Record<string, unknown>).shownDefault
      jsonSchema.default = shown
    },
  })
  const { $schema, ...rest } = schema as Record<string, unknown>
  return {
    $schema,
    $id: PROJECT_SCHEMA_URL,
    title: 'project.yaml',
    description:
      "A repo's declaration to the software factory: how it ships, deploys, checks and is watched. The author page is docs/project.md.",
    ...rest,
  }
}
