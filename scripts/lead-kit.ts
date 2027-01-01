#!/usr/bin/env bun
/**
 * Puts what a lead needs on every lead host (docs/operations.md "Lead hosts"): the lead image and the running release's
 * kit (`~/factory-leads/kit/<sha>/`: the CLI compiled for the host's platform, the shims beside it, the role table, the agent bundle of the
 * dotfiles checkout, login.sh). `make deploy` starts it after a healthy switch; its failure never fails a deploy.
 *
 *   bun scripts/lead-kit.ts                    every step host whose entry has `leads`
 *   bun scripts/lead-kit.ts --host <name>      one step host, with or without `leads`
 *   [--release <dir>] [--sha <sha>]            the release to take (default: the live one, else this tree)
 *
 * The image is built on the host, on the step image (built first where the host has none), and only when its tag, a hash
 * of its Dockerfile and versions, is not there. After a host has both, what is old goes: kits and images beyond the two
 * newest, never one a container still mounts or runs, since several deploys pass in one lead's life.
 */
import { createHash } from 'node:crypto'
import { existsSync, readFileSync, realpathSync } from 'node:fs'
import { chmod, copyFile, mkdir, mkdtemp, rm } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { dockerHost, imageOf, NODE, repoBunOf, shq, sshOptions, viaSh } from '../apps/cli/src/remote-step.ts'
import { planningSettings } from '../apps/server/src/app/planning-settings.ts'
import { LEAD_HOST_PATHS, LEAD_HOST_ROOT } from '../apps/server/src/kernel/lead-layout.ts'
import type { StepHostConfig } from '../apps/server/src/kernel/step-hosts.ts'

const HERE = join(import.meta.dir, '..')
const KEEP = 2
const BUILD_MS = 30 * 60_000
const COPY_MS = 15 * 60_000
const CALL_MS = 120_000
/** Past the server's own limit on the container's run. */
const CHECK_MS = 65 * 60_000

const log = (line: string): void => console.log(`${new Date().toISOString()} [lead-kit] ${line}`)

async function run(argv: string[], input: { stdin?: string; cwd?: string; timeoutMs: number }): Promise<string> {
  const proc = Bun.spawn(argv, {
    ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
    stdin: input.stdin === undefined ? 'ignore' : new TextEncoder().encode(input.stdin),
    stdout: 'pipe',
    stderr: 'pipe',
    timeout: input.timeoutMs,
  })
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  if (code !== 0) {
    const said = `${err}\n${out}`.trim().split('\n').slice(-20).join('\n')
    throw new Error(`${argv[0]} exited ${code}: ${said}`)
  }
  return out
}

/** A script on the host, from its home, with docker pointed at the entry's endpoint. */
function onHost(host: StepHostConfig, lines: readonly string[], input: { stdin?: string; timeoutMs?: number } = {}) {
  const script = ['cd "$HOME" || exit 125', ...dockerHost({ docker: host.docker ?? undefined }), ...lines].join('\n')
  return run(['ssh', ...sshOptions(), host.target, viaSh(script)], {
    ...(input.stdin === undefined ? {} : { stdin: input.stdin }),
    timeoutMs: input.timeoutMs ?? CALL_MS,
  })
}

interface Image {
  tag: string
  dockerfile: string
  label: 'step' | 'lead'
  args: Record<string, string>
}

/** The step image the host runs steps of this bun in, and the lead image on it. */
export function imagesOf(input: {
  platform: StepHostConfig['platforms'][number] | undefined
  bun: string
  claude: string
  /** the release's `@playwright/test`: whose list of Chromium's libraries the lead image installs */
  playwright: string
  /** the mini's home: the lead image links it to the lead's */
  home: string
  dockerfile: string
}): [Image, Image] {
  const step = imageOf({ bun: input.bun, dockerfile: null })
  // the tag a step's grant for this platform names (`stepSpecOf`)
  const base = input.platform ? `${step.tag}-${input.platform.replace('/', '-')}` : step.tag
  const args = {
    BASE: base,
    CLAUDE_VERSION: input.claude,
    MINI_HOME: input.home,
    NODE_VERSION: NODE.version,
    NODE_SHA256_AMD64: NODE.sha256.amd64,
    NODE_SHA256_ARM64: NODE.sha256.arm64,
    PLAYWRIGHT_VERSION: input.playwright,
  }
  const hash = createHash('sha256').update(input.dockerfile).update(JSON.stringify(args)).digest('hex').slice(0, 16)
  return [
    { tag: base, dockerfile: step.dockerfile, label: 'step', args: { BUN: input.bun } },
    { tag: `factory-lead:${hash}`, dockerfile: input.dockerfile, label: 'lead', args },
  ]
}

