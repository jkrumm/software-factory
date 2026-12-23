/**
 * The host's memory pressure, for admission (NL6, Issues 289 and 290). `memory_pressure` and the free-page share lie
 * (65 % free with swap nearly full), so the reading is the two numbers the dev-host heartbeat grades: the swapout RATE,
 * from the cumulative swapout counter, and swap in use as a share of RAM.
 */
export interface MemoryReading {
  /** swapped-out data in the last 300 s, MiB, by the counter's delta scaled to the window */
  swapoutMbPer300s: number
  /** swap in use as a share of RAM, percent */
  swapUsedPct: number
}

export interface MemoryCeilings {
  swapoutMbPer300s: number
  swapUsedPct: number
}

/** The heartbeat's FAIL line, 2 GiB per 300 s. */
export const DEFAULT_SWAPOUT_CEILING_MB = 2048
/** The heartbeat's FAIL line, 75 % of RAM. Swap does not drain when its cause is gone, so only a leak-sized share counts. */
export const DEFAULT_SWAP_CEILING_PCT = 75

/** A new lead waits while a reading is above either ceiling. Running leads and resumes are never touched. */
export const overMemory = (reading: MemoryReading, ceilings: MemoryCeilings): boolean =>
  reading.swapoutMbPer300s > ceilings.swapoutMbPer300s || reading.swapUsedPct > ceilings.swapUsedPct

export const overLoad = (load: number, ceiling: number): boolean => load > ceiling

/**
 * How many minute samples in a row the load must be over its ceiling before admission pulls back (the tripwire). Measured
 * 2026-11-14 to 16 against the ceiling of 36 on 12 cores: 174 runs over it of one minute, 27 of two, 5 of three, 1 of
 * four, none of five. A peak is expected and costs nothing; five minutes is an overshoot unlike any spike of those days.
 */
export const SUSTAINED_LOAD_SAMPLES = 5
/** The oldest of those samples may be at most this old: a gap in the minute samples is no reading. */
export const SUSTAINED_SPAN_MS = (SUSTAINED_LOAD_SAMPLES + 1) * 60_000

/**
 * A tripped tripwire lets go only when the load has fallen well under the ceiling, not when it dips just below it: the
 * newest `RELEASE_LOAD_SAMPLES` minute samples must all be at most this share of the ceiling. Measured on the 1439 host
 * samples of 2026-11-21/22 against the ceiling of 36: the gate reopened 42 times on a dip to 31–35 and 26 of those were
 * followed within ten minutes by a load over 47 (up to 149), the admitted work arriving as the one-minute load lagged; with
 * a release at 27 for 3 samples it reopened 19 times and 6 bounced.
 */
const LOAD_RELEASE_SHARE = 0.75
const RELEASE_LOAD_SAMPLES = 3
/** The minute samples a caller reads for the tripwire: the trip and its release are replayed over them. */
export const LOAD_TRIP_HISTORY_SAMPLES = 30
/**
 * The reading of the instant counts as the newest minute sample when the newest recorded one is at least this old: a lead
 * admitted just before the host's next minute sample is written read the load of that very minute (issue 8013: 4 samples
 * over the ceiling and the live reading the 5th, 36.3 against 36, admitted a lead the samples a moment later called a
 * sustained overshoot). `gatesPassedFindings` applies the same rule, so the two judge one thing.
 */
export const LIVE_READING_AFTER_MS = 30_000
/** Two samples further apart than this are no run: the replay starts after the gap. */
const HISTORY_GAP_MS = 3 * 60_000

/**
 * The tripwire's verdict: tripped with the newest loads (`held`: the load is back under the ceiling but has not yet fallen
 * to the release line), clear, or unknown (too few fresh samples).
 */
export type LoadTrip = { tripped: true; loads: number[]; held?: true } | { tripped: false } | null

/** Whether the replay of the minute samples (oldest first) ends tripped: five over the ceiling trip it, three at the release line clear it. */
function tripsOver(runOldestFirst: readonly number[], ceiling: number): boolean {
  const release = ceiling * LOAD_RELEASE_SHARE
  let tripped = false
  let over = 0
  let calm = 0
  for (const load of runOldestFirst) {
    if (!tripped) {
      over = load > ceiling ? over + 1 : 0
      if (over >= SUSTAINED_LOAD_SAMPLES) {
        tripped = true
        calm = 0
      }
      continue
    }
    calm = load <= release ? calm + 1 : 0
    if (calm >= RELEASE_LOAD_SAMPLES) {
      tripped = false
      over = 0
    }
  }
  return tripped
}

