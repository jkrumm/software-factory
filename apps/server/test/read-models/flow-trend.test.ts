import { expect, test } from 'bun:test'
import { FlowTrendQuery } from '@software-factory/contract'
import { bucketStarts, trendOf } from '../../src/read/flow-trend.ts'

const NOW = new Date('2026-11-07T12:30:00Z')
const at = (hhmm: string, day = '07') => new Date(`2026-11-${day}T${hhmm}:00Z`)

test('buckets sit on UTC hours and days; the last holds now', () => {
  const hours = bucketStarts(NOW, '24h', 'hour')
  expect(hours).toHaveLength(24)
  expect(new Date(hours.at(-1) ?? 0).toISOString()).toBe('2026-11-07T12:00:00.000Z')
  expect(new Date(hours[0] ?? 0).toISOString()).toBe('2026-11-06T13:00:00.000Z')
  expect(bucketStarts(NOW, '7d', 'hour')).toHaveLength(168)
  expect(bucketStarts(NOW, '7d', 'day')).toHaveLength(7)
  expect(new Date(bucketStarts(NOW, '30d', 'day').at(-1) ?? 0).toISOString()).toBe('2026-11-07T00:00:00.000Z')
})

test('peak is the most at any instant, the average is time weighted, between two samples a peak still shows', () => {
  // two Issues work 10:15 to 10:45 inside the 10:00 hour, a third one 10:00 to 11:00
  const intervals = [
    { state: 'working', from: at('10:15'), to: at('10:45') },
    { state: 'working', from: at('10:15'), to: at('10:45') },
    { state: 'working', from: at('10:00'), to: at('11:00') },
  ]
  const trend = trendOf(intervals, { now: NOW, window: '24h', bucket: 'hour' })
  const ten = trend.buckets.find((b) => b.at === '2026-11-07T10:00:00.000Z')
  // 1 for 15 min, 3 for 30 min, 1 for 15 min = 120 Issue-minutes over 60
  expect(ten?.running).toEqual({ peak: 3, avg: 2 })
  // an instant sample at 10:00 or 11:00 sees 1 at most
  expect(trend.buckets.find((b) => b.at === '2026-11-07T11:00:00.000Z')?.running).toEqual({ peak: 0, avg: 0 })
})

test('watching is its own count and settling is not started; consecutive intervals of one count never count twice', () => {
  const intervals = [
    { state: 'working', from: at('08:00'), to: at('09:00') },
    { state: 'watching', from: at('09:00'), to: at('10:00') },
    { state: 'settling', from: at('08:00'), to: at('08:30') },
    { state: 'queued', from: at('08:30'), to: at('09:30') },
    { state: 'closed', from: at('10:00'), to: null },
  ]
  const trend = trendOf(intervals, { now: NOW, window: '24h', bucket: 'hour' })
  const bucket = (hh: string) => trend.buckets.find((b) => b.at === `2026-11-07T${hh}:00:00.000Z`)
  expect(bucket('08')?.running).toEqual({ peak: 1, avg: 1 })
  expect(bucket('09')?.running).toEqual({ peak: 0, avg: 0 })
  expect(bucket('09')?.checking).toEqual({ peak: 1, avg: 1 })
  expect(bucket('10')?.checking).toEqual({ peak: 0, avg: 0 })
  expect(bucket('08')?.notStarted).toEqual({ peak: 1, avg: 1 })
  expect(bucket('09')?.notStarted).toEqual({ peak: 1, avg: 0.5 })
})

test('In work is running and paused together, and an Issue moving from one to the other is counted once', () => {
  const intervals = [
    { state: 'working', from: at('08:00'), to: at('09:00') },
    { state: 'waiting', from: at('09:00'), to: at('10:00') },
    { state: 'working', from: at('08:00'), to: at('08:30') },
    { state: 'watching', from: at('10:00'), to: null },
  ]
  const trend = trendOf(intervals, { now: NOW, window: '24h', bucket: 'hour' })
  const bucket = (hh: string) => trend.buckets.find((b) => b.at === `2026-11-07T${hh}:00:00.000Z`)
  expect(bucket('08')?.inWork).toEqual({ peak: 2, avg: 1.5 })
  expect(bucket('09')?.inWork).toEqual({ peak: 1, avg: 1 })
  expect(bucket('10')?.inWork).toEqual({ peak: 0, avg: 0 })
  // Waiting is the waits alone: not the hour a lead worked, the hour it waited
  expect(bucket('08')?.waiting).toEqual({ peak: 0, avg: 0 })
  expect(bucket('09')?.waiting).toEqual({ peak: 1, avg: 1 })
  expect(bucket('10')?.checking).toEqual({ peak: 1, avg: 1 })
  // with a lead: the turn and the watch, not the wait
  expect(bucket('09')?.withLead).toEqual({ peak: 0, avg: 0 })
  expect(bucket('10')?.withLead).toEqual({ peak: 1, avg: 1 })
})

