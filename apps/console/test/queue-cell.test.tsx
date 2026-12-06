import { expect, test } from 'bun:test'
import type { ProjectIndexRow } from '@software-factory/contract'
import { renderToStaticMarkup } from 'react-dom/server'
import { QueueCell } from '../src/components/project/cells.tsx'

const render = (queue: ProjectIndexRow['queue']) =>
  renderToStaticMarkup(<QueueCell row={{ queue } as ProjectIndexRow} />)

test('the queue cell of a drained project names who set it, since when and why', () => {
  const html = render({
    state: 'drain',
    prio: 0,
    whole: false,
    setAt: '2026-11-22T09:00:00.000Z',
    setBy: 'owner',
    reason: 'rewritten by hand',
    until: null,
  })
  const words = 'your switch: this project set to drain since 2026-11-22, set by the owner: rewritten by hand'
  expect(html).toContain(`title="${words}, project priority 0"`)
  expect(html).toContain(`<span class="sr-only">${words}</span>`)
})

test("a reason's own full stop goes, so the words can end a sentence", () => {
  const html = render({
    state: 'drain',
    prio: 0,
    whole: true,
    setAt: '2026-11-22T09:00:00.000Z',
    setBy: 'owner',
    reason: 'I rewrite it by hand.',
    until: null,
  })
  expect(html).toContain('set by the owner: I rewrite it by hand</span>')
})

test("the whole queue's switch is named as the queue's, and a running project says only its state", () => {
  expect(
    render({
      state: 'drain',
      prio: 0,
      whole: true,
      setAt: '2026-11-22T09:00:00.000Z',
      setBy: null,
      reason: null,
      until: null,
    }),
  ).toContain('your switch: the whole queue set to drain since 2026-11-22, setter not recorded: no reason given')
  const running = render({ state: 'run', prio: 2, whole: false, setAt: null, setBy: null, reason: null, until: null })
  expect(running).toContain('title="queue run, project priority 2"')
  expect(running).not.toContain('sr-only')
})
