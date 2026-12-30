import { describe, expect, test } from 'bun:test'
import { chatTime, dotOf } from '../src/lib/chat-rail.ts'
import { chatOfPath, irisRecordUrl, isIPhone } from '../src/lib/iris.ts'

describe('the rail', () => {
  test('a dot is blue for what is his, green while an agent works', () => {
    expect(dotOf({ new: true, state: 'works' })).toBe('new')
    expect(dotOf({ new: false, state: 'asks' })).toBe('new')
    expect(dotOf({ new: false, state: 'works' })).toBe('work')
    expect(dotOf({ new: false, state: 'waits' })).toBeNull()
  })

  test('says now while an agent works, else the time, Yesterday or the day', () => {
    const now = new Date(2026, 11, 27, 12, 0)
    const at = (day: number, hour: number) => ({
      state: 'quiet' as const,
      since: new Date(2026, 11, day, hour).toISOString(),
    })
    expect(chatTime({ ...at(20, 9), state: 'works' }, now)).toBe('now')
    expect(chatTime(at(27, 9), now)).toContain('9')
    expect(chatTime(at(26, 23), now)).toBe('Yesterday')
    expect(chatTime(at(20, 9), now)).toContain('20')
  })
})

describe('the handover to Iris', () => {
  test('is for an iPhone alone and names the open chat', () => {
    expect(isIPhone('Mozilla/5.0 (iPhone; CPU iPhone OS 26_0 like Mac OS X)')).toBeTrue()
    expect(isIPhone('Mozilla/5.0 (Linux; Android 15; Lenovo TB330FU)')).toBeFalse()
    expect(irisRecordUrl(chatOfPath('/chats/12'))).toBe('iris://record?to=factory&chat=12')
    expect(irisRecordUrl(chatOfPath('/chats'))).toBe('iris://record?to=factory')
    // the standing chat is also at a name
    expect(irisRecordUrl(chatOfPath('/chats/talk', 7))).toBe('iris://record?to=factory&chat=7')
    // a room beside a chat leaves that chat open
    expect([
      chatOfPath('/chats/12/queue'),
      chatOfPath('/chats/12/machines/macbook'),
      chatOfPath('/chats/talk/flow', 7),
    ]).toEqual([12, 12, 7])
  })
})
