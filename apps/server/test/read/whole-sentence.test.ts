import { WHEN_PATTERN } from '@software-factory/contract'
import { describe, expect, test } from 'bun:test'
import { aboutOf, closingOf, plainText, whyOf } from '../../src/read/plain.ts'

const why = (value: string) => whyOf([{ name: 'why', value }])

/** The sentence of a live change page, with the references and the version it was filed with. */
const BUILD =
  'The WalkingPad build (it contains issue_11, issue_12 and issue_13) is shipped but not on the MacBook, which still has 3f2a9c1 (read over ssh 2026-12-31 09:03).'

describe('a summary keeps only a whole sentence', () => {
  test('one that loses an object to the cleaning gives way to the next, or to none', () => {
    expect(why(BUILD)).toBeNull()
    expect(why(`${BUILD} The app there stays old.`)).toBe('The app there stays old.')
    expect(why('Commit 3f2a9c1 broke the login.')).toBeNull()
    expect(aboutOf('Login breaks', 'Commit 3f2a9c1 broke the login.')).toBe('Login breaks')
  })

  test('a bracket of references goes with them, and its time reads as words', () => {
    const shown = why(BUILD.replace(' 3f2a9c1', ' the old one'))
    expect(shown).toMatch(
      new RegExp(
        `^The WalkingPad build is shipped but not on the MacBook, which still has the old one \\(read over ssh ${WHEN_PATTERN}\\)\\.$`,
      ),
    )
    expect(why('The fix (3f2a9c1, see Issue 4) is out.')).toBe('The fix is out.')
    expect(why('The release waits on (issue_4).')).toBeNull()
    expect(why('It blocks (issue_4).')).toBeNull()
    expect(why('It is blocked by [3f2a9c1]. The app stays old.')).toBe('The app stays old.')
    expect(why('The app (the old build of Issue 4) stays.')).toBe('The app (the old build of an Issue) stays.')
  })

  test('several references in a row are some Issues, one stays an Issue', () => {
    expect(why('issue_1, issue_2 and issue_3 wait.')).toBe('Some Issues wait.')
    expect(why('It waits on Issue 1 and Issue 2.')).toBe('It waits on some Issues.')
    expect(why('issue_1 waits and an Issue more.')).toBe('An Issue waits and an Issue more.')
  })

  test('a run the text quotes stays as written, and a title keeps its own', () => {
    const quoted = 'A summary never reads "an Issue, an Issue and an Issue"'
    expect(why(`${quoted}, and issue_1, issue_2 wait.`)).toBe(`${quoted}, and some Issues wait.`)
    expect(plainText('Fix Issue 4 and Issue 5')).toBe('Fix an Issue and an Issue')
  })

  test('a stamp is words, a date a day, and a name that holds a date stays', () => {
    expect(why('Red since 2026-12-31T09:03:00Z.')).not.toContain('2026-12-31')
    expect(why('Red since 2026-12-31.')).toMatch(/^Red since Thu 31 Dec/)
    expect(why('The file report-2026-12-31.md is missing.')).toBe('The file report-2026-12-31.md is missing.')
  })

  test('a goal drops its why label and a section heading ends its lead', () => {
    expect(aboutOf('Login breaks', 'Why: the login breaks.')).toBe('The login breaks.')
    expect(aboutOf('Red probe', 'Swept: repo @ 3f2a9c1.\n\n## 1 of 2: deps\nProbe: deps.')).toBe('Red probe')
    expect(aboutOf('Red probe', 'Swept: repo @ 3f2a9c1. ## 1 of 2: deps Probe: deps.')).toBe('Red probe')
    expect(aboutOf('Red probe', '## 1 of 2: deps\nProbe: deps.')).toBe('Red probe')
  })

  test('a closing reason keeps only a whole sentence, or none', () => {
    expect(closingOf('Shipped in 3f2a9c1.')).toBeNull()
    expect(closingOf('Shipped in 3f2a9c1. The app stays old.')).toBe('The app stays old.')
    expect(closingOf('Closed as a duplicate of issue_12.')).toBe('Closed as a duplicate of an Issue.')
  })

  test('e.g. ends no sentence', () => {
    expect(why('A probe, e.g. the mail one, is red. More follows.')).toBe('A probe, e.g. the mail one, is red.')
  })
})
