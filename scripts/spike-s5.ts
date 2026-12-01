// Spike S5, never merged: runs the files of spike-s5.files with either launcher and records time and leftovers.
//   factory slot run -- bun scripts/spike-s5.ts timing 5     baseline and shared, alternating
//   factory slot run -- bun scripts/spike-s5.ts leak 20      shared with the leak checks and the marker probe
import { appendFile, mkdir, stat } from 'node:fs/promises'
import { loadavg } from 'node:os'

const OUT = '/tmp/s5-4077'
const files = (await Bun.file('scripts/spike-s5.files').text()).split('\n').filter(Boolean).map((f) => `./${f}`)

const sh = (cmd: string[]) => Bun.spawnSync(cmd).stdout.toString()

/** Postmasters this run started: they inherit SPIKE_RUN. A backend's title replaces its command, so it never matches. */
function postmasters(tag: string): { pid: number; data: string }[] {
  return sh(['ps', '-axwwE', '-o', 'pid=,command='])
    .split('\n')
    .filter((line) => line.includes(`SPIKE_RUN=${tag} `) || line.endsWith(`SPIKE_RUN=${tag}`))
    .flatMap((line) => {
      const match = /^\s*(\d+) \S*postgres -D (\S+)/.exec(line)
      return match ? [{ pid: Number(match[1]), data: String(match[2]) }] : []
    })
}

/** Creator pids of the System V shared memory segments (macOS `ipcs -mp`). */
const segmentCreators = (): number[] =>
  sh(['ipcs', '-mp'])
    .split('\n')
    .filter((line) => line.startsWith('m '))
    .map((line) => Number(line.trim().split(/\s+/).at(-2)))

const alive = (pid: number) => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

async function once(mode: 'baseline' | 'shared', n: number, leak: boolean) {
  const tag = `s5${mode}${leak ? 'leak' : ''}${n}x${process.pid}`
  const log = `${OUT}/${tag}.jsonl`
  const seen = new Map<number, string>()
  let peak = 0
  let sampling = true
  const sampler = (async () => {
    while (sampling) {
      const now = postmasters(tag)
      peak = Math.max(peak, now.length)
      for (const p of now) seen.set(p.pid, p.data)
      await Bun.sleep(200)
    }
  })()
  const segmentsBefore = segmentCreators().length
  const load = loadavg()[0] ?? 0
  const started = performance.now()
  const proc = Bun.spawn(
    ['bun', 'test', '--parallel=4', ...files, ...(leak ? ['./tests/spike-s5/marker.probe.test.ts'] : [])],
    {
      env: {
        ...process.env,
        SPIKE_MODE: mode,
        SPIKE_RUN: tag,
        SPIKE_TAG: tag,
        SPIKE_LOG: log,
        ...(leak ? { SPIKE_LEAK: '1' } : {}),
      },
      stdout: Bun.file(`${OUT}/${tag}.log`),
      stderr: Bun.file(`${OUT}/${tag}.err`),
    },
  )
  const exit = await proc.exited
  const wall = (performance.now() - started) / 1000
  // the shared cluster is stopped by its watcher after the runner is gone: wait for it, at most 30 s
  const gone = performance.now()
  while (performance.now() - gone < 30_000 && [...seen.keys()].some(alive)) await Bun.sleep(100)
  await Bun.sleep(500)
  sampling = false
  await sampler
  const teardown = (performance.now() - gone) / 1000

  const output = await Bun.file(`${OUT}/${tag}.err`).text()
  const roots = new Set([...seen.values()].map((data) => data.replace(/\/data$/, '')))
  let dirsLeft = 0
  for (const root of roots) if (await stat(root).catch(() => null)) dirsLeft++
  const creators = segmentCreators()
  const lines = (await Bun.file(log).exists())
    ? (await Bun.file(log).text()).split('\n').filter(Boolean).map((line) => JSON.parse(line))
    : []
  const checks = lines.filter((l) => l.kind === 'check')
  const result = {
    tag,
    mode,
    leak,
    n,
    exit,
    wall: Number(wall.toFixed(1)),
    pass: Number(/(\d+) pass$/m.exec(output)?.[1] ?? -1),
    fail: Number(/(\d+) fail$/m.exec(output)?.[1] ?? -1),
    failed: output.split('\n').filter((line) => line.startsWith('(fail)')),
    load: Number(load.toFixed(1)),
    peakPostmasters: peak,
    clustersStarted: seen.size,
    postmastersLeft: [...seen.keys()].filter(alive).length + postmasters(tag).length,
    dirsLeft,
    segmentsBefore,
    segmentsAfter: creators.length,
    segmentsOfThisRunLeft: creators.filter((pid) => seen.has(pid)).length,
    teardown: Number(teardown.toFixed(1)),
    checks: checks.length,
    databases: new Set(checks.map((c) => c.name)).size,
    refusedConnects: checks.reduce((sum, c) => sum + c.refused, 0),
    violations: checks.flatMap((c) => c.violations),
    leftover: lines.filter((l) => l.kind === 'leftover').map((l) => l.count),
  }
  await appendFile(`${OUT}/results.jsonl`, `${JSON.stringify(result)}\n`)
  console.log(JSON.stringify(result))
}

await mkdir(OUT, { recursive: true })
// a test slot ends after 30 min: [from] splits a long series over several leases
const [phase, count, from] = process.argv.slice(2)
for (let n = Number(from ?? 1); n <= Number(count); n++) {
  if (phase === 'timing') {
    // alternate which goes first, so drifting host load does not favour one
    for (const mode of n % 2 ? (['baseline', 'shared'] as const) : (['shared', 'baseline'] as const))
      await once(mode, n, false)
  } else await once('shared', n, true)
}
