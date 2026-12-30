/**
 * What a lead finds on the mini and must find on every lead host: the list (`config/lead-parity.json`), the script that
 * runs it inside a container started as a lead's, and the judging of what that script printed. Pure; `app/check-room.ts`
 * runs it.
 */
import * as z from 'zod'

const Probe = z.object({
  name: z.string().regex(/^[^\t\n]+$/),
  /** a bash line run in the lead's checkout */
  run: z.string().min(1),
  expect: z.object({ exit: z.number().int().optional(), text: z.string().optional() }).optional(),
  /** what of the relay table, the shims, the image and the bundle this probe stands for */
  covers: z.array(z.string()).optional(),
  /** the mini must also have received this from the container */
  seen: z.enum(['hook']).optional(),
  timeoutS: z.number().int().positive().optional(),
})

export const ParityList = z.object({ probes: z.array(Probe).min(1) })
export type ParityList = z.infer<typeof ParityList>

export interface ProbeResult {
  name: string
  ok: boolean
  /** what it wrote, the last lines; empty when it passed */
  said: string
}

export interface ParityFacts {
  /** the repos that stand in the lead's `~/SourceRoot` */
  refs: readonly string[]
  /** addresses of the host and its containers: none may answer from inside */
  addresses: readonly string[]
}

/** The ports of production and the host that a lead must not reach. */
const PRIVATE_PORTS = [22, 80, 443, 5432, 8123]
const PROBE_TIMEOUT_S = 60
/** The last characters of a probe's output that come back. */
const SAID_CHARS = 600
const LINE = 'probe'

const quoted = (word: string): string => `'${word.replaceAll("'", "'\\''")}'`

/** The entries of the bundle some probe stands for; any other one there is red. */
const bundleEntries = (list: ParityList): string[] =>
  list.probes.flatMap((p) => (p.covers ?? []).flatMap((c) => (c.startsWith('bundle:') ? [c.slice(7)] : [])))

/** Of `names` (relay programs, shims, packages) those no probe covers, as `kind:name`. */
export function uncovered(list: ParityList, kind: string, names: readonly string[]): string[] {
  const covered = new Set(list.probes.flatMap((p) => p.covers ?? []))
  return names.map((name) => `${kind}:${name}`).filter((name) => !covered.has(name))
}

/** One bash script: every probe in turn, each printing one line of its name, exit code and output. */
export function parityScript(list: ParityList, facts: ParityFacts): string {
  return [
    `export PARITY_REFS=${quoted(facts.refs.join(' '))}`,
    `export PARITY_ADDRESSES=${quoted(facts.addresses.join(' '))}`,
    `export PARITY_PORTS=${quoted(PRIVATE_PORTS.join(' '))}`,
    `export PARITY_BUNDLE=${quoted(bundleEntries(list).join(' '))}`,
    'rm -f /tmp/parity-open',
    'bounded=""; command -v timeout >/dev/null && bounded=timeout',
    'probe() {',
    `  out=$($bounded \${bounded:+"$3"} bash -c "$2" 2>&1 </dev/null); code=$?`,
    `  printf '${LINE}\\t%s\\t%s\\t%s\\n' "$1" "$code" "$(printf %s "$out" | tail -c ${SAID_CHARS} | base64 | tr -d '\\n')"`,
    '}',
    ...list.probes.map((p) => `probe ${quoted(p.name)} ${quoted(p.run)} ${p.timeoutS ?? PROBE_TIMEOUT_S}`),
  ].join('\n')
}

const decoded = (base64: string): string => {
  try {
    return new TextDecoder().decode(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0))).trim()
  } catch {
    return ''
  }
}

/** One result per probe of the list; a probe with no line in the output did not run, which is red. */
export function judge(list: ParityList, output: string, seen: ReadonlySet<string>): ProbeResult[] {
  const lines = new Map<string, { exit: number; said: string }>()
  for (const line of output.split('\n')) {
    const [word, name, exit, said = ''] = line.split('\t')
    if (word === LINE && name !== undefined) lines.set(name, { exit: Number(exit), said: decoded(said) })
  }
  return list.probes.map(({ name, expect, seen: wanted }) => {
    const got = lines.get(name)
    if (!got) return { name, ok: false, said: 'did not run' }
    const wantExit = expect?.exit ?? 0
    const why =
      got.exit !== wantExit
        ? got.said || `exit ${got.exit}, not ${wantExit}`
        : expect?.text !== undefined && !got.said.includes(expect.text)
          ? got.said || `no ${expect.text}`
          : wanted !== undefined && !seen.has(wanted)
            ? 'the mini got nothing of it'
            : null
    return { name, ok: why === null, said: why ?? '' }
  })
}

/** The first red probe in one line; null: all ok. */
export const firstFailure = (results: readonly ProbeResult[]): string | null => {
  const red = results.find((r) => !r.ok)
  return red ? `${red.name}: ${red.said.split('\n').at(-1)?.slice(0, 200) ?? ''}` : null
}
