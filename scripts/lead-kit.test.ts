import { afterEach, beforeEach, describe, expect, test } from 'bun:test'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const SCRIPT = join(import.meta.dir, 'lead-kit.ts')

// ssh runs the command here, with the fake host's folder as its home
const SSH = `#!/usr/bin/env bash
for last; do :; done
echo "ssh" >>"$FAKE/calls"
HOME="$FAKE/host" exec sh -c "$last"
`

const RSYNC = `#!/usr/bin/env bash
args=("$@"); n=\${#args[@]}
from="\${args[n-2]}"; to="\${args[n-1]#*:}"
echo "rsync $to" >>"$FAKE/calls"
mkdir -p "$FAKE/host/$to" && cp -R "$from." "$FAKE/host/$to"
`

// images: \`id|tag|label\`, newest first; containers: \`image-id mount-source\`
const DOCKER = `#!/usr/bin/env bash
touch "$FAKE/images" "$FAKE/containers"
case "$1" in
  images)
    if [ "$2" = -q ]; then awk -F'|' -v t="$3" '$2 == t { print $1 }' "$FAKE/images"
    else awk -F'|' '$3 == "lead" { print $1 "|" $2 }' "$FAKE/images"; fi ;;
  build)
    cat >/dev/null
    while [ $# -gt 0 ]; do
      case "$1" in -t) tag=$2 ;; factory.image=*) label=\${1#*=} ;; esac
      shift
    done
    echo "build $label $tag" >>"$FAKE/calls"
    [ ! -f "$FAKE/fail-build" ] || { echo "no space left" >&2; exit 1; }
    { echo "id-$tag|$tag|$label"; cat "$FAKE/images"; } >"$FAKE/images.new" && mv "$FAKE/images.new" "$FAKE/images" ;;
  ps) awk '{ print NR }' "$FAKE/containers" ;;
  inspect) cat "$FAKE/containers" ;;
  rmi) echo "rmi $2" >>"$FAKE/calls"; grep -v "|$2|" "$FAKE/images" >"$FAKE/images.new"; mv "$FAKE/images.new" "$FAKE/images" ;;
  *) exit 64 ;;
esac
`

// stands in for the cross-compile: writes the file \`--outfile\` names and says for which target
const BUN = `#!/usr/bin/env bash
while [ $# -gt 0 ]; do
  case "$1" in --target=*) target=\${1#*=} ;; --outfile) out=$2 ;; esac
  shift
done
echo "compile $target" >>"$FAKE/calls"
echo "$target" >"$out"
`

const BUNDLE = `#!/usr/bin/env bash
mkdir -p "$1/claude" && echo "$3" >"$1/claude/from"
`

let fake: string
let host: string

const executable = (path: string, text: string) => {
  writeFileSync(path, text)
  chmodSync(path, 0o755)
}

beforeEach(() => {
  fake = mkdtempSync(join(tmpdir(), 'lead-kit-test-'))
  host = join(fake, 'host')
  for (const dir of ['bin', 'host', 'home/SourceRoot/dotfiles/scripts', 'release/config'])
    mkdirSync(join(fake, dir), { recursive: true })
  executable(join(fake, 'bin', 'ssh'), SSH)
  executable(join(fake, 'bin', 'rsync'), RSYNC)
  executable(join(fake, 'bin', 'docker'), DOCKER)
  executable(join(fake, 'bin', 'bun'), BUN)
  executable(
    join(fake, 'bin', 'check'),
    '#!/bin/sh\necho "check $*" >>"$FAKE/calls"\n[ ! -f "$FAKE/red" ] || { echo "RED  tool git"; exit 1; }\n',
  )
  executable(join(fake, 'bin', 'claude'), '#!/bin/sh\necho "2.1.0 (Claude Code)"\n')
  writeFileSync(join(fake, 'home/SourceRoot/dotfiles/scripts/lead-bundle.sh'), BUNDLE)
  writeFileSync(
    join(fake, 'release/package.json'),
    '{"packageManager":"bun@1.5.0","devDependencies":{"@playwright/test":"1.0.0"}}',
  )
  writeFileSync(join(fake, 'release/config/roles.json'), '{}')
})

afterEach(() => rmSync(fake, { recursive: true, force: true }))

const LEADS = { atMost: 0, projects: ['*'], accounts: ['one'] }
const entry = (extra: object) => ({ name: 'box', target: 'box', projects: ['*'], ...extra })

async function leadKit(sha: string, options: { hosts?: object[]; args?: string[] } = {}) {
  const proc = Bun.spawn(
    [process.execPath, SCRIPT, '--release', join(fake, 'release'), '--sha', sha, ...(options.args ?? [])],
    {
      env: {
        HOME: join(fake, 'home'),
        PATH: `${join(fake, 'bin')}:/usr/bin:/bin`,
        FAKE: fake,
        FACTORY_LEAD_CHECK_BIN: join(fake, 'bin', 'check'),
        FACTORY_STEP_HOSTS: JSON.stringify(options.hosts ?? [entry({ leads: LEADS })]),
      },
      stdout: 'pipe',
      stderr: 'pipe',
    },
  )
  const [out, err, code] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ])
  return { code, out: `${out}${err}` }
}

