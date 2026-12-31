import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { run } from '../src/run.ts'

const ROOT = join(import.meta.dir, '..', '..', '..')
let dir: string
let stdinText = ''

beforeAll(async () => {
  dir = await mkdtemp('/tmp/factory-cli-project-')
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

async function cli(argv: string[]) {
  let out = ''
  const code = await run(argv, {
    env: {},
    out: (text) => {
      out += text
    },
    err: () => {},
    stdin: () => Promise.resolve(stdinText),
    readFile: (path) => Bun.file(path).text(),
  })
  return { code, out }
}

/** A repo directory `<name>` holding the file and, when given, a Makefile and other files. */
async function repo(name: string, files: Record<string, string>): Promise<string> {
  const path = join(dir, name)
  await mkdir(path, { recursive: true })
  for (const [file, text] of Object.entries(files)) {
    await mkdir(join(path, file, '..'), { recursive: true })
    await writeFile(join(path, file), text)
  }
  return join(path, 'project.yaml')
}

describe('factory project check', () => {
  test("this repo's own project.yaml passes with no warning", async () => {
    const { code, out } = await cli(['project', 'check', join(ROOT, 'project.yaml'), '--format', 'json'])
    const { warnings } = JSON.parse(out) as { warnings: { path: string[]; message: string }[] }
    // the name is judged against the checkout's directory, which a clone may call anything (a lead's host names it by issue)
    expect(warnings.filter(({ path }) => path.join('.') !== 'name')).toEqual([])
    expect(await Bun.file(join(ROOT, 'project.yaml')).text()).toContain('\nname: software-factory\n')
    expect(code).toBe(0)
  })

  test('CI behind a push warns once and exits 0; with a pr rule nothing is said', async () => {
    const lint = async (name: string, ship: string) => {
      const file = await repo(name, {
        'project.yaml': [
          'apiVersion: factory/v2',
          `name: ${name}`,
          `ship: ${ship}`,
          'checks: { fast: make check-fast, ci: true }',
          '',
        ].join('\n'),
        Makefile: 'check-fast check:\n',
      })
      const { code, out } = await cli(['project', 'check', file, '--format', 'json'])
      return { code, warnings: (JSON.parse(out) as { warnings: { path: string[]; message: string }[] }).warnings }
    }
    const pushed = await lint('pushed', '[{ via: push }]')
    expect(pushed.code).toBe(0)
    expect(pushed.warnings).toMatchObject([
      { path: ['checks', 'ci'], message: expect.stringContaining('CI runs after the push and gates nothing') },
    ])
    expect(await lint('gated', '[{ via: push }, { via: pr }]')).toEqual({ code: 0, warnings: [] })
  })

  test('a step held by remote: false is a warning; with where: mini and a why it is not', async () => {
    const file = await repo('held', {
      'project.yaml': [
        'apiVersion: factory/v2',
        'name: held',
        'steps:',
        '  bare: { remote: false }',
        '  new: { where: mini, why: reads the NAS mount }',
        '',
      ].join('\n'),
    })
    const { code, out } = await cli(['project', 'check', file])
    expect(code).toBe(0)
    expect(out).toContain('warning: steps.bare is remote: false with no reason: write `where: mini` and `why`')
    expect(out).toContain('1 warning(s)')
  })

  test('a typo under signals fails with its line and column, exit 2', async () => {
    const file = await repo('typo', {
      'project.yaml': ['apiVersion: factory/v2', 'name: typo', 'signals:', '  githb: { checks: true }', ''].join('\n'),
    })
    const { code, out } = await cli(['project', 'check', file, '--format', 'json'])
    expect(JSON.parse(out)).toMatchObject({
      ok: false,
      errors: [{ line: 4, column: 3, path: ['signals', 'githb'], message: 'signals: unknown key githb' }],
    })
    expect(code).toBe(2)
  })

  test('the plain form names the line of the typo', async () => {
    stdinText = ['apiVersion: factory/v2', 'name: typo', 'signals:', '  githb: { checks: true }', ''].join('\n')
    const { code, out } = await cli(['project', 'check', '-'])
    expect(out).toContain('<stdin>:4:3: signals: unknown key githb')
    expect(code).toBe(2)
  })

  test('warns on a retired key, a missing make target, a name that is not the repo and a comment citing a missing document', async () => {
    const file = await repo('lab', {
      Makefile: 'check:\n\ttrue\nverify deploy:\n\ttrue\n',
      'docs/here.md': '# here\n',
      'project.yaml': [
        '# keys: docs/here.md and docs/gone.md',
        'apiVersion: factory/v2',
        'name: lab2',
        'deploy:',
        '  mode: make',
        '  targets:',
        '    - { name: mini, host: mini, verify: make verify }',
        '  migrations: []',
        'checks: { fast: make check-fast } # the full gate is make check',
        '',
      ].join('\n'),
    })
    const { code, out } = await cli(['project', 'check', file, '--format', 'json'])
    expect(code).toBe(0)
    const answer = JSON.parse(out) as { ok: boolean; warnings: { line: number; message: string }[] }
    expect(answer.ok).toBe(true)
    expect(answer.warnings.map((w) => [w.line, w.message])).toEqual([
      [1, 'a comment cites docs/gone.md, which does not exist: point it at the document that holds the reason'],
      [3, 'name is "lab2", the repo is "lab": the factory refuses the file'],
      [8, 'deploy.migrations is retired: the factory accepts it and reads nothing from it; remove it'],
      [9, 'make check-fast: the Makefile has no target check-fast'],
    ])
  })

  test("a worktree of a bare <name>.git is the repo <name> (a step host's copy)", async () => {
    const file = await repo('bare-src', {
      'project.yaml':
        'apiVersion: factory/v2\nname: lab3\ndeploy: { mode: make, targets: [{ name: mini, host: mini, verify: make verify }] }\nchecks: { fast: make check-fast } # reason\n',
      Makefile: 'check-fast:\n\ttrue\n',
    })
    const src = join(file, '..')
    const bare = join(dir, 'lab3.git')
    const sh = async (...cmd: string[]) => {
      const proc = Bun.spawn(cmd, { stdout: 'ignore', stderr: 'pipe' })
      if ((await proc.exited) !== 0) throw new Error(`${cmd.join(' ')}: ${await new Response(proc.stderr).text()}`)
    }
    const git = ['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com']
    await sh(...git, '-C', src, 'init', '-q')
    await sh(...git, '-C', src, 'add', '-A')
    await sh(...git, '-C', src, 'commit', '-q', '-m', 'x')
    await sh('git', 'clone', '-q', '--bare', src, bare)
    const tree = join(dir, 'step-copy')
    await sh('git', '-C', bare, 'worktree', 'add', '-q', '--detach', tree)
    const { out } = await cli(['project', 'check', join(tree, 'project.yaml')])
    expect(out).not.toContain('the repo is')
  })

  test("a remote lead's clone is named by its hub, not by its attempt directory", async () => {
    const file = await repo('7-1', {
      'project.yaml': ['apiVersion: factory/v2', 'name: app', ''].join('\n'),
    })
    for (const args of [
      ['init', '-q'],
      ['remote', 'add', 'origin', '../../hub/app.git'],
    ]) {
      const proc = Bun.spawn(['git', '-C', join(file, '..'), ...args], { stdout: 'pipe', stderr: 'pipe' })
      if ((await proc.exited) !== 0) throw new Error(await new Response(proc.stderr).text())
    }
    const { out } = await cli(['project', 'check', file])
    expect(out).toBe(`ok: ${file}\n`)
  })

  test('--repo judges a host-local file against that checkout, not the directory it sits in', async () => {
    const file = await repo('team-app', { Makefile: 'check:\n\ttrue\ncheck-fast:\n\ttrue\n' })
    const local = join(dir, 'local-team-app.yaml')
    await writeFile(local, 'apiVersion: factory/v2\nname: team-app\nchecks: { fast: make check-fast } # reason\n')
    const beside = await cli(['project', 'check', local, '--format', 'json'])
    expect(beside.out).toContain('the factory refuses the file')
    const withRepo = await cli(['project', 'check', local, '--repo', join(file, '..')])
    expect(withRepo.out).toBe(`ok: ${local}\n`)
    expect(withRepo.code).toBe(0)
  })

  test('members: a path with .. or a link out of the checkout is refused, and so is the key in a committed file', async () => {
    const file = await repo('home-app', { Makefile: 'check:\n\ttrue\n' })
    const checkout = join(file, '..')
    await mkdir(join(checkout, 'repos', 'inside'), { recursive: true })
    await mkdir(join(dir, 'elsewhere'), { recursive: true })
    await symlink(join(dir, 'elsewhere'), join(checkout, 'repos', 'linked'))
    const local = join(dir, 'local-home-app.yaml')
    const check = async (path: string) => {
      await writeFile(local, `apiVersion: factory/v2\nname: home-app\nmembers: [{ path: ${path} }]\n`)
      return cli(['project', 'check', local, '--repo', checkout])
    }
    expect((await check('repos/inside')).code).toBe(0)
    const dots = await check('repos/../../elsewhere')
    expect(dots.code).toBe(2)
    expect(dots.out).toContain('a path inside the repo, no leading / and no ..')
    const linked = await check('repos/linked')
    expect(linked.code).toBe(2)
    expect(linked.out).toContain('repos/linked leads out of the checkout')
    expect((await check('repos/absent')).out).toContain('warning: repos/absent is no directory of the checkout')
    const committed = join(checkout, 'project.yaml')
    await writeFile(committed, 'apiVersion: factory/v2\nname: home-app\nmembers: [{ path: repos/inside }]\n')
    const refused = await cli(['project', 'check', committed])
    expect(refused.code).toBe(2)
    expect(refused.out).toContain('members is a key of a host-local project file only')
  })

  test('a check script the package.json lacks is a warning, and the scripts it has are none', async () => {
    const file = await repo('node-app', {
      'package.json': '{"scripts":{"test":"true","typecheck":"true"}}\n',
      'project.yaml':
        'apiVersion: factory/v2\nname: node-app\nchecks: { fast: npm run typechek, full: npm run typecheck && npm test }\n',
    })
    const { code, out } = await cli(['project', 'check', file])
    expect(code).toBe(0)
    expect(out).toContain('warning: npm run typechek: package.json has no script typechek')
    expect(out).not.toContain('npm test:')
    expect(out).not.toContain('npm run typecheck:')
  })

  test("a step's make target the Makefile lacks is a warning", async () => {
    const file = await repo('stepper', {
      Makefile: 'test:\n\ttrue\n',
      'project.yaml': 'apiVersion: factory/v2\nname: stepper\nsteps: { unit: { make: test }, e2e: { make: tset } }\n',
    })
    const { out } = await cli(['project', 'check', file])
    expect(out).toContain('warning: make tset: the Makefile has no target tset')
    expect(out).not.toContain('make test:')
  })

  test('a bare word on the line before a rule is no target of it', async () => {
    const file = await repo('bare', {
      Makefile: 'deploy\ncheck:\n\ttrue\n',
      'project.yaml': 'apiVersion: factory/v2\nname: bare\ndeploy: { mode: make }\n',
    })
    const { out } = await cli(['project', 'check', file])
    expect(out).toContain('warning: make deploy: the Makefile has no target deploy')
  })

  test('a target an included file defines is no missing target', async () => {
    const file = await repo('includer', {
      Makefile: 'include $(REPO_DIR)/core/core.mk\n',
      'project.yaml': 'apiVersion: factory/v2\nname: includer\nchecks: { fast: make check-fast }\n',
    })
    const { out } = await cli(['project', 'check', file])
    expect(out).not.toContain('check-fast')
  })

  test('a leads above the bound is a warning at its line, not a problem', async () => {
    const file = await repo('wide', { 'project.yaml': 'apiVersion: factory/v2\nname: wide\nleads: 100\n' })
    const { code, out } = await cli(['project', 'check', file])
    expect(out).toContain(`${file}:3:1: warning: leads is 100`)
    expect(code).toBe(0)
  })

  test('a leads of 1 for a merge window is a warning that points at factory merge-lock, exit 0', async () => {
    const file = await repo('windowed', {
      'project.yaml':
        'apiVersion: factory/v2\nname: windowed\nship:\n  - { via: pr }\nleads: 1 # the merge window serialises merges\n',
    })
    const { code, out } = await cli(['project', 'check', file])
    expect(out).toContain(`${file}:5:1: warning: leads is 1 for a resource the factory already models`)
    expect(out).toContain('factory merge-lock')
    expect(code).toBe(0)
  })

  test('a leads for a merge window in a repo that ships by push is not a finding', async () => {
    const file = await repo('pushed', {
      'project.yaml':
        'apiVersion: factory/v2\nname: pushed\nship:\n  - { via: push }\nleads: 4 # the merge window serialises merges\n',
    })
    const { code, out } = await cli(['project', 'check', file])
    expect(out).not.toContain('merge-lock')
    expect(code).toBe(0)
  })

  test('a leads for a deploy queue points at factory deploy-lock', async () => {
    const file = await repo('queued', {
      'project.yaml': 'apiVersion: factory/v2\nname: queued\n# the deploy queue is one at a time\nleads: 2\n',
    })
    const { out } = await cli(['project', 'check', file])
    expect(out).toContain('factory deploy-lock')
  })

  test('a leads whose comment records no reason is a finding', async () => {
    const file = await repo('unreasoned', {
      'project.yaml': 'apiVersion: factory/v2\nname: unreasoned\nleads: 1 # no reason was recorded\n',
    })
    const { out } = await cli(['project', 'check', file])
    expect(out).toContain('records no reason')
  })

  test('a leads for a serialised resource that is not the merge window passes', async () => {
    const file = await repo('device', {
      'project.yaml': 'apiVersion: factory/v2\nname: device\nleads: 2 # tests serialise on one hardware device\n',
    })
    const { out } = await cli(['project', 'check', file])
    expect(out).not.toContain('already models')
  })

  test('a leads for a resource the factory does not model passes', async () => {
    const file = await repo('shared-licence', {
      'project.yaml':
        'apiVersion: factory/v2\nname: shared-licence\nleads: 2 # one floating licence per lead, two seats bought\n',
    })
    const { out } = await cli(['project', 'check', file])
    expect(out).not.toContain('already models')
    expect(out).not.toContain('records no reason')
  })
})

describe('factory project schema', () => {
  test('prints the author page offline; --format json adds the JSON Schema', async () => {
    const plain = await cli(['project', 'schema'])
    expect(plain.out).toStartWith('# project.yaml')
    expect(plain.out).toContain('| `deploy.hold` | duration |')
    const json = await cli(['project', 'schema', '--format', 'json'])
    const answer = JSON.parse(json.out) as { jsonSchema: { $id: string; properties: Record<string, unknown> } }
    expect(answer.jsonSchema.$id).toEndWith('/schema/project.schema.json')
    expect(Object.keys(answer.jsonSchema.properties)).toContain('checks')
  })
})
