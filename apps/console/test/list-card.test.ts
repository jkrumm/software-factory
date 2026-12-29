import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { ListCard } from '../src/components/pulse/list-card.tsx'

// the card a list is drawn in, over an empty read: it shows the line that says why, and no list
test('an empty list says why', () => {
  const cause = 'No team member has worked a shift.'
  const html = renderToStaticMarkup(
    createElement(ListCard, {
      name: 'list',
      title: 'List',
      label: 'the list',
      info: 'info',
      query: { data: [], isPending: false, isError: false, error: null, isFetching: false } as never,
      empty: true,
      cause,
      height: 72,
      children: createElement('ul'),
    }),
  )
  expect(html).toContain(cause)
  expect(html).not.toContain('<ul')
})