const calls = () =>
  existsSync(join(fake, 'calls')) ? readFileSync(join(fake, 'calls'), 'utf8').trim().split('\n') : []
const kits = () => readdirSync(join(host, 'factory-leads', 'kit')).sort()
const [A, B, C, D] = ['a', 'b', 'c', 'd'].map((c) => c.repeat(40)) as [string, string, string, string]

describe('lead-kit', () => {
  test('a host without leads gets no call', async () => {
    const run = await leadKit(A, { hosts: [entry({})] })
    expect(run).toEqual({ code: 0, out: '' })
    expect(calls()).toEqual([])
  })

  test('a first run builds the step image, then the lead image, and copies one kit', async () => {
    const run = await leadKit(A)
    expect(run.code).toBe(0)
    const builds = calls().filter((c) => c.startsWith('build '))
    expect(builds[0]).toMatch(/^build step factory-step:bun-1\.5\.0-r\d+$/)
    expect(builds[1]).toMatch(/^build lead factory-lead:[0-9a-f]{16}$/)
    expect(builds).toHaveLength(2)
    expect(calls().filter((c) => c.startsWith('rsync '))).toHaveLength(1)
    expect(kits()).toEqual([A])
    const kit = join(host, 'factory-leads', 'kit', A)
    expect(readFileSync(join(kit, 'bin', 'factory'), 'utf8')).toBe('bun-linux-x64\n')
    const files = ['config/roles.json', 'claude/from', 'login.sh', 'bin/agw', 'bin/claude-account']
    for (const file of files) expect(existsSync(join(kit, file))).toBe(true)

    // the same release again builds and copies nothing
    const made = () =>
      calls().filter((c) => c.startsWith('build ') || c.startsWith('rsync ') || c.startsWith('compile '))
    const before = made().length
    expect((await leadKit(A)).code).toBe(0)
    expect(made()).toHaveLength(before)
  })

  test('a kit a container mounts stays, and goes once the container is gone', async () => {
    expect((await leadKit(A)).code).toBe(0)
    writeFileSync(join(fake, 'containers'), `id-x ${join(host, 'factory-leads', 'kit', A)}\n`)
    for (const sha of [B, C]) expect((await leadKit(sha)).code).toBe(0)
    expect(kits()).toEqual([A, B, C])
    writeFileSync(join(fake, 'containers'), '')
    expect((await leadKit(C)).code).toBe(0)
    expect(kits()).toEqual([B, C])
  })

  test('a failed build exits non-zero and leaves the older kits', async () => {
    for (const sha of [A, B, C]) expect((await leadKit(sha)).code).toBe(0)
    writeFileSync(join(fake, 'images'), '')
    writeFileSync(join(fake, 'fail-build'), '')
    const run = await leadKit(D)
    expect(run.code).toBe(1)
    expect(run.out).toContain('WARNING: box did not get the lead kit')
    expect(run.out).toContain('no space left')
    expect(kits()).toEqual([B, C])
  })

  test('two lead images stay, and one a container runs', async () => {
    writeFileSync(join(fake, 'images'), ['new', 'older', 'run'].map((n) => `id-${n}|factory-lead:${n}|lead\n`).join(''))
    writeFileSync(join(fake, 'containers'), 'id-run /elsewhere\n')
    expect((await leadKit(A)).code).toBe(0)
    expect(calls().filter((c) => c.startsWith('rmi '))).toEqual(['rmi factory-lead:older'])
  })

  test('a lead host is checked once it has the kit, and a red check is not the kit’s failure', async () => {
    expect((await leadKit(A)).code).toBe(0)
    expect(calls().at(-1)).toBe('check lead check-room --host box')
    writeFileSync(join(fake, 'red'), '')
    const run = await leadKit(B)
    expect(run.code).toBe(0)
    expect(run.out).toContain('it takes no new lead')
    expect(run.out).toContain('RED  tool git')
  })

  test('--host gives a step host without leads the image and the kit, and refuses an unknown name', async () => {
    const hosts = [entry({ platform: 'linux/arm64' })]
    expect((await leadKit(A, { hosts, args: ['--host', 'box'] })).code).toBe(0)
    expect(calls().some((c) => /^build step factory-step:bun-1\.5\.0-r\d+-linux-arm64$/.test(c))).toBe(true)
    expect(calls()).toContain('compile bun-linux-arm64')
    expect(calls().some((c) => c.startsWith('check '))).toBe(false)
    expect((await leadKit(A, { hosts, args: ['--host', 'nobox'] })).code).toBe(2)
  })
})
