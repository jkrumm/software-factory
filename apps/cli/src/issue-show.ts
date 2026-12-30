/**
 * `factory issue show` of several Issues (`1 2 3` or `1,2,3`), and of one in plain, over `GET /v1/issue-set`: one request
 * and the queries of one Issue. One id as JSON keeps the call and the shape of `GET /v1/issues/:id` (`follow`, `land`).
 */
import { ISSUE_SET_MAX, ReadIssueSet } from '@software-factory/contract'
import { issueIdOf } from './body-schema.ts'
import { FactoryError, usage } from './exit.ts'
import { type Invocation, type Io, type Operation, runOperation } from './operation.ts'
import { capPlain, render } from './output.ts'
import { issueSetPlain } from './plain-forms.ts'

const SET: Operation = {
  operationId: 'issue.show-set',
  command: ['issue', 'show'],
  method: 'GET',
  path: '/v1/issue-set',
  summary: 'several Issues at once',
  pathParams: [],
  queryParams: ['ids'],
  queryFlags: [],
  body: false,
  bodyFields: [],
  args: ['ids'],
  responses: { 200: ReadIssueSet },
}

const ISSUE_WORD = /^(?:issue_|#)?[1-9][0-9]*$/

/** The set read as it was printed: `printed` keeps the notices a held line was carried into, which the schema leaves out. */
async function read(ids: readonly string[], io: Io) {
  let out = ''
  await runOperation(
    SET,
    { args: [ids.join(',')], flags: {}, order: [], format: 'json' },
    {
      ...io,
      out: (text) => {
        out += text
      },
    },
  )
  const printed: unknown = JSON.parse(out)
  return { printed, model: ReadIssueSet.parse(printed) }
}

export async function issueShowVerb(op: Operation, invocation: Invocation, io: Io): Promise<void> {
  const words = invocation.args.flatMap((word) => word.split(',')).filter((word) => word !== '')
  const only = words.length === 1 ? words[0] : undefined
  // no id, one as JSON and a word that is no Issue answer as the one-Issue read answers them
  if (words.length === 0 || (only !== undefined && (invocation.format === 'json' || !ISSUE_WORD.test(only)))) {
    return await runOperation(op, { ...invocation, args: words }, io)
  }
  const bad = words.find((word) => !ISSUE_WORD.test(word))
  if (bad !== undefined) throw usage(`issue show: ${bad} is not an Issue (issue_12 or 12)`)
  if (words.length > ISSUE_SET_MAX) throw usage(`issue show takes at most ${ISSUE_SET_MAX} Issues, got ${words.length}`)
  const { printed, model } = await read(
    words.map((word) => issueIdOf(word.replace('#', ''))),
    io,
  )
  const none = model.issues.every((entry) => entry.issue === null)
  // one id that is none keeps the one-Issue read's error line, hint and exit
  if (only !== undefined && none) return await runOperation(op, { ...invocation, args: words }, io)
  const written = issueSetPlain(model)
  const text =
    invocation.format === 'plain' && invocation.flags.all !== true
      ? capPlain(written, { narrow: words.length > 1 ? 'fewer ids' : undefined })
      : written
  io.out(render(invocation.format, io.held ? io.held.into(printed) : printed, text))
  if (none) {
    throw new FactoryError('not_found', `no Issue ${words.join(', ')}`, { details: { status: 404 } })
  }
}
