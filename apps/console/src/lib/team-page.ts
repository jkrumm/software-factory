// The team's lines on the Figures page, as pure functions over `GET /v1/team`. Nothing here fetches or draws.
import type { TeamMemberView, TeamModel } from '@software-factory/contract'
import teamConfig from '../../../../config/team.json'
import { ageShort } from './pulse-page.ts'

/** Above this share of its weekly budget a member's spend is said (the share at which the record warns). */
const BUDGET_SHARE = 0.8

const BUDGETS: Record<string, number | undefined> = teamConfig.weeklyBudgetUsd

export interface TeamRow {
  member: string
  name: string
  /** lit: a shift is running now */
  live: boolean
  /** "In shift", "Stopped" (a pause), "Parked" (its budget is spent), or none */
  state: string | null
  /** the last shift's line after the member's name, its parts set apart by a middle dot */
  line: string
  /** the last shift ended nothing, or there is no line: the text is grey */
  quiet: boolean
  /** when the shift of that line ended, or null with no line */
  ended: string | null
  /** the week's spend, said only past 80 % of the budget */
  budget: string | null
}

const STATE_WORD: Partial<Record<NonNullable<TeamMemberView['state']>, string>> = {
  in_shift: 'In shift',
  paused: 'Paused by you',
  parked: 'Parked',
}

export const nameOf = (member: string): string =>
  member
    .split('-')
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join(' ')

/** A charter's line is "Name - part - part": the name is the row's own, the parts are joined by a middle dot. */
function lineOf(name: string, line: string): string {
  const parts = line.split(' - ')
  if (parts.length > 1 && parts[0]?.trim().toLowerCase() === name.toLowerCase()) parts.shift()
  return parts.join(' · ')
}

function budgetOf(member: string, week: number | null): string | null {
  const budget = BUDGETS[member]
  if (week === null || !budget || week <= budget * BUDGET_SHARE) return null
  return `${Math.round((week / budget) * 100)} % of budget`
}

export function teamRows(model: TeamModel, now: number): TeamRow[] {
  return model.members.map((member) => {
    const name = nameOf(member.member)
    const words = member.lastLine?.line ?? null
    return {
      member: member.member,
      name,
      live: member.state === 'in_shift',
      state: member.state ? (STATE_WORD[member.state] ?? null) : null,
      line: words === null ? 'No shift line yet' : lineOf(name, words),
      quiet: words === null || member.lastLine?.endState === 'nothing',
      ended: member.lastLine ? `ended ${ageShort(member.lastLine.at, now)} ago` : null,
      budget: budgetOf(member.member, member.listDollars.week),
    }
  })
}
