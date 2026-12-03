#!/usr/bin/env bun
/**
 * Where the dev host's CPU goes: test slots, the commands a lead runs outside them, the lead sessions themselves, the
 * factory server and its database, system daemons. Issue 4649: at load 30 to 75 the slots held about 2.5 cores of 31;
 * this is the measure of the rest, and the before and after table of every change that moves it.
 *
 *   bun scripts/host-cpu-split.ts measure [--minutes 60] [--interval 10] [--out <file.ndjson>]
 *   bun scripts/host-cpu-split.ts report <file.ndjson>
 *
 * Each sample is the CPU-time delta of every process between two `ps` snapshots, attributed by its ancestry: under a
 * `factory slot run` it is a slot; under a lead session (claude or opencode with the lead prompt) and outside a slot it is
 * the lead's own command, named by the command; the lead process itself is a session. A process that lived and ended
 * between two snapshots is not seen: the host's total (top) minus the attributed sum is reported as "short-lived".
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'

export type Proc = { pid: number; ppid: number; secs: number; args: string; rssKb?: number }
export type Bucket = { group: string; label: string; lead?: string }

const LEAD_PROMPT = /lead of (?:one )?attempt .*?Issue (\d+)|Factory, Issue (\d+)/s

/** "12:34.56", "1:02:03.45" or "3-01:02:03" to seconds. */
export function cpuSeconds(text: string): number {
  const [days, rest] = text.includes('-') ? text.split('-') : ['0', text]
  return Number(days) * 86400 + (rest ?? '').split(':').reduce((sum, part) => sum * 60 + Number(part), 0)
}

export function parsePs(text: string): Proc[] {
  const procs: Proc[] = []
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/s)
    if (m)
      procs.push({
        pid: Number(m[1]),
        ppid: Number(m[2]),
        rssKb: Number(m[3]),
        secs: cpuSeconds(m[4] ?? ''),
        args: m[5] ?? '',
      })
  }
  return procs
}

/** The label of a command a lead ran outside a slot: the tool, not the shell around it. */
export function commandLabel(args: string): string {
  const words = args.split(/\s+/)
  const exe = (words[0] ?? '').split('/').pop() ?? ''
  const rest = words.slice(1).join(' ')
  if (exe === 'bun' || exe === 'node' || exe === 'bunx' || exe === 'npx') {
    const tool = rest.match(
      /(?:^|[\s/])(tsc|tsgo|tsr|oxlint|oxfmt|vite|vitest|playwright|eslint|lingui|knip|astro|next)\b/,
    )
    if (tool) return tool[1] ?? exe
    if (/\binstall\b|\badd\b/.test(rest) && exe === 'bun') return 'bun install'
    if (/\btest\b/.test(rest) && exe === 'bun') return 'bun test'
    const script = rest.match(/(?:^|\s)(\S+\.(?:ts|js|mjs|cjs))\b/)
    return script ? `${exe} ${(script[1] ?? '').replace(/^.*\/(?=[^/]+\/[^/]+$)/, '')}` : exe
  }
  if (
    /^(Google Chrome|chrome|chromium|headless_shell|chrome-headless-shell)/i.test(exe) ||
    /Chrom/.test(args.slice(0, 200))
  )
    return 'browser'
  if (exe === 'factory') return 'factory cli'
  if (/^(swift-frontend|swiftc|xcodebuild|clang|ld|cc|rustc|cargo)$/.test(exe)) return exe
  return exe || 'other'
}

