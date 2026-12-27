import * as z from 'zod'
import { localDay } from '../../kernel/clock.ts'

/**
 * The page trial, as rules (row deep-loop-trial): once a week a fresh lead builds one real page from the npm package and
 * files what the package lacked. Pure: the job of a week, the sheet its lead reads, and when the trials end themselves.
 */

/** This many closed trials in a row that found nothing end the trials. */
export const EMPTY_RUN = 8

/** The repo a trial is filed into, and its Report is published under. */
export const TRIAL_REPO = 'basalt-ui'

const Job = z.object({ id: z.string().min(1), job: z.string().min(1), reference: z.url() })

/** `config/page-trial.json`. An empty `jobs` list turns the trials off. */
const PageTrialConfig = z.strictObject({
  /** the host-local day of week 1 */
  from: z.iso.date(),
  everyDays: z.int().positive(),
  seat: z.strictObject({ tier: z.string().min(1), effort: z.string().min(1) }),
  jobs: z.array(Job),
})
export type PageTrialConfig = z.infer<typeof PageTrialConfig>

export const parsePageTrialConfig = (text: string): PageTrialConfig => PageTrialConfig.parse(JSON.parse(text))

const DAY_MS = 86_400_000

/** The week `now` is in, counted from `from` (week 1); null before it or with no job. */
export function trialWeek(config: PageTrialConfig, now: Date): number | null {
  const days = Math.round((Date.parse(localDay(now)) - Date.parse(config.from)) / DAY_MS)
  return days < 0 || config.jobs.length === 0 ? null : Math.floor(days / config.everyDays) + 1
}

/** A closed trial and what its Report found; null: it published none, or one with no count. */
export interface ClosedTrial {
  week: number
  newGaps: number | null
}

/** The `new gaps: <n>` line of a trial Report; null without one. */
export function newGapsOf(report: string): number | null {
  const found = /^new gaps:\s*(\d+)\b/im.exec(report)?.[1]
  return found === undefined ? null : Number(found)
}

/** Whether the newest `EMPTY_RUN` closed trials all reported no new gap. */
export function trialsOver(closed: readonly ClosedTrial[]): boolean {
  const newest = closed.toSorted((a, b) => b.week - a.week).slice(0, EMPTY_RUN)
  return newest.length === EMPTY_RUN && newest.every((trial) => trial.newGaps === 0)
}

export interface TrialSheet {
  key: string
  title: string
  facts: Record<'why' | 'what' | 'change' | 'acceptance' | 'decided' | 'not', string>
}

/** The trial of week `week`: the job at its place in the list, starting over after the last one. */
export function trialSheet(config: PageTrialConfig, week: number): TrialSheet | null {
  const job = config.jobs[(week - 1) % config.jobs.length]
  if (!job) return null
  const title = `Page trial ${week}: ${job.id}`
  return {
    key: `page-trial:${week}`,
    title,
    facts: {
      why: 'Apps ask for options and nobody looks outside: this trial builds a real page from the package alone and files what it lacked.',
      what: `The page: ${job.job}. The reference: ${job.reference}`,
      change: [
        'No commit to this repo.',
        '1. In a fresh `mktemp -d`, scaffold Vite React TS, add basalt-ui from npm and run `basalt-ui init --profile app` (the local bin).',
        "2. Build the page on invented data from the package and its shipped skills only. Never open the reference, this repo's source or apps/playground while building.",
        '3. Picture your page with `basalt-ui shot`, and the reference too with `--states rest` and no clicks.',
        '4. One fresh subagent compares the two pictures and lists what the package and the page lacked. No score.',
        '5. File at most three signals, one naming the public page where the fix shows: `factory signal file --from agent:basalt-ui --repo basalt-ui --title "<gap>" --text @gap.md`. The text holds why, what, change, acceptance, decided and not as "key: value" lines.',
        '6. Put each picture on the image bucket with `imgcli private <file> --json` and link its url as `![alt](url)`.',
        `7. Write report.md, starting with the two lines \`stand-ins: <n>\` (your own entries in .basalt/record.txt) and \`new gaps: <n>\` (the signals you filed), then both pictures. Publish it: \`factory artifact new --repo ${TRIAL_REPO} --title "${title}" --content @report.md\`.`,
        '8. `factory issue close <your Issue> --outcome done --reason "<n> new gaps, Report published"`.',
      ].join('\n'),
      acceptance: `A Report titled "${title}" starts with its \`stand-ins:\` and \`new gaps:\` lines and shows both pictures; at most three signals are filed to basalt-ui.`,
      decided: `The owner said yes to a weekly page trial. It ends itself after ${EMPTY_RUN} trials in a row with no new gap.`,
      not: "The reference's pictures and code never enter a repository. No charter text for the Basalt Maintainer: file the signals yourself.",
    },
  }
}
