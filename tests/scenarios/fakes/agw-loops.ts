import { appendFileSync, readFileSync } from 'node:fs'
import { done } from './agw-envelope.ts'

interface Scripted {
  /** a phrase of the title or detail, case-insensitive */
  match: string
  answer: unknown
  /** the workflow fails (exit 1) instead of answering */
  fail?: boolean
}

const scriptOf = (env: string): Scripted[] => {
  const path = process.env[env]
  return path ? (JSON.parse(readFileSync(path, 'utf8')) as Scripted[]) : []
}

/**
 * `agw factory-steward`, `agw factory-triage`, `agw factory-queue`, `agw factory-plan`, `agw factory-hygiene`, `agw factory-screen`, `agw factory-errand` (passes unless `FACTORY_FAKE_ERRAND_SCRIPT` says otherwise), input on stdin. A scenario scripts them with JSON files
 * (`FACTORY_FAKE_STEWARD_SCRIPT`, `FACTORY_FAKE_TRIAGE_SCRIPT`, `FACTORY_FAKE_QUEUE_SCRIPT`, `FACTORY_FAKE_PLAN_SCRIPT`, `FACTORY_FAKE_HYGIENE_SCRIPT`, `FACTORY_FAKE_SCREEN_SCRIPT`): `[{ "match": "<phrase>", "answer": {…} }]`, the phrase read
 * from the Issue's title, the stall's detail or the signal's words. Nothing scripted answers "I cannot tell" (steward `none`,
 * triage the empty answer). Every call is logged with its stdin.
 */
export async function loopsFake(args: string[]): Promise<number> {
  const stdin = await Bun.stdin.text()
  const log = process.env.FACTORY_FAKE_LOG
  if (log) appendFileSync(log, `${JSON.stringify({ tool: 'agw', args, stdin })}\n`)
  const input = JSON.parse(stdin) as Record<string, unknown>
  // a slow model: every one of these calls answers this much later
  const delayMs = Number(process.env.FACTORY_FAKE_AGW_DELAY_MS ?? 0)
  if (delayMs > 0) await Bun.sleep(delayMs)
  // The phrase is read from the request's own words, never from its case file: the case carries the other open Issues of
  // the repo, and a phrase of one of them would answer for the wrong Issue.
  const { case: _case, ...own } = input
  const words = JSON.stringify(own).toLowerCase()

  if (args[0] === 'factory-steward') {
    const scripted = scriptOf('FACTORY_FAKE_STEWARD_SCRIPT').find((entry) => words.includes(entry.match.toLowerCase()))
    if (scripted?.fail) {
      process.stderr.write('fake agw: factory-steward scripted to fail\n')
      return 1
    }
    return done(
      'factory-steward',
      args,
      scripted?.answer ?? { action: 'none', note: '', reason: 'nothing scripted', decision: null },
    )
  }
  if (args[0] === 'factory-queue') {
    const scripted = scriptOf('FACTORY_FAKE_QUEUE_SCRIPT').find((entry) => words.includes(entry.match.toLowerCase()))
    if (scripted?.fail) {
      process.stderr.write('fake agw: factory-queue scripted to fail\n')
      return 1
    }
    return done('factory-queue', args, scripted?.answer ?? { edges: [], order: [], reason: 'nothing scripted' })
  }
  if (args[0] === 'factory-plan') {
    const scripted = scriptOf('FACTORY_FAKE_PLAN_SCRIPT').find((entry) => words.includes(entry.match.toLowerCase()))
    if (scripted?.fail) {
      process.stderr.write('fake agw: factory-plan scripted to fail\n')
      return 1
    }
    return done('factory-plan', args, scripted?.answer ?? { ops: [], reason: 'nothing scripted', removed: [] })
  }
  if (args[0] === 'factory-screen') {
    const scripted = scriptOf('FACTORY_FAKE_SCREEN_SCRIPT').find((entry) => words.includes(entry.match.toLowerCase()))
    if (scripted?.fail) {
      process.stderr.write('fake agw: unknown command factory-screen\n')
      return 1
    }
    return done(
      'factory-screen',
      args,
      scripted?.answer ?? {
        verdict: 'leave',
        reason: 'nothing scripted',
        repo: null,
        duplicateOf: null,
        recommendation: null,
      },
    )
  }
  if (args[0] === 'factory-errand') {
    const scripted = scriptOf('FACTORY_FAKE_ERRAND_SCRIPT').find((entry) => words.includes(entry.match.toLowerCase()))
    if (scripted?.fail) {
      process.stderr.write('fake agw: factory-errand scripted to fail\n')
      return 1
    }
    return done(
      'factory-errand',
      args,
      scripted?.answer ?? { verdict: 'pass', reason: 'nothing scripted: it needs a person' },
    )
  }
  if (args[0] === 'factory-hygiene') {
    const scripted = scriptOf('FACTORY_FAKE_HYGIENE_SCRIPT').find((entry) => words.includes(entry.match.toLowerCase()))
    if (scripted?.fail) {
      process.stderr.write('fake agw: factory-hygiene scripted to fail\n')
      return 1
    }
    return done('factory-hygiene', args, scripted?.answer ?? { findings: [], read: 0, reason: 'nothing scripted' })
  }
  const scripted = scriptOf('FACTORY_FAKE_TRIAGE_SCRIPT').find((entry) => words.includes(entry.match.toLowerCase()))
  if (scripted?.fail) {
    process.stderr.write('fake agw: factory-triage scripted to fail\n')
    return 1
  }
  return done(
    'factory-triage',
    args,
    scripted?.answer ?? { amend: null, after: [], kind: null, size: null, reason: 'nothing scripted' },
  )
}
