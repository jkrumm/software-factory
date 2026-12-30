import { existsSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { parseArgs } from 'node:util'
import { sendPatient } from '@software-factory/client'
import { RetroModel } from '@software-factory/contract'
import { authHint, credentialOf } from './credentials.ts'
import { endpointName, endpointOf } from './endpoint.ts'
import { EXIT, FactoryError, kindForStatus, usage } from './exit.ts'
import { sayInPassing } from './held.ts'
import { type Io, LONG_OPERATION_TIMEOUT_MS } from './operation.ts'
import { capPlain, type Format, PLAIN_LIMIT, plain, render } from './output.ts'
import { restartPatience } from './restart-wait.ts'
import { type CliReport, cliPlain } from './retro-cli.ts'
import { type SittingsFile, writeSittings } from './retro-sittings.ts'
import { type TranscriptReport, transcriptPass } from './retro-transcripts.ts'

const USAGE = 'usage: retro [--days <1-90>] [--digests <dir>] [--no-transcripts] [--format json|plain] [--all]'

export interface RetroBundle extends RetroModel {
  transcripts:
    | (Omit<TranscriptReport, 'cli'> & {
        read: boolean
        withoutTranscript: number
        digests: { issue: string; file: string }[]
      })
    | null
  /** every `factory <noun> <verb>` the leads ran, counted from their tool calls; null when the transcripts were skipped */
  cli: CliReport | null
  /** what the owner typed in his own sittings, one file per project; empty without `--digests` or `transcripts` */
  sittings: SittingsFile[]
}

/** The Issues of every sample: the ones whose transcripts are worth a digest. */
export const sampledIssues = (samples: RetroModel['samples']): string[] => [
  ...new Set(Object.values(samples).flatMap((list) => list.map((sample) => sample.issue))),
]

/**
 * The server's retro model (the database half) plus the transcript pass (the files half) as one bundle. A session whose
 * hook reported no transcript is counted, never guessed at. No model is called: every figure is a count over the data.
 */
export function bundleOf(
  model: RetroModel,
  options: { transcripts: boolean; digestDir?: string; home?: string },
): RetroBundle {
  if (!options.transcripts) return { ...model, transcripts: null, cli: null, sittings: [] }
  const sittings = options.digestDir
    ? writeSittings({
        home: options.home || homedir(),
        checkouts: model.checkouts,
        window: model.window,
        digestDir: options.digestDir,
      })
    : []
  const sessions = model.sessions.flatMap((s) =>
    s.transcriptPath === null ? [] : [{ ...s, transcriptPath: s.transcriptPath }],
  )
  const digestIssues = sampledIssues(model.samples)
  // a digest is appended per attempt, so a second run into the same directory would double it
  if (options.digestDir)
    for (const issue of digestIssues) rmSync(join(options.digestDir, `${issue}.txt`), { force: true })
  const { cli, ...report } = transcriptPass(sessions, { digestDir: options.digestDir, digestIssues })
  const digests = options.digestDir
    ? digestIssues.flatMap((issue) => {
        const file = join(options.digestDir ?? '', `${issue}.txt`)
        return existsSync(file) ? [{ issue, file }] : []
      })
    : []
  return {
    ...model,
    transcripts: { ...report, read: true, withoutTranscript: model.sessions.length - sessions.length, digests },
    cli,
    sittings,
  }
}

/** The plain form: the CLI figures and the ten costliest refusals first, then every other leaf of the bundle. */
export const retroPlain = (bundle: RetroBundle): string => {
  const { cli, ...rest } = bundle
  return [cli ? cliPlain(cli) : '', plain(rest)].filter(Boolean).join('\n')
}

/** The room the cap's narrowing line takes, so the whole plain answer stays under PLAIN_LIMIT. */
const NARROW_LINE_BYTES = 120

/** The plain answer as printed: cut at the plain cap unless `--all` lifts it. JSON is never cut. */
export const retroPlainText = (bundle: RetroBundle, all: boolean): string => {
  const text = retroPlain(bundle)
  if (all) return text
  const narrow = bundle.transcripts === null ? '--days <n>' : '--no-transcripts'
  return capPlain(text, { limit: PLAIN_LIMIT - NARROW_LINE_BYTES, narrow })
}

/** `factory retro [--days n] [--digests dir]`: everything the weekly retro reads, as one JSON document. */
export async function retroVerb(argv: readonly string[], io: Io): Promise<number> {
  let parsed: ReturnType<typeof parseRetro>
  try {
    parsed = parseRetro(argv)
  } catch (error) {
    throw usage(`retro: ${error instanceof Error ? error.message : String(error)}`, USAGE)
  }
  const { values, positionals } = parsed
  if (values.help) {
    io.out(
      `${USAGE}\n\nThe weekly retro's bundle: GET /v1/retro (KPIs with history, friction, sessions, samples, the ledger of earlier retro signals) plus a pass over every lead transcript of the window (tool calls by category, the model's thinking and idle seconds, idle gaps, make check runs; cli: calls, help reads, refusals, notices and result bytes per factory verb, three figures on top, the ten costliest refusals in --format plain). --digests <dir> writes one text digest per sampled Issue and, per project that is not work, what the owner typed in its checkout (this host's sessions only). --no-transcripts skips the pass. The bundle's toolErrors come from the usage side and survive --no-transcripts. No model is called.\n`,
    )
    return EXIT.ok
  }
  if (positionals.length) throw usage(`retro takes no argument, got: ${positionals.join(' ')}`, USAGE)
  const format: Format = values.format === undefined ? 'json' : (values.format as Format)
  if (format !== 'json' && format !== 'plain') throw usage(`--format must be json or plain, got: ${values.format}`)
  const days = values.days === undefined ? 7 : Number(values.days)
  if (!Number.isInteger(days) || days < 1 || days > 90) throw usage('--days must be a whole number from 1 to 90', USAGE)

  const endpoint = endpointOf(io.env)
  const credential = await credentialOf(io.env)
  const answer = await sendPatient(
    {
      ...endpoint,
      method: 'GET',
      path: '/v1/retro',
      query: { days: String(days) },
      token: credential.token,
      timeoutMs: LONG_OPERATION_TIMEOUT_MS,
    },
    restartPatience(io.env, (text) => sayInPassing(io, text)),
  )
  if (!answer.reached) {
    throw new FactoryError('network', `server unreachable at ${endpointName(endpoint)}: ${answer.reason}`, {
      hint: 'is the server up? make verify checks the deployment',
    })
  }
  if (answer.status !== 200) {
    throw new FactoryError(kindForStatus(answer.status), `/v1/retro answered ${answer.status}`, {
      ...(answer.status === 401 ? { hint: authHint(credential.failure) } : {}),
      details: { status: answer.status },
    })
  }
  const model = RetroModel.safeParse(answer.json)
  if (!model.success) {
    throw new FactoryError(
      'contract_mismatch',
      `/v1/retro did not answer the shape this CLI expects: ${model.error.issues[0]?.message ?? 'unparseable body'}`,
      {
        hint: 'the server and the CLI are from different releases',
      },
    )
  }
  const bundle = bundleOf(model.data, {
    transcripts: values['no-transcripts'] !== true,
    digestDir: values.digests,
    home: io.env.HOME,
  })
  io.out(render(format, bundle, retroPlainText(bundle, values.all === true)))
  return EXIT.ok
}

export function parseRetro(argv: readonly string[]) {
  return parseArgs({
    args: [...argv],
    options: {
      all: { type: 'boolean' },
      days: { type: 'string' },
      digests: { type: 'string' },
      'no-transcripts': { type: 'boolean' },
      format: { type: 'string' },
      help: { type: 'boolean', short: 'h' },
    },
    allowPositionals: true,
    strict: true,
  })
}
