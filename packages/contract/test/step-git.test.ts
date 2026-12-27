import { expect, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { stepGitEnv } from '../src/step-git.ts'

test('git reads the config and runs the hooks of the repository the prefix names, not of the one its files name', () => {
  const home = mkdtempSync(join(tmpdir(), 'step-git-'))
  const { GIT_DIR: _dir, GIT_WORK_TREE: _tree, GIT_INDEX_FILE: _index, GIT_COMMON_DIR: _common, ...env } = process.env
  const sh = (script: string): string => {
    const done = Bun.spawnSync(['sh', '-c', `cd "$HOME" && ${script}`], { env: { ...env, HOME: home } })
    if (done.exitCode !== 0) throw new Error(`${script}: ${done.stderr.toString()}`)
    return done.stdout.toString().trim()
  }
  const hooks = (): string[] => {
    const path = join(home, 'hooks')
    const names = existsSync(path) ? readFileSync(path, 'utf8').trim().split('\n') : []
    rmSync(path, { force: true })
    return [...new Set(names)]
  }
  try {
    for (const name of ['own', 'other']) {
      sh(`git init -q --bare s/${name}.git && git -C s/${name}.git config step.name ${name}`)
      mkdirSync(join(home, `s/${name}.git/hooks`), { recursive: true })
      for (const hook of ['post-checkout', 'post-receive'])
        writeFileSync(join(home, `s/${name}.git/hooks/${hook}`), `#!/bin/sh\necho ${name} ${hook} >> "$HOME/hooks"\n`, {
          mode: 0o755,
        })
    }
    sh('git init -q w && echo a > w/a && git -C w add a')
    sh('git -C w -c user.name=t -c user.email=t@example.com commit -qm a')
    const push = `git -C w push -q --receive-pack=${quoted(`${stepGitEnv('s/own.git')} git-receive-pack`)} "$HOME/s/own.git"`
    const repo = `${stepGitEnv("'s/own.git'")} git -C 's/own.git'`
    const tree = `${stepGitEnv('s/own.git', { dir: 's/own/1', name: '1' })} git -C s/own/1`
    const point = (path: string): void => writeFileSync(join(home, path, 'commondir'), `${home}/s/other.git\n`)
    point('s/own.git')

    sh(`${push} HEAD:refs/heads/main`)
    expect(hooks()).toEqual(['own post-receive'])
    expect(sh(`${repo} config step.name`)).toBe('own')
    sh(`${repo} config step.more yes`)
    expect(readFileSync(join(home, 's/own.git/config'), 'utf8')).toContain('more = yes')
    const sha = sh('git -C w rev-parse HEAD')
    sh(`${repo} worktree prune && ${repo} worktree add -q --detach "$HOME"/s/own/1 ${sha}`)
    expect(hooks()).toEqual(['own post-checkout'])
    expect(sh(`${repo} -c gc.auto=0 gc --quiet; ${repo} cat-file -t ${sha}`)).toBe('commit')

    point('s/own.git/worktrees/1')
    writeFileSync(join(home, 's/own/1/.git'), `gitdir: ${home}/s/other.git\n`)
    sh(`rm s/own/1/a && ${tree} checkout -q -f --detach ${sha} && ${tree} clean -q -fdx`)
    expect(readFileSync(join(home, 's/own/1/a'), 'utf8')).toBe('a\n')
    expect(hooks()).toEqual(['own post-checkout'])
    expect(sh(`${tree} config step.name`)).toBe('own')
    expect(sh(`${tree} rev-parse -q --verify HEAD`)).toBe(sha)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

/** One word for a shell. */
function quoted(word: string): string {
  return `'${word.replaceAll("'", `'\\''`)}'`
}