async function buildImage(host: StepHostConfig, image: Image): Promise<void> {
  const platform = host.platforms[0]
  const build = [
    'docker build -q',
    ...(platform === undefined ? [] : [`--platform ${platform}`]),
    `-t ${image.tag} --label factory.image=${image.label}`,
    ...Object.entries(image.args).map(([key, value]) => `--build-arg ${key}=${shq(value)}`),
    '- >/dev/null',
  ].join(' ')
  // `images -q` fails where docker does not answer, and is empty only where the image is not there
  await onHost(host, [`id=$(docker images -q ${image.tag}) || exit 125`, `[ -n "$id" ] || ${build}`], {
    stdin: image.dockerfile,
    timeoutMs: BUILD_MS,
  })
}

/** The kit as a directory on this machine, for one CPU: what every host of it gets. */
async function buildKit(input: { dir: string; release: string; arm: boolean; dotfiles: string }): Promise<void> {
  await mkdir(join(input.dir, 'bin'), { recursive: true })
  const target = input.arm ? 'bun-linux-arm64' : 'bun-linux-x64'
  await run(
    [
      'bun',
      'build',
      '--compile',
      `--target=${target}`,
      '--bytecode',
      '--format=esm',
      '--minify',
      'apps/cli/bin/factory.ts',
      '--outfile',
      join(input.dir, 'bin', 'factory'),
    ],
    { cwd: input.release, timeoutMs: COPY_MS },
  )
  // the compiled CLI reads its role table two levels above itself
  await mkdir(join(input.dir, 'config'), { recursive: true })
  await copyFile(join(input.release, 'config', 'roles.json'), join(input.dir, 'config', 'roles.json'))
  await copyFile(join(HERE, 'deploy', 'leads', 'login.sh'), join(input.dir, 'login.sh'))
  // the programs a lead host answers through the mini, before anything of the image on its PATH
  for (const shim of [
    'agw',
    'claude-account',
    'gh',
    'rollhook',
    'console-shot',
    'make',
    'docker',
    'ssh',
    'secrets-run',
    'playwright-cli',
    'shared-chrome',
    'launchctl',
  ]) {
    await copyFile(join(HERE, 'deploy', 'leads', 'shims', shim), join(input.dir, 'bin', shim))
    await chmod(join(input.dir, 'bin', shim), 0o755)
  }
  await run(['bash', join(input.dotfiles, 'scripts', 'lead-bundle.sh'), input.dir, '--factory', input.release], {
    timeoutMs: CALL_MS,
  })
}

/** A kit arrives beside its name and takes it in one move, so a kit that has its name is whole. */
async function copyKit(host: StepHostConfig, sha: string, kit: () => Promise<string>): Promise<void> {
  const to = `${LEAD_HOST_ROOT}/${LEAD_HOST_PATHS.kit(sha)}`
  const parent = to.slice(0, to.lastIndexOf('/'))
  const there = await onHost(host, [`mkdir -p ${parent} || exit 125`, `[ -d ${to} ] && touch ${to} && echo there; :`])
  if (there.trim() === 'there') return
  const partial = `${parent}/.partial-${sha}-${process.pid}`
  const from = await kit()
  await run(['rsync', '-a', '-e', ['ssh', ...sshOptions()].join(' '), `${from}/`, `${host.target}:${partial}/`], {
    timeoutMs: COPY_MS,
  })
  // rsync gives the folder the source's time: the newest kit is the one put there last
  await onHost(host, [`if [ -d ${to} ]; then rm -rf ${partial}; else mv ${partial} ${to}; fi && touch ${to}`])
}

/** Kits and lead images beyond the newest `KEEP`, never one a container still mounts or runs. */
export function pruneLines(currentTag: string): string[] {
  const root = `${LEAD_HOST_ROOT}/kit`
  return [
    'ids=$(docker ps -aq) || exit 125',
    'used=""',
    `[ -z "$ids" ] || used=$(docker inspect -f '{{.Image}}{{range .Mounts}} {{.Source}}{{end}}' $ids) || exit 125`,
    'n=0',
    `for kit in $(ls -1t ${root}); do`,
    '  n=$((n + 1))',
    `  [ "$n" -gt ${KEEP} ] || continue`,
    `  case "$used" in *"/${root}/$kit"*) continue ;; esac`,
    `  rm -rf "${root}/$kit"`,
    'done',
    // a copy that never finished
    `find ${root} -maxdepth 1 -name '.partial-*' -mmin +1440 -exec rm -rf {} +`,
    "images=$(docker images --no-trunc --filter label=factory.image=lead --format '{{.ID}}|{{.Repository}}:{{.Tag}}') || exit 125",
    // the current tag counts first, whenever it was built
    'n=1',
    'for line in $images; do',
    `  id=\${line%%|*}; tag=\${line#*|}`,
    `  [ "$tag" != ${currentTag} ] || continue`,
    '  n=$((n + 1))',
    `  [ "$n" -gt ${KEEP} ] || continue`,
    '  case "$used" in *"$id"*) continue ;; esac',
    '  docker rmi "$tag" >/dev/null || echo "image $tag was not removed"',
    'done',
  ]
}

