import { describe, expect, test } from 'bun:test'
import { aloneAddress, BESIDE, besideAddress, chipPage, pageAt } from '../src/lib/beside.ts'
import { talkControls } from '../src/lib/filters.ts'

describe('a room beside a chat', () => {
  test("keeps a chip's address in its own chat, the standing one included, and leads any other box to the room", () => {
    expect([
      chipPage('/chats/12/queue', 12, 7),
      chipPage('/chats/talk/queue', 7, 7),
      chipPage('/work/queued', 5, 7),
    ]).toEqual([null, null, null])
    expect(chipPage('/chats/12/queue', 5, 7)?.room.id).toBe('queue')
    expect(chipPage('/chats/talk/machines/macbook', 'new', 7)?.place).toBe('macbook')
  })

  test('maps a page of a room to its place beside a chat and back, a machine place included', () => {
    for (const alone of ['/', '/work/queued', '/limits', '/limits/machines', '/limits/machines/macbook']) {
      const page = pageAt(alone)
      expect(page).not.toBeNull()
      if (!page) continue
      const { to, params } = besideAddress('7', page)
      const beside = to.replace('$id', params.id).replace('$place', 'place' in params ? String(params.place) : '')
      const back = aloneAddress(pageAt(beside) ?? page)
      const place = (back as { params?: { place: string } }).params?.place
      expect(back.to.replace('$place', place ?? '')).toBe(alone)
    }
    expect([pageAt('/chats/7'), pageAt('/work/queued/x'), pageAt('/work'), pageAt('/issues/3')]).toEqual([
      null,
      null,
      null,
      null,
    ])
  })

  test('shares no address key with the chat but `at`, which the chat leaves alone while a room stands', () => {
    for (const [room, { fields }] of Object.entries(BESIDE)) {
      const shared = fields.keys.filter((key) => talkControls.keys.includes(key as never) && key !== 'at')
      expect({ room, shared }).toEqual({ room, shared: [] })
    }
  })
})
