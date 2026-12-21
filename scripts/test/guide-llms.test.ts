import { describe, expect, test } from 'bun:test'
import { type About, llmsText } from '../../docs/guide/.vitepress/llms.ts'

const about: About = {
  title: 'Software Factory',
  line: 'Reference software factory with maximal agent autonomy.',
  text: 'You plan and decide. Agents build, ship and verify. Code supervises them.',
  site: 'https://example.com',
}
const pages = [{ text: 'Where you come in', link: '/where-you-come-in' }]
const reference = [{ text: 'Words', link: '/reference/words' }]

describe("the guide's llms.txt", () => {
  test('opens with the title, then the line and the text as one block quote on the third line', () => {
    const lines = llmsText(about, pages, reference).split('\n')
    expect(lines[0]).toBe('# Software Factory')
    expect(lines[2]).toBe(
      '> Reference software factory with maximal agent autonomy. You plan and decide. Agents build, ship and verify. Code supervises them.',
    )
  })

  test('links each guide page and each reference page under the site address, in two sections', () => {
    expect(llmsText(about, pages, reference)).toBe(
      [
        '# Software Factory',
        '',
        '> Reference software factory with maximal agent autonomy. You plan and decide. Agents build, ship and verify. Code supervises them.',
        '',
        '## Guide',
        '',
        '- [Where you come in](https://example.com/where-you-come-in)',
        '',
        '## Reference',
        '',
        '- [Words](https://example.com/reference/words)',
        '',
      ].join('\n'),
    )
  })

  test('takes a site address with a trailing slash without a double slash in the links', () => {
    expect(llmsText({ ...about, site: 'https://example.com/' }, pages, [])).toContain(
      '- [Where you come in](https://example.com/where-you-come-in)',
    )
  })
})
