/**
 * The `factory` of `host-drill.test.ts`: the verbs the drill calls, answering as a factory would for the file the drill
 * puts down (a cut) and the one its `docker rm` leaves (killed).
 */
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const home = process.env.HOME as string
const at = (name: string) => join(home, name)
const [noun, verb, id] = process.argv.slice(2)
const flag = (name: string) => process.argv[process.argv.indexOf(`--${name}`) + 1] as string
const say = (value: unknown) => console.log(JSON.stringify(value))

interface Issue {
  number: number
  key: string
  content: string
  moved: boolean
  wasCut: boolean
  closed: boolean
}
const file = at('issue.json')
const read = (): Issue | null => (existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as Issue) : null)
const write = (issue: Issue) => writeFileSync(file, JSON.stringify(issue))
const cut = () => existsSync(at('.software-factory/data/drill/cut-box'))
const repo = at('src/factory-gameday')

function git(args: string[], input?: string): string {
  const done = Bun.spawnSync(['git', '-C', repo, ...args], {
    env: { ...process.env, GIT_INDEX_FILE: at('index') },
    ...(input === undefined ? {} : { stdin: Buffer.from(input) }),
  })
  if (done.exitCode !== 0) throw new Error(done.stderr.toString())
  return done.stdout.toString().trim()
}

/** One commit on master's tip that holds the lead's file. */
function commitWith(issue: Issue, message: string): string {
  const blob = git(['hash-object', '-w', '--stdin'], issue.content)
  git(['read-tree', 'master'])
  git(['update-index', '--add', '--cacheinfo', `100644,${blob},out/${issue.key}.txt`])
  return git(['commit-tree', git(['write-tree']), '-p', 'master', '-m', message])
}

function close(issue: Issue) {
  git(['push', '-q', 'origin', `${commitWith(issue, 'land')}:refs/heads/master`])
  issue.closed = true
}

if (noun === 'read') {
  const issue = read()
  const others = JSON.parse(readFileSync(at('others.json'), 'utf8')) as string[]
  const own = issue && !issue.closed && !issue.moved ? [`issue_${issue.number}`] : []
  const link = { up: !cut() }
  say({
    machines: [{ name: 'box', leads: { atMost: 2, projects: ['factory-gameday'], issues: [...others, ...own], link } }],
  })
} else if (noun === 'project') {
  say(verb === 'show' ? { source: 'file', work: false } : {})
} else if (verb === 'new') {
  const number = 9001 + readdirSync(home).filter((name) => name.startsWith('filed-')).length
  writeFileSync(at(`filed-${number}`), '')
  const key = flag('key')
  const issue = { number, key, content: `MARK-${key}-1\n`, moved: false, wasCut: false, closed: false }
  git(['update-ref', `refs/factory/saves/${number}-1`, commitWith(issue, 'save')])
  write(issue)
  say({ issue: `issue_${number}` })
} else if (verb === 'show') {
  const issue = read()
  if (!issue || `${issue.number}` !== id) throw new Error(`no Issue ${id}`)
  // the long cut is the one the card is read under; the short one ends with no look at it
  if (cut()) issue.moved = issue.wasCut = true
  const long = issue.number === 9002
  const restored = issue.number === 9001 && !cut() && existsSync(at('.software-factory/data/drill'))
  if (!issue.closed && ((long && issue.wasCut) || restored || existsSync(at('killed')))) {
    // the first look finds the lead at work, before any break
    if (existsSync(at(`seen-${issue.number}`))) close(issue)
  }
  writeFileSync(at(`seen-${issue.number}`), '')
  write(issue)
  const lead = (attempt: number, terminal: string) => ({
    id: `lead-${issue.number}-${attempt}`,
    role: 'lead',
    terminal: { id: terminal },
  })
  const moved = long && issue.moved
  say({
    state: issue.closed ? 'closed' : 'working',
    outcome: issue.closed ? 'done' : null,
    sessions: [lead(1, 'box/t1'), ...(moved ? [lead(2, 't2')] : [])],
    timeline: moved ? [{ kind: 'moved_host' }] : [],
  })
} else if (verb === 'cancel') {
  say({})
} else {
  throw new Error(`not stubbed: ${noun} ${verb}`)
}