/** Bucket one process by its ancestry. `chain` runs from the process up to the root. */
export function bucketOf(chain: Proc[]): Bucket {
  const [self] = chain
  if (!self) return { group: 'other', label: 'unknown' }
  const program = self.args.split(/\s/)[0] ?? ''
  const lead = chain.find((p) => /^(claude|.*\/opencode(\.exe)?)(\s|$)/.test(p.args) && LEAD_PROMPT.test(p.args))
  const leadId = lead ? (lead.args.match(LEAD_PROMPT)?.[1] ?? lead.args.match(LEAD_PROMPT)?.[2]) : undefined
  const slotAt = chain.findIndex(
    (p) => /\bslot run\b/.test(p.args) && /\bfactory\b/.test(p.args.split(/\s+/).slice(0, 3).join(' ')),
  )
  if (lead && leadId) {
    if (lead.pid === self.pid)
      return {
        group: 'lead session',
        label: /opencode/.test(program) ? 'opencode' : 'claude',
        lead: leadId,
      }
    if (slotAt < 0 && chain.indexOf(lead) === 1 && /opencode/.test(program))
      return { group: 'lead session', label: 'opencode server', lead: leadId }
    if (slotAt > 0 && slotAt < chain.indexOf(lead))
      return { group: 'test slot', label: commandLabel(self.args), lead: leadId }
    if (slotAt === 0) return { group: 'test slot', label: 'slot client', lead: leadId }
    return { group: 'outside slot', label: commandLabel(self.args), lead: leadId }
  }
  const exe = (self.args.split(/\s+/)[0] ?? '').split('/').pop() ?? ''
  if (/main\.ts/.test(self.args) && /apps\/server/.test(self.args)) return { group: 'factory server', label: 'server' }
  if (self.args.startsWith('postgres')) return { group: 'factory server', label: 'postgres' }
  if (
    /^\/(System|usr\/(libexec|sbin)|sbin)|^\((kernel_task|launchd)/.test(self.args) ||
    self.pid <= 1 ||
    exe === 'kernel_task'
  )
    return { group: 'system', label: exe }
  if (/^claude(\s|$)/.test(self.args) || chain.some((p) => /^claude(\s|$)/.test(p.args)))
    return { group: 'other claude sessions', label: commandLabel(self.args) }
  if (/opencode/.test(self.args)) return { group: 'other claude sessions', label: 'opencode' }
  return { group: 'other', label: commandLabel(self.args) }
}

function snapshot(): Proc[] {
  const out = Bun.spawnSync(['ps', '-wwAo', 'pid=,ppid=,rss=,cputime=,args='], { stdout: 'pipe' })
  return parsePs(out.stdout.toString())
}

/** The host's busy cores over `seconds` (top's second sample is the average over that interval; this call takes that long). */
async function hostBusy(seconds: number): Promise<Sample['host']> {
  const proc = Bun.spawn(
    ['top', '-l', '2', '-s', String(seconds), '-n', '12', '-o', 'cpu', '-stats', 'pid,command,cpu'],
    { stdout: 'pipe' },
  )
  const out = await new Response(proc.stdout).text()
  const line =
    out
      .split('\n')
      .filter((l) => l.startsWith('CPU usage:'))
      .pop() ?? ''
  const [user, sys, idle] = [...line.matchAll(/([\d.]+)%/g)].map((m) => Number(m[1]))
  const ncpu = Number(Bun.spawnSync(['sysctl', '-n', 'hw.ncpu']).stdout.toString())
  // kernel_task is no row of ps; top's last block names its share (percent of one core).
  const last = out.slice(out.lastIndexOf('CPU usage:'))
  const kernel = Number(last.match(/^\s*0\s+kernel_task\s+([\d.]+)/m)?.[1] ?? 0) / 100
  return {
    cores: ((100 - (idle ?? 100)) / 100) * ncpu,
    sys: ((sys ?? 0) / 100) * ncpu,
    user: ((user ?? 0) / 100) * ncpu,
    kernel,
  }
}

type Sample = {
  at: string
  leads: number
  host: { cores: number; sys: number; user: number; kernel: number }
  cores: Record<string, number>
  perLead: Record<string, number>
  /** resident MiB by the same keys, at the sample */
  mem?: Record<string, number>
  /** outside-slot commands that took 0.1 core or more in the sample, to name the culprit */
  outside?: { lead: string; label: string; args: string; cores: number }[]
}

export function diffSample(
  prev: Proc[],
  next: Proc[],
  dtSecs: number,
): Pick<Sample, 'cores' | 'perLead' | 'leads' | 'mem' | 'outside'> {
  const before = new Map(prev.map((p) => [p.pid, p]))
  const byPid = new Map(next.map((p) => [p.pid, p]))
  const cores: Record<string, number> = {}
  const perLead: Record<string, number> = {}
  const mem: Record<string, number> = {}
  const outside: NonNullable<Sample['outside']> = []
  const leads = new Set<string>()
  for (const proc of next) {
    const was = before.get(proc.pid)
    const delta = was && proc.secs >= was.secs ? proc.secs - was.secs : proc.secs
    const chain: Proc[] = []
    for (let p: Proc | undefined = proc; p && chain.length < 40; p = byPid.get(p.ppid)) chain.push(p)
    const bucket = bucketOf(chain)
    if (bucket.lead) leads.add(bucket.lead)
    const key = `${bucket.group}\t${bucket.label}`
    if (proc.rssKb) mem[key] = (mem[key] ?? 0) + proc.rssKb / 1024
    if (delta <= 0) continue
    if (bucket.group === 'outside slot' && delta / dtSecs >= 0.1)
      outside.push({
        lead: bucket.lead ?? '',
        label: bucket.label,
        args: proc.args.replace(/\s+/g, ' ').slice(0, 160),
        cores: delta / dtSecs,
      })
    cores[key] = (cores[key] ?? 0) + delta / dtSecs
    if (bucket.lead) perLead[bucket.lead] = (perLead[bucket.lead] ?? 0) + delta / dtSecs
  }
  return { cores, perLead, mem, outside, leads: leads.size }
}

async function measure(minutes: number, interval: number, out: string): Promise<void> {
  writeFileSync(out, '')
  let prev = snapshot()
  let prevAt = Date.now()
  const stop = Date.now() + minutes * 60_000
  while (Date.now() < stop) {
    const host = await hostBusy(interval)
    const next = snapshot()
    const now = Date.now()
    const sample: Sample = { at: new Date(now).toISOString(), host, ...diffSample(prev, next, (now - prevAt) / 1000) }
    appendFileSync(out, `${JSON.stringify(sample)}\n`)
    prev = next
    prevAt = now
  }
}

/** The commands that took 0.1 core or more outside a slot, by lead and command line, with the samples that saw them. */
function outsideExamples(samples: readonly Sample[]): string[] {
  const seen = new Map<string, { n: number; cores: number }>()
  for (const s of samples)
    for (const o of s.outside ?? []) {
      const key = `${o.lead} | ${o.args}`
      const row = seen.get(key) ?? { n: 0, cores: 0 }
      seen.set(key, { n: row.n + 1, cores: row.cores + o.cores })
    }
  if (seen.size === 0) return []
  return [
    'outside-slot commands over 0.1 core (lead | command line | samples | mean cores while seen)',
    '',
    ...[...seen]
      .sort((a, b) => b[1].cores - a[1].cores)
      .slice(0, 12)
      .map(([k, v]) => `- ${k} | ${v.n} | ${(v.cores / v.n).toFixed(2)}`),
    '',
  ]
}

const median = (values: number[]): number => {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted.length ? (sorted[Math.floor(sorted.length / 2)] ?? 0) : 0
}

export function report(samples: Sample[], minLeads = 0): string {
  const used = samples.filter((s) => s.leads >= minLeads)
  if (!used.length) return 'no samples'
  const n = used.length
  const groups = new Map<string, number>()
  const labels = new Map<string, number>()
  for (const s of used) {
    for (const [key, v] of Object.entries(s.cores)) {
      const [group] = key.split('\t')
      const name = group ?? ''
      groups.set(name, (groups.get(name) ?? 0) + v / n)
      labels.set(key, (labels.get(key) ?? 0) + v / n)
    }
  }
  const hostCores = used.reduce((a, s) => a + s.host.cores, 0) / n
  const kernel = used.reduce((a, s) => a + (s.host.kernel ?? 0), 0) / n
  groups.set('kernel_task', kernel)
  labels.set('kernel_task\tkernel_task', kernel)
  const memGroups = new Map<string, number>()
  const memLabels = new Map<string, number>()
  for (const s of used) {
    for (const [key, v] of Object.entries(s.mem ?? {})) {
      const name = key.split('\t')[0] ?? ''
      memGroups.set(name, (memGroups.get(name) ?? 0) + v / n)
      memLabels.set(key, (memLabels.get(key) ?? 0) + v / n)
    }
  }
  const attributed = [...groups.values()].reduce((a, b) => a + b, 0)
  const leadCounts = used.map((s) => s.leads)
  const perLead = used.flatMap((s) => Object.values(s.perLead))
  const lines = [
    `window ${used[0]?.at} .. ${used[n - 1]?.at}, ${n} samples, leads median ${median(leadCounts)} (max ${Math.max(...leadCounts)})`,
    `host busy ${hostCores.toFixed(1)} cores (system ${(used.reduce((a, s) => a + s.host.sys, 0) / n).toFixed(1)}), attributed ${attributed.toFixed(1)}, short-lived or kernel ${Math.max(0, hostCores - attributed).toFixed(1)}`,
    `per lead: median ${median(perLead).toFixed(2)} cores over its samples`,
    '',
    '| group | cores | share |',
    '|-|-|-|',
    ...[...groups]
      .sort((a, b) => b[1] - a[1])
      .map(([g, v]) => `| ${g} | ${v.toFixed(2)} | ${((v / hostCores) * 100).toFixed(0)} % |`),
    `| short-lived or kernel | ${Math.max(0, hostCores - attributed).toFixed(2)} | ${((Math.max(0, hostCores - attributed) / hostCores) * 100).toFixed(0)} % |`,
    '',
    ...outsideExamples(used),
    '| group | command | cores |',
    '|-|-|-|',
    ...[...labels]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 25)
      .map(([k, v]) => `| ${k.split('\t').join(' | ')} | ${v.toFixed(2)} |`),
  ]
  if (memGroups.size) {
    const gib = (mib: number): string => (mib / 1024).toFixed(2)
    lines.push(
      '',
      'resident memory (GiB, ps rss, mean over the samples)',
      '',
      '| group | GiB |',
      '|-|-|',
      ...[...memGroups].sort((a, b) => b[1] - a[1]).map(([g, v]) => `| ${g} | ${gib(v)} |`),
      '',
      '| group | command | GiB |',
      '|-|-|-|',
      ...[...memLabels]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 15)
        .map(([k, v]) => `| ${k.split('\t').join(' | ')} | ${gib(v)} |`),
    )
  }
  return lines.join('\n')
}

if (import.meta.main) {
  const [verb, ...rest] = process.argv.slice(2)
  const flag = (name: string, fallback: string): string =>
    rest[rest.indexOf(name) + 1] && rest.includes(name) ? (rest[rest.indexOf(name) + 1] ?? fallback) : fallback
  if (verb === 'measure') {
    await measure(
      Number(flag('--minutes', '60')),
      Number(flag('--interval', '10')),
      flag('--out', '/tmp/host-cpu-split.ndjson'),
    )
  } else if (verb === 'report' && rest[0]) {
    const samples = readFileSync(rest[0], 'utf8')
      .trim()
      .split('\n')
      .filter(Boolean)
      .map((l) => JSON.parse(l) as Sample)
    console.log(report(samples, Number(flag('--min-leads', '0'))))
  } else {
    console.error(
      'usage: host-cpu-split.ts measure [--minutes 60] [--interval 10] [--out file] | report <file> [--min-leads N]',
    )
    process.exit(64)
  }
}