/** `factory lead check-room` with the release's CLI; a red probe is logged, never this script's failure. */
async function checkRoom(env: Record<string, string | undefined>, release: string, host: string): Promise<void> {
  const cli = env.FACTORY_LEAD_CHECK_BIN
    ? [env.FACTORY_LEAD_CHECK_BIN]
    : [process.execPath, join(release, 'apps', 'cli', 'bin', 'factory.ts')]
  try {
    const said = await run([...cli, 'lead', 'check-room', '--host', host], { timeoutMs: CHECK_MS })
    log(`${host}: check-room is green\n${said.trim()}`)
  } catch (error) {
    log(
      `WARNING: ${host}: check-room is not green, it takes no new lead: ${error instanceof Error ? error.message : String(error)}`,
    )
  }
}

/** `FACTORY_STEP_HOSTS`, from the environment or the server's settings file; no file and no variable: no host. */
function stepHosts(env: Record<string, string | undefined>): readonly StepHostConfig[] {
  const home = env.HOME || homedir()
  const file = env.FACTORY_ENV_FILE || join(home, '.config', 'factory', 'env')
  let setting = env.FACTORY_STEP_HOSTS
  if (setting === undefined && existsSync(file)) {
    const line = readFileSync(file, 'utf8')
      .split('\n')
      .findLast((l) => l.startsWith('FACTORY_STEP_HOSTS='))
    setting = line?.slice('FACTORY_STEP_HOSTS='.length)
  }
  return planningSettings({ HOME: home, FACTORY_STEP_HOSTS: setting }).stepHosts
}

async function main(argv: string[]): Promise<number> {
  const { values } = parseArgs({
    args: argv,
    options: { host: { type: 'string' }, release: { type: 'string' }, sha: { type: 'string' } },
  })
  const env = process.env
  const home = env.HOME || homedir()
  const all = stepHosts(env)
  const hosts =
    values.host === undefined ? all.filter((h) => h.leads !== null) : all.filter((h) => h.name === values.host)
  if (values.host !== undefined && hosts.length === 0) {
    console.error(`lead-kit: no step host named ${values.host}`)
    return 2
  }
  if (hosts.length === 0) return 0

  const live = join(env.FACTORY_ROOT || join(home, '.software-factory'), 'current')
  const release = realpathSync(values.release ?? (existsSync(live) ? live : HERE))
  const folder = release.slice(release.lastIndexOf('/') + 1)
  const sha =
    values.sha ??
    (/^[0-9a-f]{40}$/.test(folder)
      ? folder
      : (await run(['git', '-C', release, 'rev-parse', 'HEAD'], { timeoutMs: CALL_MS })).trim())
  if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`not a commit: ${sha}`)
  const bun = repoBunOf(release)
  if (bun === null) throw new Error(`${release}/package.json names no bun`)
  const { devDependencies } = JSON.parse(readFileSync(join(release, 'package.json'), 'utf8')) as {
    devDependencies?: Record<string, string>
  }
  const playwright = devDependencies?.['@playwright/test']
  if (playwright === undefined) throw new Error(`${release}/package.json names no @playwright/test`)
  const said = await run([env.FACTORY_CLAUDE_BIN || 'claude', '--version'], { timeoutMs: CALL_MS })
  const claude = /^\d+\.\d+\.\d+/.exec(said.trim())?.[0]
  if (claude === undefined) throw new Error(`no version in what claude --version said: ${said.trim()}`)
  const dockerfile = readFileSync(join(HERE, 'deploy', 'leads', 'Dockerfile'), 'utf8')

  const staging = await mkdtemp(join(tmpdir(), 'factory-lead-kit-'))
  const kits = new Map<boolean, Promise<string>>()
  const kitFor = (arm: boolean) => {
    const dir = join(staging, arm ? 'arm64' : 'x64')
    const built =
      kits.get(arm) ?? buildKit({ dir, release, arm, dotfiles: join(home, 'SourceRoot', 'dotfiles') }).then(() => dir)
    kits.set(arm, built)
    return built
  }
  let failed = 0
  try {
    for (const host of hosts) {
      try {
        const images = imagesOf({ platform: host.platforms[0], bun, claude, playwright, home, dockerfile })
        for (const image of images) await buildImage(host, image)
        await copyKit(host, sha, () => kitFor(host.platforms[0] === 'linux/arm64'))
        const pruned = await onHost(host, pruneLines(images[1].tag))
        if (pruned.trim() !== '') log(`${host.name}: ${pruned.trim()}`)
        log(`${host.name}: ${images[1].tag} and kit ${sha.slice(0, 12)} are there`)
        // no lead starts on this kit until every probe is ok; a host without leads is never checked
        if (host.leads !== null) await checkRoom(env, release, host.name)
      } catch (error) {
        failed++
        log(`WARNING: ${host.name} did not get the lead kit: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  } finally {
    await rm(staging, { recursive: true, force: true })
  }
  return failed === 0 ? 0 : 1
}

if (import.meta.main) process.exit(await main(process.argv.slice(2)))
