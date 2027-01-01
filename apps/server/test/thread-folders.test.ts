import { expect, test } from 'bun:test'
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { removeRebuildable } from '../src/adapters/shell/thread-files.ts'

test('only build and install output beside the file that declares it goes, and no link is followed', async () => {
  const root = await mkdtemp(join(tmpdir(), 'thread-folder-'))
  const outside = await mkdtemp(join(tmpdir(), 'thread-outside-'))
  try {
    for (const dir of ['app/node_modules/a', 'crate/target', 'notes/target'])
      await mkdir(join(root, dir), { recursive: true })
    await mkdir(join(outside, 'node_modules'))
    for (const file of ['app/package.json', 'app/draft.md', 'crate/Cargo.toml']) await writeFile(join(root, file), '')
    await writeFile(join(outside, 'package.json'), '')
    await symlink(outside, join(root, 'linked'))

    expect(await removeRebuildable(root)).toEqual({ ok: true, value: 2 })
    expect((await readdir(join(root, 'app'))).toSorted()).toEqual(['draft.md', 'package.json'])
    expect(await readdir(join(root, 'crate'))).toEqual(['Cargo.toml'])
    expect(await readdir(join(root, 'notes'))).toEqual(['target'])
    expect((await readdir(outside)).toSorted()).toEqual(['node_modules', 'package.json'])
    expect(await removeRebuildable(join(root, 'none'))).toEqual({ ok: true, value: 0 })
  } finally {
    await rm(root, { recursive: true, force: true })
    await rm(outside, { recursive: true, force: true })
  }
})
