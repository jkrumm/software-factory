import { describe, expect, test } from 'bun:test'
import { noteLines, rebased, withEdit, type NoteEdit } from '../src/lib/notes.ts'

const page = (next: string) => `## Where it stands\nTwo steps are live.\n\n## Next\n${next}`
const base = page('1. File the screens.\n2. Wait for the run.')

describe('a line of the notes written meanwhile', () => {
  const [first] = noteLines(base).Next
  const edit: NoteEdit = { section: 'Next', line: first ?? null, words: 'File both screens.' }

  test('his change moves onto a newer page whose line the agent left alone', () => {
    const carried = rebased(base, page('1. File the screens.\n2. Read the failed trial.'), edit)
    if (!('edit' in carried)) throw new Error('not carried')
    const saved = withEdit(page('1. File the screens.\n2. Read the failed trial.'), carried.edit)
    expect(noteLines(saved).Next.map((line) => line.words)).toEqual(['File both screens.', 'Read the failed trial.'])
  })

  test('a line only renumbered by a removal or an insert above is still his', () => {
    const second = noteLines(base).Next[1]
    const his: NoteEdit = { section: 'Next', line: second ?? null, words: 'Wait for the long run.' }
    for (const newer of ['1. Wait for the run.', '1. Ask first.\n2. File the screens.\n3. Wait for the run.']) {
      const carried = rebased(base, page(newer), his)
      if (!('edit' in carried)) throw new Error('not carried')
      expect(noteLines(withEdit(page(newer), carried.edit)).Next.map((line) => line.words)).toContain(his.words)
      expect(noteLines(withEdit(page(newer), carried.edit)).Next).toHaveLength(noteLines(page(newer)).Next.length)
    }
  })

  test('a line rewritten while lines were added is replaced by no position', () => {
    const carried = rebased(base, page('1. Ask first.\n2. File them all.\n3. Wait for the run.'), edit)
    expect('theirs' in carried && carried.theirs).toBeNull()
  })

  test('a line added to a page without headings stays in its section', () => {
    const saved = withEdit('Say anything here.', { section: 'Next', line: null, words: 'Ask again.' })
    expect(noteLines(saved).Next.map((line) => line.words)).toEqual(['Ask again.'])
  })

  test('a line kept above the headings stays above them', () => {
    const saved = withEdit(base, { section: 'rest', line: null, words: 'Read this first.' })
    expect(noteLines(saved).rest.map((line) => line.words)).toEqual(['Read this first.'])
  })

  test('a line the agent rewrote is shown beside his', () => {
    const carried = rebased(base, page('1. File the screens today.\n2. Wait for the run.'), edit)
    expect('theirs' in carried && carried.theirs?.words).toBe('File the screens today.')
  })
})
