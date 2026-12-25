import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { LoopList, LoopRunReply } from '@software-factory/contract'
import { admitted, block, fileIssue, tick } from '../flow.ts'
import { refoldRows } from '../harness.ts'
import { type Lab } from '../planning/lab.ts'

/** A call the fake agw saw: the workflow, and the input it was given. */
export interface AgwCall {
  workflow: string
  args: string[]
  input: Record<string, unknown>
}

export const callsOf = async (lab: Lab, workflow: string): Promise<AgwCall[]> => {
  const lines = (await readFile(join(lab.world.bin, 'calls.jsonl'), 'utf8')).split('\n').filter(Boolean)
  return lines
    .map((line) => JSON.parse(line) as { tool: string; args: string[]; stdin?: string })
    .filter((call) => call.args[0] === workflow)
    .map((call) => ({ workflow, args: call.args, input: JSON.parse(call.stdin ?? '{}') as Record<string, unknown> }))
}

export const state = async (
  lab: Lab,
  issue: string,
): Promise<{ state: string; wait: string | null; version: number }> => {
  const [row] = await lab.world.db.sql`SELECT state, wait_reason, version FROM factory.issues WHERE id = ${issue}`
  return {
    state: row.state as string,
    wait: (row.wait_reason as string | null) ?? null,
    version: row.version as number,
  }
}

/** The kinds and actors of an Issue's applied events, oldest first. */
export const eventsOf = async (lab: Lab, issue: string): Promise<{ kind: string; actor: string }[]> => {
  const rows = await lab.world.db
    .sql`SELECT kind, actor FROM factory.issue_events WHERE issue_id = ${issue} AND result = 'applied' ORDER BY version`
  return rows.map((row: { kind: string; actor: string }) => ({ kind: row.kind, actor: row.actor }))
}

/** An Issue with its lead working on attempt 1: filed, settled, admitted and started the way the factory does it. */
export async function working(lab: Lab, repo: string, title: string, checkpoint?: 'spec' | 'gate'): Promise<string> {
  const issue = await fileIssue(lab, { repo, title, ...(checkpoint ? { checkpoint } : {}) })
  await admitted(lab, issue)
  await tick(lab)
  return issue
}

/** The lead reports it is blocked: a stall the steward's rules cannot read. */
export async function blocked(lab: Lab, repo: string, title: string, detail: string): Promise<string> {
  const issue = await working(lab, repo, title)
  await block(lab, issue, detail)
  return issue
}

export const runLoop = async (lab: Lab, name: string) => {
  const result = await lab.cli(['loop', 'run', name])
  if (result.code !== 0) throw new Error(`loop run ${name} exited ${result.code}: ${result.err}${result.out}`)
  return LoopRunReply.parse(result.json)
}

export const loops = async (lab: Lab) => {
  const result = await lab.cli(['loop', 'list'])
  if (result.code !== 0) throw new Error(`loop list exited ${result.code}: ${result.err}`)
  return LoopList.parse(result.json).loops
}

/** Replaces a fake's script file; the fake reads it at every call. */
export const script = (path: string, entries: unknown[]) => writeFile(path, JSON.stringify(entries))

const SEEDED_BASE: Record<string, number> = {
  friction: 900_100,
  hygiene: 900_200,
  selfwatch: 900_300,
  throughput: 900_400,
}

/**
 * The finders a scenario files for, each with an Issue closed done long ago: a new finder files one Issue at a time, and the
 * scenarios file several of one kind. The seeds sit in the repo `seed`, so no count of a scenario's repos moves.
 */
export async function establishFinders(
  lab: Lab,
  loop: 'friction' | 'hygiene' | 'selfwatch' | 'throughput',
  classes: readonly string[],
): Promise<void> {
  const sql = lab.world.db.sql
  const long = new Date('2020-01-01T00:00:00Z')
  for (const [i, name] of classes.entries()) {
    const n = (SEEDED_BASE[loop] ?? 900_000) + i
    const id = `issue_${n}`
    await sql`INSERT INTO factory.issues (id, repo, state, outcome, version) VALUES (${id}, 'seed', 'closed', 'done', 2)`
    await sql`INSERT INTO factory.issue_events (id, issue_id, key, kind, payload, actor, at, result, version, to_state)
      VALUES (${`ev_est_f_${n}`}, ${id}, ${`k_est_f_${n}`}, 'filed', '{}'::jsonb, 'factory', ${long}, 'applied', 1, 'settling'),
        (${`ev_est_c_${n}`}, ${id}, ${`k_est_c_${n}`}, 'closed', '{}'::jsonb, 'factory', ${long}, 'applied', 2, 'closed')`
    await sql`INSERT INTO factory.loop_findings (issue_id, loop, repo, class, key, verdict, cleared_at)
      VALUES (${id}, ${loop}, 'seed', ${name}, ${`${name}:established`}, 'moved', ${long})`
  }
}

/** The time of a timed wait passes: the date the Issue's last event filed becomes a past one. No sleep waits it out. */
export const expireWait = async (lab: Lab, issue: string): Promise<void> => {
  await lab.world.db.sql`UPDATE factory.issue_events SET wait = jsonb_set(wait, '{until}', '"2020-01-01T00:00:00.000Z"')
    WHERE issue_id = ${issue} AND version = (SELECT version FROM factory.issues WHERE id = ${issue})`
  await refoldRows(lab.world.db.sql)
}