/**
 * Whether the load has been over the ceiling in each of the newest `SUSTAINED_LOAD_SAMPLES` minute samples (newest
 * first) and still is by the reading now: tripped. A trip then stays (`held`) until the newest `RELEASE_LOAD_SAMPLES`
 * samples are all at `LOAD_RELEASE_SHARE` of the ceiling or under; one reading back under the ceiling does not clear it,
 * since the load of the work a reopened gate admits arrives minutes later. The replay runs over the unbroken run of
 * samples the caller read (`LOAD_TRIP_HISTORY_SAMPLES`); a trip older than that run is not remembered. The reading now counts
 * as the newest sample when the newest recorded one is `LIVE_READING_AFTER_MS` old or more.
 * Null when fewer samples are fresh: the caller falls back to the reading of the instant.
 */
export function loadTrip(
  recorded: readonly { at: Date; load: number | null }[],
  ceiling: number,
  now: Date,
  loadNow: number | null,
): LoadTrip {
  const newestRecorded = recorded[0]
  const samplesNewestFirst =
    loadNow !== null && (!newestRecorded || now.getTime() - newestRecorded.at.getTime() >= LIVE_READING_AFTER_MS)
      ? [{ at: now, load: loadNow }, ...recorded]
      : recorded
  const window = samplesNewestFirst.slice(0, SUSTAINED_LOAD_SAMPLES)
  const oldest = window[window.length - 1]
  if (window.length < SUSTAINED_LOAD_SAMPLES || !oldest || now.getTime() - oldest.at.getTime() > SUSTAINED_SPAN_MS)
    return null
  const loads = window.map((s) => s.load)
  if (loads.some((load) => load === null)) return null
  const newest = (loads as number[]).map((l) => Math.round(l * 10) / 10)
  const over = (loads as number[]).every((load) => load > ceiling) && (loadNow === null || loadNow > ceiling)
  if (over) return { tripped: true, loads: newest }
  const run: number[] = []
  for (const [i, sample] of samplesNewestFirst.entries()) {
    const next = samplesNewestFirst[i + 1]
    if (sample.load === null) break
    run.push(sample.load)
    if (!next || sample.at.getTime() - next.at.getTime() > HISTORY_GAP_MS) break
  }
  return tripsOver(run.reverse(), ceiling) ? { tripped: true, loads: newest, held: true } : { tripped: false }
}

/**
 * Whether a held trip lets one step a minute start (NL91): the load is back at the release line now, and only the calm minutes are
 * still counted. The gate then drains its line one by one instead of all at once when it clears.
 */
export const tripEases = (trip: LoadTrip, loadNow: number | null, ceiling: number): boolean =>
  trip?.tripped === true && trip.held === true && loadNow !== null && loadNow <= ceiling * LOAD_RELEASE_SHARE

/** The tripwire's words: `load over 36 in each of the last 5 minutes (41.2, 38, …)`, or, held, what it waits for. */
export const describeTrip = (trip: { loads: readonly number[]; held?: true }, ceiling: number): string =>
  trip.held
    ? `load was over ${ceiling} and has not yet stayed at ${Math.round(ceiling * LOAD_RELEASE_SHARE)} or under for ${RELEASE_LOAD_SAMPLES} minutes (${trip.loads.join(', ')})`
    : `load over ${ceiling} in each of the last ${trip.loads.length} minutes (${trip.loads.join(', ')})`

/** The load ceiling of the throughput rule, in multiples of the host's cores: no new lead above 3x. */
export const DEFAULT_LOAD_PER_CORE = 3
/** The load ceiling of the throughput rule for a host of `cores` cores. */
export const loadCeilingOf = (cores: number, perCore: number): number => Math.max(1, Math.round(cores * perCore))

/** The reason's numbers: what was read and what the ceilings are. */
export const describeMemory = (reading: MemoryReading, ceilings: MemoryCeilings): string => {
  const read = `swapouts ${reading.swapoutMbPer300s} MiB/300s (ceiling ${ceilings.swapoutMbPer300s}), `
  return `${read}swap ${reading.swapUsedPct}% of RAM (ceiling ${ceilings.swapUsedPct}%)`
}

