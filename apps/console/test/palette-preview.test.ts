import { describe, expect, test } from 'bun:test'
import { titleFor } from '../src/lib/palette.ts'
import { linesAround, previewFacts, type PreviewData } from '../src/lib/palette-preview.ts'

const data: PreviewData = {
  hits: [],
  names: new Map([['factory', 'Factory']]),
  library: undefined,
  issues: [{ number: 7, title: 'A wide palette', repo: 'ember', kind: null, state: 'open', updatedAt: '2026-01-02' }],
}

describe('the lines around the word', () => {
  const markdown = ['# Title', 'First.', 'Before it.', 'The **Tablet** is [here](/x).', 'After.', 'Last.'].join('\n\n')

  test('the paragraph with the word, one before and two after, without markup', () => {
    expect(linesAround(markdown, 'markdown', 'tablet')).toEqual([
      'Before it.',
      'The Tablet is here.',
      'After.',
      'Last.',
    ])
  })

  test('an HTML document as its text, its scripts left out', () => {
    const html = '<style>p{}</style><p>One &amp; two</p><script>tablet()</script><p>The <b>tablet</b></p>'
    expect(linesAround(html, 'html', 'tablet')).toEqual(['One & two', 'The tablet'])
  })

  test('a long paragraph is cut with the word inside', () => {
    const [line] = linesAround(`${'filler '.repeat(100)}tablet ${'more '.repeat(100)}`, 'markdown', 'tablet')
    expect(line).toContain('tablet')
    expect(line?.startsWith('…')).toBe(true)
    expect(line?.length).toBeLessThan(330)
  })

  test('the opening paragraphs when no paragraph holds the word', () => {
    expect(linesAround(markdown, 'markdown', 'nowhere')[0]).toBe('Title')
  })
})

describe('the facts of a row', () => {
  test('an Issue by either of its row ids', () => {
    for (const id of ['7', 'issue-7']) expect(previewFacts(id, data).product).toBe('ember')
  })

  test('an Issue outside the loaded list is still read', () => {
    expect(previewFacts('99', data)).toEqual({ issue: '99' })
  })

  test('a command has no facts', () => {
    expect(previewFacts('context-copy-link', data)).toEqual({})
  })

  test('a found thing by its row id: a change is read, his comment stands above its document', () => {
    const hit = (kind: 'change' | 'document' | 'chat', where: 'title' | 'comment') => ({
      kind,
      ref: '7',
      title: 'A found thing',
      state: 'in work',
      at: null,
      product: 'factory',
      where,
      passage: where === 'title' ? '' : 'too slow',
      message: null,
      quote: null,
    })
    const found = { ...data, hits: [hit('change', 'title'), hit('document', 'comment')] }
    expect(previewFacts('find-change-7', found)).toMatchObject({ issue: '7', product: 'Factory' })
    expect(previewFacts('find-document-7', found)).toMatchObject({ artifact: '7', comment: 'too slow' })
  })
})

test('a title is cut to the word only when its line does not show it', () => {
  const title = `${'filler '.repeat(8)}ledger`
  expect(titleFor(title, 'the ledger', 'ledger')).toBe(title)
  expect(titleFor(title, '', 'ledger').startsWith('…')).toBe(true)
  expect(titleFor(title, '', 'ledg').startsWith('…')).toBe(true)
})
