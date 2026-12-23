import { describe, expect, test } from 'bun:test'
import { commandTables, startSections, wordTables, withSections } from '../guide-reference.ts'

describe('the generated guide text', () => {
  test('takes the word tables of the language page and drops what each word retires', () => {
    const language = [
      '## Core',
      '| Core word | In one line |',
      '|-|-|',
      '| Issue | one |',
      '## Work',
      '| Word | Means | Retires |',
      '|-|-|-|',
      '| **Issue** | One unit of work | Task |',
      'Prose.',
    ].join('\n')
    expect(wordTables(language)).toBe('## Work\n\n| Word | Means |\n|-|-|\n| **Issue** | One unit of work |')
  })

  test('escapes in a command table what the site would read as markup', () => {
    const table = commandTables([{ group: 'issue', usage: 'issue show <id>', summary: 'one <thing> | `<code>`' }])
    expect(table).toContain('| `factory issue show <id>` | one &lt;thing> \\| `<code>` |')
  })

  test('shows each README section with its picture on the start page and links into its page', () => {
    const readme =
      '## Where you come in\n\n<picture><img src="docs/pictures/a.light.svg"></picture>\n\nText.\n\n## Run it\n'
    expect(startSections(readme)).toBe(
      '## Where you come in\n\n<picture><img src="../pictures/a.light.svg"></picture>\n\nText.\n\n[Read more: where you come in →](where-you-come-in.md)',
    )
    expect(withSections('no markers', readme)).toBeNull()
  })
})