export const describeLoad = (load: number, ceiling: number): string =>
  `load average ${Math.round(load * 10) / 10} (ceiling ${ceiling})`

/** The span the heartbeat grades swapouts over, and the minute samples that make it up. */
const SUSTAIN_WINDOW_MS = 300_000

/**
 * The swapouts of the last 300 s from the minute samples (each is one minute's delta scaled to 300 s, so five of them
 * average to the window's real total). Swapouts come in bursts (0, 0, 11349, 0), so the reading of one instant admits
 * a lead between bursts while the host thrashes; the window holds the gate shut until five minutes pass quietly.
 * A sample with no figure or older than the window counts as nothing, a missing minute as 0.
 */
export function sustainedSwapoutMb(
  samples: readonly { at: Date; swapoutMbPer300s: number | null }[],
  now: Date,
): number {
  const inWindow = samples.filter(
    (s) => s.swapoutMbPer300s !== null && now.getTime() - s.at.getTime() <= SUSTAIN_WINDOW_MS,
  )
  const sum = inWindow.reduce((total, s) => total + (s.swapoutMbPer300s ?? 0), 0)
  return Math.round(sum / 5)
}

const MIB = 1024 * 1024
const UNITS: Record<string, number> = { K: 1024, M: MIB, G: 1024 * MIB }
const WINDOW_S = 300

const swapField = (swapusage: string, field: 'total' | 'used'): number | null => {
  const match = new RegExp(`${field}\\s*=\\s*([\\d.]+)\\s*([KMG])`).exec(swapusage)
  const unit = match?.[2] ? UNITS[match[2]] : undefined
  return match?.[1] && unit !== undefined ? Math.round(Number(match[1]) * unit) : null
}

/** The swap in use, in bytes, from `vm.swapusage` (`total = 10240.00M  used = 9012.25M  free = …`); null when not understood. */
export const swapUsedBytes = (swapusage: string): number | null => swapField(swapusage, 'used')

/** The swap's size, in bytes, from the same text; null when not understood. */
export const swapTotalBytes = (swapusage: string): number | null => swapField(swapusage, 'total')

/**
 * The shortest span a swapout rate is taken over. The admission reader samples every 30 s, and a rate over 30 s is scaled
 * tenfold to the 300 s the ceiling is in: a 205 MiB burst (one lead starting) read as 2048 and shut the gate for a pass,
 * while the minute samples the heartbeat and the aim judge scale it fivefold and never saw it. Over 7 to 18 December 2026,
 * 407 memory waits of 319 queued minutes were mostly such one-pass blips: judged at the minute samples' grain (a delta
 * over 60 s, or the 5-minute total) about 142 of the 319 minutes stay.
 */
export const MIN_RATE_WINDOW_MS = 60_000

/** One sample of the counters, for the next reading's rate. */
export interface SwapSample {
  swapoutPages: number
  at: number
}

/**
 * The reading from two samples of the cumulative counter: the first has no rate (0), and a counter that fell (a
 * reboot) starts over.
 */
export function memoryReadingOf(input: {
  before: SwapSample | null
  now: SwapSample
  pageSize: number
  ramBytes: number
  swapUsedBytes: number
}): MemoryReading {
  const { before, now } = input
  const seconds = before ? (now.at - before.at) / 1000 : 0
  const rate =
    before && now.swapoutPages >= before.swapoutPages && seconds > 0
      ? (((now.swapoutPages - before.swapoutPages) * input.pageSize) / MIB) * (WINDOW_S / seconds)
      : 0
  return {
    swapoutMbPer300s: Math.round(rate),
    swapUsedPct: Math.round((input.swapUsedBytes / input.ramBytes) * 1000) / 10,
  }
}

/** The boot time in seconds from `kern.boottime` (`{ sec = 1731520000, usec = 1234 } Thu Nov 13 …`); null when not understood. */
export function bootTimeSeconds(boottime: string): number | null {
  const sec = /sec\s*=\s*(\d+)/.exec(boottime)?.[1]
  return sec === undefined ? null : Number(sec)
}
