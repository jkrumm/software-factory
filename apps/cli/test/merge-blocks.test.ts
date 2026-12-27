import { expect, setDefaultTimeout, test } from 'bun:test'
import { chmod, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { blocksDriver } from '../src/merge-blocks.ts'

/** A rebase spawns git and, per marked file, bun: seconds on a loaded host. */
setDefaultTimeout(60_000)

const CLI = join(import.meta.dir, '..', 'bin', 'factory.ts')

test('the driver of a release pruned before the rebase still merges a generated-blocks file', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'merge-blocks-'))
  const repo = join(dir, 'repo')
  const release = async (sha: string): Promise<string> => {
    const bin = join(dir, 'releases', sha, 'bin')
    await mkdir(bin, { recursive: true })
    await writeFile(join(bin, 'factory'), `#!/bin/sh\nexec '${process.execPath}' '${CLI}' "$@"\n`)
    await chmod(join(bin, 'factory'), 0o755)
    return join(bin, 'factory')
  }
  const git = async (...args: string[]): Promise<void> => {
    const child = Bun.spawn(['git', '-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], {
      cwd: repo,
      stdout: 'pipe',
      stderr: 'pipe',
    })
    const [out, err, code] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ])
    if (code !== 0) throw new Error(`git ${args.join(' ')}: ${out}${err}`)
  }
  const commit = async (routes: string, head: string, tail: string): Promise<void> => {
    await writeFile(
      join(repo, 'words.md'),
      `${head}\n\n<!-- routes:start -->\n${routes}\n<!-- routes:end -->\n\nbetween\n\n${tail}\n`,
    )
    await git('add', '.')
    await git('commit', '--quiet', '-m', head)
  }
  try {
    const started = await release('a'.repeat(40))
    await release('b'.repeat(40))
    await symlink(join(dir, 'releases', 'b'.repeat(40)), join(dir, 'current'))
    await mkdir(repo)
    await git('init', '--quiet', '-b', 'master')
    await writeFile(join(repo, '.gitattributes'), 'words.md merge=generated-blocks\n')
    await commit('z', 'head', 'tail')
    await git('checkout', '--quiet', '-b', 'feature')
    await commit('mine', 'head', 'my tail')
    await git('checkout', '--quiet', 'master')
    await commit('theirs', 'their head', 'tail')

    const driver = blocksDriver([started])
    await rm(join(dir, 'releases', 'a'.repeat(40)), { recursive: true })
    await git(...driver, 'rebase', '--quiet', 'master', 'feature')

    expect(await readFile(join(repo, 'words.md'), 'utf8')).toBe(
      'their head\n\n<!-- routes:start -->\ntheirs\n<!-- routes:end -->\n\nbetween\n\nmy tail\n',
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})
