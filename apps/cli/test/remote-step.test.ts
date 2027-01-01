import { describe, expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RemoteGrant } from '@software-factory/contract'
import {
  portableCommand,
  portableShell,
  bunOfPackage,
  disagreementOf,
  hostGone,
  imageOf,
  looksLikeHostsRed,
  isHostFailure,
  couldNotStart,
  offlineLine,
  redOf,
  pathOutside,
  remoteUrl,
  namesSecret,
  isHostPath,
  isStepId,
  parsePhases,
  parseStats,
  parseWrote,
  prepareScript,
  remoteScript,
  shq,
  snapshot,
  stampLine,
  wroteFind,
  cutStartMark,
  STEP_STARTED_MARK,
  tee,
  viaSh,
} from '../src/remote-step.ts'
import { splitRedirect } from '../src/redirect.ts'

// the plan row asks every case for a grant of a warm box too. These builders and readers do not look at `box`: the box
// path is proven by box/step.test.ts
describe.each([false, true])('box: %p', (box) => {
  const grant = (over: Partial<RemoteGrant> = {}): RemoteGrant => ({
    target: 'step-host',
    repo: 'factory-steps/p.git',
    dir: 'factory-steps/p/1',
    bun: '1.4.3',
    dockerfile: null,
    carry: [],
    memoryMib: 3072,
    cores: 10,
    network: false,
    ...(box ? { box } : {}),
    ...over,
  })

  const script = (over: Partial<RemoteGrant> = {}) =>
    remoteScript({
      id: '123-abc',
      grant: grant(over),
      sha: 'a'.repeat(40),
      image: 'factory-step:bun-1.4.3',
      root: '/src/p/.claude/worktrees/factory-1-1',
      cwd: '/src/p/.claude/worktrees/factory-1-1/apps/x',
      command: ['bun', 'test', "it's"],
      env: { TERM: 'xterm-256color', FACTORY_TOKEN: 'secret' },
    })

  describe('the step on the step host', () => {
    // issue 6921: a container that ends with unwritten inodes makes every healthcheck exec on the host wait
    test('both containers flush before they end, whatever their exit', () => {
      expect(script().split("sh -c 'trap sync EXIT")).toHaveLength(3)
      // and the run's own ssh session, which wrote the checkout
      expect(script().split('\n')[0]).toContain("2>/dev/null; sync' EXIT HUP INT TERM")
      // an aborted run's containers are force-removed: flushed first
      expect(script().split('\n')[0]).toContain("trap 'sync; docker rm -f ")
    })

    test('the step runs unable to dump core: a dump would land in the worktree it runs in', () => {
      expect(script()).toContain('\nulimit -c 0\n')
    })

    test('a variable the make command assigns itself keeps its own value, not the exported one', () => {
      const make = (command: string[]) =>
        remoteScript({
          id: '123-abc',
          grant: grant({ vars: ['UI_SWEEP'] }),
          sha: 'a'.repeat(40),
          image: 'factory-step:bun-1.4.3',
          root: '/src/p/.claude/worktrees/factory-1-1',
          cwd: '/src/p/.claude/worktrees/factory-1-1/apps/x',
          command,
          env: { TERM: 'xterm-256color', UI_SWEEP: '0' },
        })
      // the caller exports UI_SWEEP=0 and types UI_SWEEP=1: the step runs with 1, so the appended 0 must not follow it
      const typed = make(['make', 'test', 'UI_SWEEP=1'])
      expect(typed).toContain("'make' 'test' 'UI_SWEEP=1'")
      expect(typed).not.toContain("'UI_SWEEP=0'")
      // a variable the command does not type still reaches make as an assignment of the caller's value
      expect(make(['make', 'test'])).toContain("'make' 'test' 'UI_SWEEP=0'")
    })

    test("the step host's bare repository never packs itself: a pack removed under a running step reads as an error", () => {
      const home = mkdtempSync(join(tmpdir(), 'factory-prepare-'))
      try {
        mkdirSync(join(home, 'bin'))
        writeFileSync(join(home, 'bin/docker'), '#!/bin/sh\nexit 0\n', { mode: 0o755 })
        const line = prepareScript({ grant: grant(), tag: 'factory-step:bun-1.4.3', bun: '1.4.3' })
        const env = { ...process.env, HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}` }
        // twice: an existing repository is left as it is
        for (let n = 0; n < 2; n += 1) expect(Bun.spawnSync(['sh', '-c', line], { env }).exitCode).toBe(0)
        const set = (key: string) =>
          Bun.spawnSync(['git', '-C', join(home, 'factory-steps/p.git'), 'config', '--local', key])
            .stdout.toString()
            .trim()
        expect(['receive.autogc', 'gc.auto', 'maintenance.auto'].map(set)).toEqual(['false', '0', 'false'])
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    })

    test('a reused worktree drops its ignored files except node_modules', () => {
      expect(script()).toContain("git -C 'factory-steps/p/1' clean -q -fdx -e node_modules")
    })

    test("another platform's install is not kept: the copy loses its node_modules, and the platform is recorded", () => {
      const marker = "'factory-steps/p.git/factory-platform-1'"
      const line = script({ platform: 'linux/arm64' })
      expect(line).toContain(`if [ "$(cat ${marker} 2>/dev/null)" = 'linux/arm64' ]`)
      expect(line).toMatch(
        /else copy=platform; GIT_COMMON_DIR=\S+ GIT_DIR=\S+ GIT_WORK_TREE=\S+ git -C 'factory-steps\/p\/1' clean -q -fdx; fi/,
      )
      expect(line).toContain(`printf %s 'linux/arm64' > ${marker}`)
      expect(script()).toContain(`printf %s '' > ${marker}`)
    })

    test('runs capped, at the lowest priority, in the steps slice, with no network and no capabilities', () => {
      const line = script()
      for (const flag of [
        '--cgroup-parent factory-steps.slice',
        '--cpu-shares 2 --oom-score-adj 1000',
        '--memory 3072m --memory-swap 3072m',
        '--cap-drop ALL --security-opt no-new-privileges',
        // docs/project.md `steps` promises it
        '-e CI=true',
        '--network none',
        '-e FACTORY_STEP_CORES=10 -e FACTORY_STEP_MEM_MIB=3072',
      ])
        expect(line).toContain(flag)
      // the install has the network, the step does not
      const [install = '', step = ''] = line.split('\n').filter((l) => l.startsWith('docker run --name '))
      expect(install).not.toContain('--network none')
      expect(step).toContain('--network none')
    })

    test('the install and the step see a passwd with their user, and the image of the step is the one read', () => {
      const line = script({ platform: 'linux/amd64' })
      expect(line).toContain(
        "docker run --rm --platform linux/amd64 --network none --entrypoint cat factory-step:bun-1.4.3 /etc/passwd > 'factory-steps/p/1'.run/passwd",
      )
      const runs = line.split('\n').filter((l) => l.startsWith('docker run --name '))
      for (const run of runs) expect(run).toContain(`-v "$HOME"/'factory-steps/p/1'.run/passwd:/etc/passwd:ro`)
    })

    test('a step that needs the network keeps it', () => {
      const runs = script({ network: true })
        .split('\n')
        .filter((l) => l.startsWith('docker run --name '))
      expect(runs).toHaveLength(2)
      for (const run of runs) expect(run).not.toContain('--network none')
    })

    test('the install links from the cache: the step directory is mounted once for it, and for it alone', () => {
      const [install = '', step = ''] = script()
        .split('\n')
        .filter((l) => l.startsWith('docker run --name '))
      expect(install).toContain(
        `-v "$HOME"/'factory-steps':/steps -e BUN_INSTALL_CACHE_DIR=/steps/.cache/bun -w '/steps/p/1'`,
      )
      // the later words win over the shared ones before them
      expect(install.indexOf('BUN_INSTALL_CACHE_DIR=/steps')).toBeGreaterThan(
        install.indexOf('BUN_INSTALL_CACHE_DIR=/cache'),
      )
      expect(install.lastIndexOf(' -w ')).toBe(install.indexOf(" -w '/steps/p/1'"))
      expect(step).not.toContain('/steps')
      // volumes are mounts of their own: nothing to join
      expect(script({ volumes: true })).not.toContain(':/steps')
    })

    test('git in the install and the step trusts the worktree and its bare repository, the host owns both', () => {
      const line = script()
      const runs = line.split('\n').filter((l) => l.startsWith('docker run --name '))
      expect(runs).toHaveLength(2)
      for (const run of runs) {
        expect(run).toContain("-e 'GIT_CONFIG_VALUE_0=/src/p/.claude/worktrees/factory-1-1'")
        expect(run).toContain('GIT_CONFIG_KEY_1=safe.directory -e "GIT_CONFIG_VALUE_1=$HOME"/')
        expect(run).toContain(`-e "GIT_CONFIG_VALUE_2=$HOME"/'factory-steps/p.git/worktrees/1'`)
      }
    })

    test('is mounted at the caller own path and passes printing settings, never a token', () => {
      const line = script()
      expect(line).toContain(`:'/src/p/.claude/worktrees/factory-1-1'`)
      expect(line).toContain(`-e 'TERM=xterm-256color'`)
      expect(line).not.toContain('secret')
      expect(line).toContain(`'it'\\''s'`)
    })

    test('the host failures are ssh, docker and the setup, never a test exit', () => {
      expect([255, 125, 126, 127].every(isHostFailure)).toBe(true)
      expect([0, 1, 2, 124, 137].some(isHostFailure)).toBe(false)
    })

    test('only the CLI own ids and the server own paths reach a shell line', () => {
      expect(isStepId(`${process.pid}-${crypto.randomUUID()}`)).toBe(true)
      expect(isStepId('a;rm -rf ~')).toBe(false)
      expect(isHostPath('factory-steps/basalt-ui~1a2b/2')).toBe(true)
      expect(isHostPath('factory-steps/../.ssh')).toBe(false)
      expect(isHostPath("factory-steps/p'x")).toBe(false)
    })
  })

  describe('the MacBook as the step host', () => {
    const mac = { root: '.factory-steps', repo: '.factory-steps/p.git', dir: '.factory-steps/p/1' }

    test('the cache and the worktrees live in the one folder its VM mounts', () => {
      const line = script(mac)
      expect(line).toContain(`-v "$HOME"/'.factory-steps/.cache':/cache`)
      expect(line).not.toContain('factory-steps/.cache:/cache')
      expect(script()).toContain(`-v "$HOME"/'factory-steps/.cache':/cache`)
    })

    test('with volumes node_modules and the cache are docker volumes, owned by the user before the install', () => {
      const line = script({ ...mac, volumes: true, platform: 'linux/arm64' })
      const modules = 'factory-modules.p.1.linux-arm64'
      expect(line).toContain('-v factory-steps-bun:/cache')
      expect(line).not.toContain('.factory-steps/.cache')
      expect(line).toMatch(new RegExp(`-v ${modules}:'[^']+/node_modules'`))
      expect(line).toContain(`docker volume create --label 'factory.copy=p/1' ${modules}`)
      expect(line.indexOf('--entrypoint chown')).toBeGreaterThan(-1)
      expect(line.indexOf('--entrypoint chown')).toBeLessThan(line.indexOf('--name factory-step-'))
      expect(script(mac)).not.toContain('docker volume')
    })

    test("a script goes to ssh as one sh -c word, so the login shell is never the script's", () => {
      expect(viaSh("echo 'a b'")).toBe(`sh -c 'echo '\\''a b'\\'''`)
      expect(viaSh('cd "$HOME"')).toBe(`sh -c 'cd "$HOME"'`)
    })

    test('a command never ends just under a multiple of 8 KiB, where a shared ssh connection cannot take it', () => {
      for (let length = 7000; length < 25_000; length += 7) {
        const sent = viaSh('x'.repeat(length)).length
        // the room ssh's own request and the descriptors need after the command
        expect(8192 - (sent % 8192)).toBeGreaterThan(1024)
      }
    })

    test('a host that went away during a red step is a host failure, not a result', () => {
      expect(hostGone({ code: 255, up: '' })).toBe(true)
      expect(hostGone({ code: 0, up: '0' })).toBe(true)
      expect(hostGone({ code: 0, up: '1' })).toBe(false)
      expect(hostGone({ code: 0, up: '' })).toBe(false)
    })
  })

  describe('a command and the step host', () => {
    test('a path outside the worktree is found in an argument, a shell line and an option', () => {
      const outside = (...command: string[]) => pathOutside(command, '/opt/p')
      expect(outside('sh', '/tmp/x.sh')).toBe('/tmp/x.sh')
      expect(outside('sh', '-c', "cd apps && sh '/tmp/x.sh'")).toBe('/tmp/x.sh')
      expect(outside('make', 'OUT=/tmp/out')).toBe('/tmp/out')
      expect(outside('sh', '-c', 'V=$(/usr/bin/git rev-parse HEAD) && bun test')).toBe('/usr/bin/git')
      expect(outside('cc', '-I/opt/include')).toBe('/opt/include')
      expect(outside('cc', '-I"/opt/include"')).toBe('/opt/include')
      expect(outside('sh', '-c', `bun test --preload \${PRELOAD:-/tmp/p}`)).toBe('/tmp/p}')
      expect(outside('sh', '/opt/p-other/x.sh')).toBe('/opt/p-other/x.sh')
      expect(outside('sh', '/opt/p/../x.sh')).toBe('/opt/p/../x.sh')
      expect(outside('sh', '/opt/p/x.sh', 'https://example.com/a', 'a/b', '$HOME/x')).toBeNull()
      expect(outside('sh', '-c', 'cd "$(git rev-parse --show-toplevel)"/apps && $(pwd)/x.sh > /dev/null')).toBeNull()
    })

    test('a URL of another host is found in an argument and a shell line; loopback and variables are none', () => {
      const next = 'https://next.example.com'
      expect(remoteUrl(['make', 'e2e-beta', `E2E_BASE_URL=${next}`])).toBe(next)
      expect(remoteUrl(['bash', '-c', `curl -s "${next}/health" | head`])).toBe(next)
      expect(remoteUrl(['x', 'http://u:pw@localhost.example.com:80'])).toBe('http://localhost.example.com:80')
      for (const local of ['http://localhost:3000', 'http://127.0.0.1', 'ws://[::1]:8/x', 'http://0.0.0.0:1'])
        expect(remoteUrl(['make', `URL=${local}`])).toBeNull()
      // the end of a command substitution is no part of the host
      expect(remoteUrl([`echo $(curl ${next})`])).toBe(next)
      expect(remoteUrl(['echo `curl http://localhost`; true $(curl http://127.0.0.1)'])).toBeNull()
      expect(remoteUrl(['sh', '-c', `curl "http://$HOST/x" "http://\${H:-x}"`])).toBeNull()
    })

    test('a command that reads a secret is one by its own text: a reference, or op or secrets-run as a program', () => {
      for (const command of [
        ['secrets-run', 'run', '--env-file=x', '--', 'make', 'e2e'],
        ['sh', '-c', 'op read op://a/b/c'],
        ['bash', '-c', 'x=$(op read y)'],
        ['env', 'A=1', '/bin/zsh', '-c', 'cd x && A="b c" op run -- make x'],
        ['A=1', 'op', 'run', '--', 'make', 'x'],
        ['sh', '-lc', 'true; env B=2 /usr/local/bin/secrets-run read y'],
        ['make', 'e2e', 'REF=op://a/b/c'],
        ['bash', '-o', 'pipefail', '-c', 'secrets-run run --env-file=x -- make e2e'],
        ['sh', '-e', '-c', 'op read y'],
        ['/bin/zsh', '-c', "bash -c 'secrets-run run --env-file=x -- make e2e'"],
        ['sh', '-c', "cd x && bash -o pipefail -c 'op'"],
      ])
        expect(namesSecret(command)).toBe(true)
      for (const command of [
        ['make', 'stop'],
        ['echo', 'secrets-runner'],
        ['rg', 'op', 'src'],
        ['sh', '-c', 'rg op src | cat apps/op/file'],
        ['cat', '/x/op/file'],
      ])
        expect(namesSecret(command)).toBe(false)
    })

    test('a quoted path inside the worktree is one path inside it; a route or a pattern is none', () => {
      const outside = (...command: string[]) => pathOutside(command, '/opt/p')
      expect(outside('sh', '-c', "make -C /opt/p check > '/opt/p'/.check.log")).toBeNull()
      expect(outside('sh', '-c', `cat "/opt/p"'/a.txt'`)).toBeNull()
      expect(outside('rg', '/finance', '/draw', '/^##')).toBeNull()
      expect(outside('cat', '/etc/hosts')).toBe('/etc/hosts')
      expect(outside('sh', '/tmp/no-such-script.sh')).toBe('/tmp/no-such-script.sh')
      expect(outside('tsc', '-p', '/usr/no-such-config.json')).toBe('/usr/no-such-config.json')
    })

    test('a redirect of the whole command is taken off the line; any other stays on it', () => {
      const split = (line: string) => splitRedirect(['env', 'A=1', 'bash', '-c', line])
      const off = (line: string) => {
        const { command, redirect } = split(line)
        return [command.at(-1), redirect]
      }
      expect(off('make check > /tmp/x.log 2>&1')).toEqual([
        'make check',
        { file: '/tmp/x.log', append: false, merged: true },
      ])
      expect(off("make -C d check >> '/opt/p'/.check.log")).toEqual([
        'make -C d check',
        { file: '/opt/p/.check.log', append: true, merged: false },
      ])
      expect(off('bun test &> out.log')).toEqual(['bun test', { file: 'out.log', append: false, merged: true }])
      expect(off('bun test 2>&1')).toEqual(['bun test', { file: null, append: false, merged: true }])
      for (const line of [
        'make check > a.log 2>&1; echo rc=$?',
        'a && b > c.log',
        'a | tee > c.log',
        'echo "> /tmp/x"',
        'make check > "$OUT"',
        'make check 2> e.log',
        'make check > a.log --flag',
      ])
        expect(split(line)).toMatchObject({ redirect: null, command: ['env', 'A=1', 'bash', '-c', line] })
      expect(split('a > /opt/p/a.log; b').kept).toBe('/opt/p/a.log')
      expect(split('a > a.log; b > /dev/null').kept).toBeNull()
    })

    test('exit 2 is a placement fault only where dash cannot open a script and the run said nothing else', () => {
      const cannotOpen = 'sh: 0: cannot open scripts/gen.sh: No such file'
      const red = (exitCode: number, ...output: string[]) => couldNotStart({ exitCode, output, tests: [] })
      expect(red(2, cannotOpen, '')).toBe(true)
      expect(red(2, 'bun test v1.4.3', cannotOpen)).toBe(false)
      expect(red(2, 'make: *** [test] Error 1')).toBe(false)
      expect(red(2)).toBe(false)
      expect(red(1, cannotOpen)).toBe(false)
      expect(red(127, 'sh: 1: bun: not found')).toBe(true)
    })

    test('a make recipe whose tool the image has not is a placement fault, though make exits 2', () => {
      const red = (...output: string[]) => couldNotStart({ exitCode: 2, output, tests: [] })
      const missing = 'bash: line 1: cargo: command not found'
      expect(red('cd core && cargo fmt --check', missing, 'make: *** [core/core.mk:93: check-fast] Error 127')).toBe(
        true,
      )
      expect(red('make[2]: *** [Makefile:4: gen] Error 126')).toBe(true)
      expect(red('make: [Makefile:4: gen] Error 127 (ignored)', 'make: *** [Makefile:9: test] Error 1')).toBe(false)
      const tests = [{ suite: 's', name: 't', status: 'fail' as const, durationMs: 1 }]
      expect(couldNotStart({ exitCode: 2, output: ['make: *** [test] Error 127'], tests })).toBe(false)
    })

    test('a failed name lookup is read from the output as the tools word it', () => {
      const line = 'Error: getaddrinfo EAI_AGAIN cdn.playwright.dev'
      expect(offlineLine(['Downloading', `\u001b[31m${line}\u001b[0m`])).toBe(line)
      expect(offlineLine(['curl: (6) Could not resolve host: example.com'])).not.toBeNull()
      expect(offlineLine(['page.goto: net::ERR_INTERNET_DISCONNECTED at https://next.example.com/'])).not.toBeNull()
      expect(offlineLine(['getaddrinfo ENOTFOUND nope.invalid', 'connect ECONNREFUSED 127.0.0.1:5432'])).toBeNull()
    })

    test('an offline red of an undeclared step names no test; a step with the network is judged as before', () => {
      const line = 'Error: getaddrinfo EAI_AGAIN cdn.example.com'
      const tests = [{ suite: 's', name: 't', status: 'fail' as const, durationMs: 1 }]
      const red = (learned: boolean, network: boolean) =>
        redOf({ tests, output: [line], failedFiles: ['a.test.ts'], learned, network })
      expect(red(true, false)).toEqual({ tests: [], tail: line, offline: line })
      expect(red(true, true).offline).toBeUndefined()
      expect(red(false, false).tests).toHaveLength(1)
    })

    test("a dependency that was not installed makes a red look like the host's", () => {
      const hosts = (line: string) => looksLikeHostsRed({ exitCode: 2, output: ['bun install v1.5.0', line] })
      expect(hosts('\u001b[31merror\u001b[0m: DNSResolveFailed downloading tarball ms@2.1.3')).toBe(true)
      expect(hosts('error: ConnectionRefused downloading package manifest ms')).toBe(true)
      expect(hosts('error: GET https://registry.example.com/ms.tgz - 503')).toBe(true)
      expect(hosts("error: Cannot find package 'pele' from '/repo/server/src/x.ts'")).toBe(true)
      expect(hosts('error: Cannot find package "sharp" from "/repo/x.ts"')).toBe(true)
      expect(hosts('error: GET https://registry.example.com/ms.tgz - 404')).toBe(false)
      expect(hosts("error: Cannot find module './gone' from '/repo/x.ts'")).toBe(false)
    })

    test('a missing package named before the kept lines is still seen', async () => {
      const said = ["error: Cannot find package 'pele' from '/repo/x.ts'", ...Array(1000).fill('(pass) t')].join('\n')
      const seen = { full: false, noMemory: false, lacking: false }
      await tee(new Blob([said]).stream(), () => undefined, [], new Set(), seen)
      expect(seen.lacking).toBe(true)
    })

    test('a failing test means the command started', () => {
      const tests = [{ suite: 's', name: 't', status: 'fail' as const, durationMs: 1 }]
      expect(couldNotStart({ exitCode: 127, output: [], tests })).toBe(false)
    })
  })

  describe('the image', () => {
    test("the factory's by bun version, a repo's by its content", () => {
      expect(imageOf({ bun: '1.4.3', dockerfile: null }).tag).toMatch(/^factory-step:bun-1\.4\.3-r\d+$/)
      const factory = imageOf({ bun: '1.4.3', dockerfile: null }).dockerfile
      expect(factory).toContain('postgresql-18')
      expect(factory).toContain('/usr/share/postgresql-common/pgdg/apt.postgresql.org.sh -y')
      // shellcheck is pinned by version and digest, never the distribution's: another version gives another verdict
      expect(factory).toContain('/releases/download/v0.11.0/shellcheck-v0.11.0.linux.$arch.tar.gz')
      expect(factory).toContain('| sha256sum -c -')
      // every download has a binary of each platform: an emulated one cannot start tsgolint on the MacBook
      expect(
        factory.match(/amd64\) arch=\S+ (sum=[0-9a-f]{64} )?;; arm64\) arch=\S+ (sum=[0-9a-f]{64} )?;;/g),
      ).toHaveLength(3)
      expect(factory).not.toMatch(/linux[.-](x64|x86_64)\./)
      expect(factory).not.toContain('make shellcheck')
      expect(factory).toContain('ENV PG_BIN_DIR=/usr/lib/postgresql/18/bin')
      // another bun rebuilds only what stands after the argument: never apt or shellcheck
      expect(factory.indexOf('ARG BUN')).toBeGreaterThan(factory.indexOf('tar -xzf /tmp/shellcheck.tar.gz'))
      expect(factory.indexOf('ARG BUN')).toBeLessThan(factory.indexOf('bun-v$BUN'))
      const own = imageOf({ bun: '1.4.3', dockerfile: 'FROM ubuntu:24.04\n' })
      expect(own.tag).toMatch(/^factory-step:repo-[0-9a-f]{16}$/)
      expect(imageOf({ bun: '1.4.3', dockerfile: 'FROM ubuntu:24.04\nRUN true\n' }).tag).not.toBe(own.tag)
    })

    test("the bun of the repo's packageManager", () => {
      expect(bunOfPackage('{"packageManager":"bun@1.4.3"}')).toBe('1.4.3')
      expect(bunOfPackage('{"packageManager":"pnpm@9.0.0"}')).toBeNull()
      expect(bunOfPackage('not json')).toBeNull()
    })

    test('the files the step wrote are read from the stats line, the install and caches left out by the host', () => {
      expect(parseWrote('./packages/ui/dist/index.js\t./a.txt\t')).toEqual(['packages/ui/dist/index.js', 'a.txt'])
      expect(parseWrote('')).toEqual([])
      expect(parseWrote(Array.from({ length: 30 }, (_, i) => `f${i}`).join('\t'))).toHaveLength(20)
    })

    test('the step container marks its start and lists what it wrote after it, outside node_modules and git', () => {
      const line = script()
      expect(line).toContain(': > /factory/stamp')
      expect(line).toContain('-newer /factory/stamp')
      expect(line).toContain('-name node_modules')
    })

    test('the stats the container left', () => {
      expect(parseStats('2147483648', '990652248')).toEqual({ peakRssMib: 2048, cpuSeconds: 990.652 })
      expect(parseStats('', '')).toEqual({ peakRssMib: null, cpuSeconds: null })
    })

    test("the host's phase words are read; a word that is no phase or number is left out", () => {
      expect(parsePhases('copy kept checkout 120 volumes 90 install 700 step 90000 ')).toEqual({
        copy: 'kept',
        checkoutMs: 120,
        volumesMs: 90,
        installMs: 700,
        stepMs: 90_000,
      })
      expect(parsePhases('copy odd checkout -5 nap 3 step')).toEqual({})
      expect(parsePhases('')).toEqual({})
    })

    test("the host script records the copy and each part's time, and exits as the step does", () => {
      const home = mkdtempSync(join(tmpdir(), 'factory-phases-'))
      try {
        const git = (...args: string[]) => {
          const result = Bun.spawnSync(['git', ...args], {
            env: {
              ...process.env,
              GIT_AUTHOR_NAME: 't',
              GIT_AUTHOR_EMAIL: 't@example.com',
              GIT_COMMITTER_NAME: 't',
              GIT_COMMITTER_EMAIL: 't@example.com',
            },
          })
          expect(result.exitCode).toBe(0)
          return result.stdout.toString().trim()
        }
        const repo = join(home, 'factory-steps/p.git')
        git('init', '-q', '--bare', repo)
        const work = join(home, 'work')
        git('init', '-q', work)
        writeFileSync(join(work, 'a'), 'a')
        git('-C', work, 'add', 'a')
        git('-C', work, 'commit', '-q', '-m', 'a')
        git('-C', work, 'push', '-q', repo, 'HEAD:refs/heads/main')
        const sha = git('-C', work, 'rev-parse', 'HEAD')
        // the step's container exits 3, the install's (named `-install`) 0
        mkdirSync(join(home, 'bin'))
        writeFileSync(
          join(home, 'bin/docker'),
          '#!/bin/sh\ncase "$*" in *"--entrypoint cat"*) cat "$HOME/image-passwd" ;; *-install*) exit 0 ;; *" run "*|run*) exit 3 ;; *) exit 0 ;; esac\n',
          { mode: 0o755 },
        )
        const root = 'root:x:0:0:root:/root:/bin/bash\n'
        writeFileSync(join(home, 'image-passwd'), root)
        const passwd = () => readFileSync(join(home, 'factory-steps/p/1.run/passwd'), 'utf8')
        const uid = process.getuid?.()
        const gid = process.getgid?.()
        const line = remoteScript({
          id: '123-abc',
          grant: grant(),
          sha,
          image: 'img',
          root: '/src/p',
          cwd: '/src/p',
          command: ['true'],
          env: {},
        })
        const run = () =>
          Bun.spawnSync(['sh', '-c', line], {
            env: { ...process.env, HOME: home, PATH: `${join(home, 'bin')}:${process.env.PATH}` },
          })
        const phases = () =>
          parsePhases(readFileSync(join(home, 'factory-steps/p/1.run/phases'), 'utf8').replaceAll('\n', ' '))
        expect(run().exitCode).toBe(3)
        expect(phases()).toMatchObject({
          copy: 'new',
          checkoutMs: expect.any(Number),
          installMs: expect.any(Number),
          stepMs: expect.any(Number),
        })
        // the image has no user of this uid: it gets one, or initdb starts no cluster
        expect(passwd()).toBe(`${root}factory-step:x:${uid}:${gid}::/tmp:/bin/sh\n`)
        const known = `${root}ubuntu:x:${uid}:${gid}::/tmp:/bin/bash\n`
        writeFileSync(join(home, 'image-passwd'), known)
        expect(run().exitCode).toBe(3)
        expect(phases().copy).toBe('kept')
        // an image that knows the uid keeps its own passwd
        expect(passwd()).toBe(known)
      } finally {
        rmSync(home, { recursive: true, force: true })
      }
    })

    test('only a host with volumes marks their setup', () => {
      expect(script()).not.toContain('phase volumes')
      expect(script({ volumes: true })).toContain('phase volumes')
    })

    test('shq quotes one word', () => {
      expect(shq("a'b")).toBe(`'a'\\''b'`)
    })
  })

  describe('the snapshot', () => {
    const git = (cwd: string, ...args: string[]) => {
      const result = Bun.spawnSync(['git', '-C', cwd, ...args], {
        env: {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@example.com',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@example.com',
        },
      })
      return result.stdout.toString().trim()
    }

    test('carries every change and untracked file and the carried build output, and leaves the index alone', async () => {
      const root = mkdtempSync(join(tmpdir(), 'snapshot-'))
      try {
        git(root, 'init', '-q')
        writeFileSync(join(root, '.gitignore'), 'dist/\nlog.txt\n')
        writeFileSync(join(root, 'a.txt'), 'one\n')
        git(root, 'add', '.')
        git(root, 'commit', '-q', '-m', 'base')
        writeFileSync(join(root, 'a.txt'), 'two\n')
        writeFileSync(join(root, 'new.txt'), 'new\n')
        writeFileSync(join(root, 'log.txt'), 'ignored\n')
        mkdirSync(join(root, 'pkg', 'dist'), { recursive: true })
        writeFileSync(join(root, 'pkg', 'dist', 'out.js'), 'built\n')
        const env = {
          ...process.env,
          GIT_AUTHOR_NAME: 't',
          GIT_AUTHOR_EMAIL: 't@example.com',
          GIT_COMMITTER_NAME: 't',
          GIT_COMMITTER_EMAIL: 't@example.com',
        }
        const snap = await snapshot({ root, carry: ['pkg/dist', 'missing/dist'], env })
        if ('failed' in snap) throw new Error(snap.failed)
        const files = git(root, 'ls-tree', '-r', '--name-only', snap.sha).split('\n')
        expect(files).toEqual(['.gitignore', 'a.txt', 'new.txt', 'pkg/dist/out.js'])
        expect(git(root, 'show', `${snap.sha}:a.txt`)).toBe('two')
        expect(git(root, 'rev-parse', `${snap.sha}^{tree}`)).toBe(snap.tree)
        // the worktree's own index and HEAD are untouched
        // (the helper trims the leading space of ` M`)
        expect(git(root, 'status', '--porcelain')).toBe('M a.txt\n?? new.txt')
        expect(git(root, 'rev-parse', `${snap.sha}^`)).toBe(git(root, 'rev-parse', 'HEAD'))
      } finally {
        rmSync(root, { recursive: true, force: true })
      }
    })
  })

  describe('what a red run off the mini failed on', () => {
    const test_ = (suite: string, name: string, status: 'pass' | 'fail' | 'skip', durationMs = 10) => ({
      suite,
      name,
      status,
      durationMs,
    })

    test('the failing test names with their remote duration, and the timeout the output names', () => {
      const found = disagreementOf({
        tests: [
          test_('a.test.ts', 'fine', 'pass'),
          test_('a.test.ts', 'slow one', 'fail', 5210),
          test_('', 'bare', 'fail', 3),
        ],
        failedFiles: [],
        output: ['(fail) slow one [5210.00ms]', 'error: this test "slow one" timed out after 5000ms', 'Ran 3 tests'],
      })
      expect(found).toEqual({
        tests: [
          { name: 'a.test.ts > slow one', durationMs: 5210, timeoutMs: 5000 },
          { name: 'bare', durationMs: 3, timeoutMs: null },
        ],
        tail: null,
      })
    })

    test('the first output line that says an error is named, for a host that lacked something', () => {
      const found = disagreementOf({
        tests: [test_('a.test.ts', 'quick', 'fail', 40)],
        output: ['$ bun test', 'sh: 1: sharp: not found', '(fail) a.test.ts > quick [40.00ms]'],
        failedFiles: [],
      })
      expect(found.firstError).toBe('sh: 1: sharp: not found')
    })

    test("a passing test whose name says error is not the host's error line", () => {
      const found = disagreementOf({
        tests: [test_('a.test.ts', 'quick', 'fail', 40)],
        output: [
          '(pass) parses error responses [2ms]',
          '(fail) a.test.ts > quick [40.00ms]',
          'error: assertion failed',
        ],
        failedFiles: [],
      })
      expect(found).not.toHaveProperty('firstError')
    })

    test('a timeout printed on the line above the failing test is its timeout', () => {
      const found = disagreementOf({
        tests: [test_('a.test.ts', 'slow one', 'fail', 5210)],
        output: ['error: this test timed out after 5000ms.', '(fail) a.test.ts > slow one [5002.00ms]', 'Ran 1 test'],
        failedFiles: [],
      })
      expect(found.tests).toEqual([{ name: 'a.test.ts > slow one', durationMs: 5210, timeoutMs: 5000 }])
    })

    /** The output as a pipe brings it, in chunks that cut lines, read as a remote run reads it. */
    const readRed = async (written: readonly string[], tests: Parameters<typeof disagreementOf>[0]['tests'] = []) => {
      const bytes = new TextEncoder().encode(written.join('\n'))
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < bytes.length; i += 100) controller.enqueue(bytes.slice(i, i + 100))
          controller.close()
        },
      })
      const output: string[] = []
      const failedFiles = new Set<string>()
      await tee(stream, () => undefined, output, failedFiles)
      return disagreementOf({ tests, output: output.slice(-400), failedFiles: [...failedFiles] })
    }

    test('a red only in a hook names the file bun reports it under, whatever JUnit calls the hook', async () => {
      const found = await readRed(
        [
          'tests/memory-ceiling.test.ts:',
          '(pass) the memory ceiling > holds [1.98ms]',
          '',
          'tests/oxlint-preset-smoke.test.ts:',
          'killed 1 dangling process',
          '(fail) (unnamed) [120022.28ms]',
          '  ^ a beforeEach/afterEach hook timed out for this test.',
          '',
          '\u001b[0msrc/load.spec.tsx:\u001b[0m',
          '# Unhandled error between tests',
          '',
          '1 tests failed:',
          '(fail) (unnamed) [120022.28ms]',
          'Ran 401 tests across 28 files. [135.77s]',
          '(fail) a line of no file',
        ],
        [test_('suite', '(unnamed)', 'fail', 120_022)],
      )
      expect(found.tests).toEqual([])
      expect(found.files).toEqual(['tests/oxlint-preset-smoke.test.ts', 'src/load.spec.tsx'])
      expect(found.tail).toContain('(fail) (unnamed)')
    })

    test('a failure further back than the lines kept still names its file', async () => {
      const later = Array.from({ length: 2000 }, (_, i) => `(pass) later ${i}`)
      const found = await readRed(['tests/early.test.ts:', '(fail) (unnamed)', 'tests/late.test.ts:', ...later])
      expect(found.files).toEqual(['tests/early.test.ts'])
      expect(found.tail).not.toContain('early')
    })

    test('a red run with failures under many files names the first five; a named failing test names no file', async () => {
      const written = Array.from({ length: 8 }, (_, i) => [`t/${i}.test.ts:`, '(fail) (unnamed)']).flat()
      expect((await readRed(written)).files).toEqual([0, 1, 2, 3, 4].map((i) => `t/${i}.test.ts`))
      expect((await readRed(written, [test_('s', 'named', 'fail')])).files).toBeUndefined()
    })

    test('with no failing test parsed, the last 40 lines of the output', () => {
      const output = Array.from({ length: 100 }, (_, i) => `line ${i}`)
      const found = disagreementOf({ tests: [test_('s', 't', 'pass')], output, failedFiles: [] })
      expect(found.tests).toEqual([])
      expect(found.tail?.split('\n')).toEqual(output.slice(-40))
    })

    test('with no failing test parsed, the lines around the first unhandled error stay with the last 40', () => {
      const output = Array.from({ length: 200 }, (_, i) => `line ${i}`)
      output[20] = 'error: boom'
      output[21] = 'Unhandled error between tests'
      output[150] = '(fail) later one'
      const found = disagreementOf({ tests: [test_('s', 't', 'pass')], output, failedFiles: [] })
      const kept = found.tail?.split('\n') ?? []
      expect(kept.slice(0, 3)).toEqual(['line 11', 'line 12', 'line 13'])
      expect(kept).toContain('error: boom')
      expect(kept).toContain('Unhandled error between tests')
      expect(kept).toContain('line 199')
      expect(kept).not.toContain('line 100')
      expect(kept.filter((l) => l === '…')).toHaveLength(1)
    })

    test('a failure window longer than the cap keeps the failure line and what follows it', () => {
      const output = Array.from({ length: 300 }, (_, i) => `line ${i} ${'x'.repeat(290)}`)
      output[200] = 'error: Unhandled error between tests'
      const kept = disagreementOf({ tests: [], output, failedFiles: [] }).tail?.split('\n') ?? []
      expect(kept[0]).toBe(output[200])
      expect(kept.join('\n').length).toBeLessThanOrEqual(8000)
    })

    test('over the character cap, the failure window stays whole and the earliest lines go first', () => {
      const output = Array.from({ length: 300 }, (_, i) => `line ${i} ${'x'.repeat(140)}`)
      output[200] = 'error: Unhandled error between tests'
      const kept = disagreementOf({ tests: [], output, failedFiles: [] }).tail?.split('\n') ?? []
      expect(kept.some((l) => l.startsWith('error: Unhandled error between tests'))).toBe(true)
      expect(kept.at(-1)).toBe(output.at(-1))
      expect(kept.join('\n').length).toBeLessThanOrEqual(8000)
    })
  })

  describe('the command another host runs', () => {
    test('$(MAKE) as macOS expands it is make; any other path stays', () => {
      const xcode = '/Applications/Xcode-27.1.0.app/Contents/Developer/usr/bin/make'
      expect(portableCommand([xcode, '--no-print-directory', 'check-static'])).toEqual([
        'make',
        '--no-print-directory',
        'check-static',
      ])
      expect(portableCommand(['sh', '-c', `/Library/Developer/CommandLineTools/usr/bin/make a && ${xcode} b`])).toEqual(
        ['sh', '-c', 'make a && make b'],
      )
      expect(portableShell(['env', 'A=1', '/bin/zsh', '-c', 'echo /bin/zsh'])).toEqual([
        'env',
        'A=1',
        'bash',
        '-c',
        'echo /bin/zsh',
      ])
      for (const kept of ['/opt/tools/make', '/usr/bin/makefile', './usr/bin/make', '/src/p/bin/make'])
        expect(portableCommand([kept])).toEqual([kept])
    })
  })

  test('the start mark is cut out of the stream, also when a chunk splits it', async () => {
    const bytes = new TextEncoder().encode(`before\n${STEP_STARTED_MARK}\nafter factory:step`)
    for (const at of [1, 10, 20, bytes.length]) {
      let started = 0
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(bytes.slice(0, at))
          controller.enqueue(bytes.slice(at))
          controller.close()
        },
      })
      const cut = stream.pipeThrough(cutStartMark(() => started++))
      expect(await new Response(cut).text()).toBe('before\nafter factory:step')
      expect(started).toBe(1)
    }
  })
})

// the stamp's clock tick: a write right after the stamp is listed even on a coarse-tick clock (Linux stamps mtime on a
// jiffy, and `find -newer` is strict). Run here on whatever clock the host has: a coarse-tick host is where it fails.
describe('the files a step wrote after its stamp', () => {
  test('a shell builtin write right after the stamp is named, 100 times', () => {
    const dir = mkdtempSync(join(tmpdir(), 'factory-wrote-'))
    try {
      for (let n = 0; n < 100; n += 1) {
        const line = `${stampLine('stamp')}; echo x > written-${n}.txt; ${wroteFind([], 'stamp')}`
        const result = Bun.spawnSync(['sh', '-c', line], { cwd: dir })
        expect(result.exitCode).toBe(0)
        expect(result.stdout.toString()).toContain(`./written-${n}.txt`)
      }
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