test('the last bucket covers only the time that has passed; an open interval runs to now', () => {
  const trend = trendOf([{ state: 'waiting', from: at('12:15'), to: null }], {
    now: NOW,
    window: '24h',
    bucket: 'hour',
  })
  // in work 15 of the 30 minutes that have passed in the 12:00 bucket
  expect(trend.buckets.at(-1)?.inWork).toEqual({ peak: 1, avg: 0.5 })
  expect(trend.at).toBe(NOW.toISOString())
})

test('the query: 24h by hour, 7d by hour, 30d by day; 7d by day and 30d by hour are refused', () => {
  expect(FlowTrendQuery.safeParse({}).success).toBe(true)
  expect(FlowTrendQuery.safeParse({ window: '24h', bucket: 'hour' }).success).toBe(true)
  expect(FlowTrendQuery.safeParse({ window: '7d', bucket: 'hour' }).success).toBe(true)
  expect(FlowTrendQuery.safeParse({ window: '30d' }).success).toBe(true)
  expect(FlowTrendQuery.safeParse({ window: '7d' }).success).toBe(true)
  expect(FlowTrendQuery.safeParse({ window: '7d', bucket: 'day' }).success).toBe(false)
  expect(FlowTrendQuery.safeParse({ window: '30d', bucket: 'hour' }).success).toBe(false)
  expect(FlowTrendQuery.safeParse({ window: '24h', bucket: 'day' }).success).toBe(false)
  expect(FlowTrendQuery.safeParse({ window: '90d' }).success).toBe(false)
})

test('20-minute and 3-hour buckets sit on UTC multiples; the finer pairs are accepted', () => {
  const twenty = bucketStarts(NOW, '24h', '20m')
  expect(twenty).toHaveLength(72)
  expect(new Date(twenty.at(-1) ?? 0).toISOString()).toBe('2026-11-07T12:20:00.000Z')
  const three = bucketStarts(NOW, '30d', '3h')
  expect(three).toHaveLength(240)
  expect(new Date(three.at(-1) ?? 0).toISOString()).toBe('2026-11-07T12:00:00.000Z')
  expect(FlowTrendQuery.safeParse({ window: '24h', bucket: '20m' }).success).toBe(true)
  expect(FlowTrendQuery.safeParse({ window: '30d', bucket: '3h' }).success).toBe(true)
  expect(FlowTrendQuery.safeParse({ window: '7d', bucket: '20m' }).success).toBe(false)
  // the Pulse reads a week in 3-hour buckets: 56 of them
  expect(FlowTrendQuery.safeParse({ window: '7d', bucket: '3h' }).success).toBe(true)
  expect(bucketStarts(NOW, '7d', '3h')).toHaveLength(56)
})

test('shipped counts each close inside its bucket and none outside the window', () => {
  const trend = trendOf([], {
    now: NOW,
    window: '24h',
    bucket: '20m',
    closes: [at('12:05'), at('12:25'), at('12:29'), at('10:00'), at('10:00', '05')],
  })
  const bucket = (hhmm: string) => trend.buckets.find((b) => b.at === `2026-11-07T${hhmm}:00.000Z`)
  expect(bucket('12:00')?.shipped).toBe(1)
  expect(bucket('12:20')?.shipped).toBe(2)
  expect(bucket('10:00')?.shipped).toBe(1)
  expect(trend.buckets.reduce((sum, b) => sum + b.shipped, 0)).toBe(4)
})

test('startable is Not started without the Issues of a drained project', () => {
  const intervals = [
    { state: 'queued', from: at('10:00'), to: at('11:00') },
    { state: 'queued', from: at('10:00'), to: at('11:00'), held: true },
    { state: 'working', from: at('10:00'), to: at('11:00') },
  ]
  const ten = trendOf(intervals, { now: NOW, window: '24h', bucket: 'hour' }).buckets.find(
    (b) => b.at === '2026-11-07T10:00:00.000Z',
  )
  expect(ten?.notStarted).toEqual({ peak: 2, avg: 2 })
  expect(ten?.startable).toEqual({ peak: 1, avg: 1 })
})
