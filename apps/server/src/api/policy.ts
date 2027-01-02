import type { MemberName } from '../kernel/events.ts'

/**
 * Who may call which route: the one table `auth.ts` checks every request against.
 *
 * **Tokens.** A caller is resolved from `Authorization: Bearer <token>` and nothing else. `FACTORY_TOKEN` is the owner's
 * and is required; `FACTORY_AGENT_TOKEN` (a lead's session), `FACTORY_DOOR_TOKEN` (the alert door),
 * `FACTORY_SIGNAL_TOKEN` (Hermes' filing), `FACTORY_ORCHESTRATOR_TOKEN` (the owner's delegate agent), `FACTORY_HERMES_TOKEN` (Hermes with the owner's verbs), `FACTORY_IRIS_CALLER_TOKEN` (the Iris server) and `FACTORY_READ_TOKEN` are optional, and a caller whose token is not set does not exist. Every token is at least 16
 * characters and all are different (`settings.ts`). A member of a team (`MEMBER_NAMES`) has a token derived, not stored:
 * the hex of HMAC-SHA256 keyed by `FACTORY_TOKEN` over `member:<name>` (`kernel/member-token.ts`); it resolves to the
 * caller `member`, and `memberOf` names which one. A token derived for a name that is no member is no caller. A lead's own
 * token, `<key>.<hex>` for its terminal key `lead-<issue>-<attempt>`, is derived the same way over `lead:<key>` and resolves
 * to the caller `agent` (which therefore exists without `FACTORY_AGENT_TOKEN`): the same rows, with the lead named on the request's span. A token is
 * compared in constant time. The agent behind a product's conversation is the caller `thread`: its token is derived the same
 * way (`kernel/thread-token.ts`) from the number of a chat, and `threadOf` gives the number. It is on every
 * `GET` row a member is on bar `GET /v1/packet/:member`, with a member's view, and on the take, say, landed, notes and name
 * of its chat; those refuse it another chat (403). The hook socket is not here: its mode (0600) is its credential.
 *
 * The caller `console` is the Console listener itself (`console.ts`): its token is made at each start of the server, held in
 * memory only, never configured or logged. It is on every `GET` row under `/v1`, on the writes the listener forwards and on
 * `GET /capacity`, which a view reads in process.
 *
 * **Fail closed.** A route with no entry is 403 `forbidden` for everyone, so a new route stays shut until it has a row
 * below. No token, or an unknown one, is 401 `unauthorized`; a known caller the row does not list is 403 `forbidden`.
 * The first row that matches wins, so a narrower row goes before a wider one.
 *
 * **A lead on another machine** (`remote_lead`) has no token: the unix socket its call arrives on names its attempt
 * (`remote-lead.ts`). It is no `CALLERS` member, so no TCP token maps to it: `REMOTE_LEAD` below is its own allow list,
 * each row naming what of the lead's own the call must be about. Its handlers see the caller `agent`.
 *
 * **The classes** (the owner is on every row but `public`; the orchestrator is on every row the owner is, bar the `PERSON` rows;
 * `console` is beside them as said above):
 * - collab: the team's verbs. Members and planning sessions share one record, so a member (the `member` caller) writes
 *   beside the owner and his delegate (a planning session on the orchestrator token calls them as itself): `issue new`,
 *   amend, seat, prio, cancel (a member's of an Issue a plan row filed only with `shippedElsewhere`: the use case refuses
 *   the rest, 403 naming the row; `--cascade` is refused to a member), `plan after|unafter`, `issue link|unlink|supersede`, an Errand's turn-back. It also has a lead's note (never with a
 *   wake: 403), session note, Report (`artifact new`), signal filing, an Errand's done (only as the orchestrator's
 *   evidence case: `done` with `confirmedBy`), every read-class GET and every GET a lead reads. Withheld from it, because
 *   they harm when agents race: the wake of a lead, the queue switch and drain (`PUT /queue`, `PUT /queue/prio`), capacity
 *   writes, a loop's run, pause, reopen, a Decision's answer, a verdict and every approval. A row's `members` narrows it to
 *   named members; none is narrowed (the owner's rule for the team is collaboration). A member is recorded as
 *   `team:<name>` (`collabActorOf`), never as the owner.
 * - team record: `POST /v1/team/log|refer|take|decline|note|pause` are collab rows and `/v1/team/resume` is owner and orchestrator.
 *   A pause (`team pause`) makes `auth.ts` refuse the paused member's token, or every member's for `all`, with 403 `paused` on every
 *   route; the owner's and the orchestrator's tokens are never refused.
 * - chats and Hermes: every write under `/v1/threads` passes Hermes beside the callers named here (his read mark and pins too), bar `take`: it consumes the messages the chat's agent is to read. What differs is whose words it stores: his sentences as the factory cut them from the memo it names, or its own as `host`.
 * - chat model: `PUT /v1/threads/:thread/seat` passes the owner, the orchestrator, the Console and the chat's agent; `probe-seat` is a lead's, on a probe chat alone.
 * - chat moves: `POST /v1/threads/:thread/end|reopen|split|join|undo|move|pass|name` pass the owner, the orchestrator, the Console and
 *   the chat's own agent (held to its chat in the handler). The Console also writes the page (`PUT .../notes`, as the
 *   owner's) and takes a rhythm away (`POST .../rhythm` with `off`; its handler refuses it a new one).
 * - thread: `POST /v1/threads/:thread/take|say|show|landed|rhythm` and `PUT .../notes`, the agent's receipt, its own words, a plan it
 *   landed and its page; the owner and the orchestrator are on them like on every row. What they say there is stored as the
 *   agent's (the page as its writer's); `landed` refuses them in its handler.
 * - public: `GET /health`, the only route without a token.
 * - read: `GET /v1/*`, for owner, agent and read, except `GET /v1/products` and `/v1/products/:key` (chats, matters and documents), `GET /v1/yours`, `GET /v1/settled`, `GET /v1/errands` and `GET /v1/errands/:id` (a lead reads Errands; the read token does not: their words are the owner's), `GET /v1/words` and `GET /v1/words/:memo` (the owner's spoken words: owner, orchestrator and Hermes alone) and what a lead said and did last (`GET /v1/sessions/:id/live` and `.../screen`, the owner and the orchestrator alone), a session's story (`GET /v1/sessions/:id/story`), the marks (`GET /v1/marks[/:id[/crops/:which]]`, the owner's words on a running page and its screenshots, a work repo's too) and the chats (`GET /v1/threads[/:thread]`; `POST /v1/threads` and its `POST .../messages` are owner and orchestrator), which are placed before it. A GET outside `/v1` is the owner's.
 * - lead verbs: what a lead session calls on its own Issue (owner and agent): `POST /issues/:id/withdraw` (the filer of the Issue's signals takes it back while no lead has it; the server checks the state and that `from` is the only source, and records `cancelled` as the factory, never as an owner touch), the `POST /v1/issues/:id/*` verbs (`replan` included: the server gates it on the Replan's approved Spec and its own project's Issues, while `/planning/after|unafter` and `cancel` stay the collab class's, never a lead's), `ship`,
 *   `quality`, a revision, a standalone Report (`POST /v1/artifacts`), an artifact's link to an Issue (`POST /v1/artifacts/:id/links`), and a Report's retire and restore (`POST /v1/artifacts/:id/retire|restore`; none is scoped to the caller's own Issue: an agent may file a Report under any repo inside the roots and link or retire any artifact), a collection of artifacts and its pin (`POST /v1/artifact-collections[/:id[/pin|/unpin]]`), its answer to an annotation (`POST /v1/artifacts/:id/annotations/:annotationId/reply`; the server gates it on the Issue's current attempt when an Issue owns the artifact), its answer to a mark (`POST /v1/marks/:id/reply`, gated the same way for a mark of an Issue; `POST /v1/marks/holds[/release]` are a planning session's, owner and orchestrator, and `GET /v1/marks/holds` is what `mark doctor` asks), a request for the owner's hands (`POST /v1/errands/requests`; a lead's names its Issue, which joins the Errand and may close it as not_needed: its `doneWhen` or `check` is a shell command the server runs, so only a caller that can run shell itself may set one), an Errand's check run now (`POST /v1/errands/:id/check`: it runs the command the Errand already carries), its own session read, a note to a session, a note on an Issue (`POST /issues/:id/note`: recorded as the factory's and fenced as data, `wake` refused; a closed Issue answers 409), the signal it files, the test slots it takes, and the
 *   door routes it sets or removes (`POST /door/routes`, `/door/routes/remove`; a lead may route a monitor to any project, a route is recorded as `lead:<issue>`, and it removes only a route to its own Issue's repo; `app/intake-routes.ts` holds the check), the registry it reads (`GET /door/routes`), its project (`GET /projects`, `GET /projects/:name`, `POST /projects/sync`) and the queue it waits in (`GET /queue`).
 * - owner only: everything else, and every route nobody has listed yet (answer, pause, reopen, verdicts, the queue's order and its writes (`GET /queue/order`, `PUT /queue` (bar a chat's agent pausing one repo), `PUT /queue/prio`, `PUT /queue/quiet`: the owner's steering); new, amend, cancel, seat and prio are collab, never a lead's (a lead's ways stay a note and a plan row),
 *   capacity writes, loops; `GET /capacity` is the one capacity read a lead has). When in doubt, the owner alone.
 * - person: the owner's own judgment and hands, never the orchestrator's: `POST /v1/artifacts/:id/annotations` and its `PATCH`/`DELETE /v1/artifacts/:id/annotations/:annotationId`, `POST /v1/artifact-collections/:id/read` (his read mark on a collection) and `POST /v1/since/visit` (his visit mark: what "since you were here" counts from).
 * - relayed: `POST /v1/artifacts/:id/read` (his read mark) and `POST /v1/errands/:id/approve` (his yes: the server runs the Errand's command on the mini) are owner rows; the orchestrator calls them when he tells it to, and the record says it was relayed by it (one host: a second token guards nothing the machine does not already hold).
 * - Signal release (`POST /signals/:id/promote` and `/dismiss`) is an owner row: the orchestrator may release or refuse a quarantined signal (it may already file an Issue with any text), recorded as `orchestrator`, never `owner`. A lead and the outside callers still may not.
 * - The agent of a chat (`thread`) asks for his hands (`errands/requests`, naming a product), runs an Errand's check, closes one as a member does (`done` with `confirmedBy`, never an approval) or as `not_needed` on a message of the owner in its chat that `confirmedBy` names and that is younger than the Errand, turns back one a lead or it can do itself, notes a session and files a signal with an agent's ceiling, as `agent:<repo>`; a repo that is no project is refused, and a work repo drops that signal (NL18).
 * - Errand done (`POST /v1/errands/:id/done`) is the owner's, with two narrower closers: the orchestrator may close an Errand its operator confirmed, with `confirmedBy`
 *   and only as `done`, or as `answered` to relay the owner's words (the server refuses the rest, 422), recorded as `orchestrator`, never `owner`; a lead (the agent token, naming its Issue) may close an Errand that Issue raised or joined, only as `not_needed` and with a note (another Issue's Errand is 403, a `done` is 422), recorded as `lead`, never `owner`. An `approval` Errand ends only by an Approve.
 * - verdict: `POST /v1/artifacts/:id/verdict` is an owner row. The orchestrator's verdict on a Spec that is no owner gate is recorded as its own (`by: orchestrator`); on an owner gate, a Concept or a Report it is the owner's, relayed on his word (`relayedBy`). His own verdict on the same revision replaces either.
 * - orchestrator: the owner's delegate agent. It has the owner's rights on every other row (it steers, cancels, reopens, files and
 *   answers) so the log and the owner-touch counts can tell it from the owner; its token is the only difference.
 * - hermes: the owner's other delegate, recorded as `owner:hermes` (`ownerActorOf`), so the owner-act counts read neither it nor the orchestrator. It is on every row the orchestrator is (every chat write too) bar the judgment, hands and team rows:
 *   a verdict, `POST /v1/errands/:id/approve` (it runs a shell command on the mini) and the owner's read mark (`OWNER_AND_DELEGATE`), an Errand's done, and the team record (`TEAM`: `api/team.ts` names no writer for it). Beside it the signal caller stays exactly `POST /signals`.
 * - machine: exactly `POST /signals/alerts`, `POST /signals/feedback` and `POST /door/reports`, the door's three calls (the owner may make them too).
 * - iris: exactly `POST /v1/threads/say`, the Iris server's one door: it names a memo and the factory reads the owner's words from it itself.
 * - signal: exactly `POST /signals`, and only as `owner:hermes` (`app/intake.ts`): the narrow caller that files the owner's
 *   words, so no surface holds the owner's token.
 *
 * Adding a route: add its row here, in the class it belongs to. `test/policy.test.ts` walks the OpenAPI document and
 * fails on a route without a row.
 */
export const CALLERS = [
  'owner',
  'orchestrator',
  'hermes',
  'iris',
  'agent',
  'machine',
  'signal',
  'read',
  'member',
  'thread',
  'console',
] as const
export type Caller = (typeof CALLERS)[number]

export type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'

export interface Rule {
  method: Method
  /** Elysia's route string (`/v1/issues/:id/close`); a trailing `/*` matches everything under that prefix */
  route: string
  /** who may call it; `public` needs no token */
  callers: readonly Caller[] | 'public'
  /** narrows the `member` caller to these members; absent, every member the row lists */
  members?: readonly MemberName[]
}

const PERSON: readonly Caller[] = ['owner']
const OWNER: readonly Caller[] = ['owner', 'orchestrator', 'hermes']
/** the rows Hermes is off: a verdict's relay, an approve (it runs a shell command on the mini) and the owner's read mark */
const OWNER_AND_DELEGATE: readonly Caller[] = ['owner', 'orchestrator']
/** the team record: Hermes is off it, as `api/team.ts` names a writer for the owner and his planner only */
const TEAM: readonly Caller[] = ['owner', 'orchestrator', 'member']
/** the team's verbs: the owner, his delegate and the members write one record */
const COLLAB: readonly Caller[] = ['owner', 'orchestrator', 'hermes', 'member']
const LEAD: readonly Caller[] = ['owner', 'orchestrator', 'agent']
/** a lead's verb or read that a member shares */
const SHARED: readonly Caller[] = ['owner', 'orchestrator', 'hermes', 'agent', 'member']
const READ: readonly Caller[] = ['owner', 'orchestrator', 'hermes', 'agent', 'read', 'member']
const DOOR: readonly Caller[] = ['owner', 'orchestrator', 'machine']
const FILE: readonly Caller[] = ['owner', 'orchestrator', 'hermes', 'agent', 'signal', 'member']

const CHANGE_WRITERS: readonly Caller[] = ['owner', 'orchestrator', 'agent', 'member']
/** A chat, held by its agent */
const THREAD: readonly Caller[] = ['owner', 'orchestrator', 'thread']

/** A chat write Hermes passes too: it may do in a chat everything the owner may; only whose words it stores differs. */
const byHermes = (callers: readonly Caller[]): readonly Caller[] => [...callers, 'hermes']
/** His read mark and pins in a chat */
const HIS_AND_HERMES = byHermes(PERSON)

/** A row the agent of a chat passes too, on any repo the factory knows (`thread-gate.ts`): files and steers work. */
const byThread = (callers: readonly Caller[]): readonly Caller[] => [...callers, 'thread']

/** A row the Console listener's own token passes beyond the `/v1` reads: each write named so is one it forwards (`console.ts`). */
const byConsole = (callers: readonly Caller[]): readonly Caller[] => [...callers, 'console']

/**
 * Every `GET` row under `/v1` names `console`: the listener forwards each of them. A write names it by `byConsole`. Every
 * `GET` row that names `member`, the members' own packet aside, names `thread`: the agent reads what a member reads.
 */
const rule = (method: Method, route: string, callers: Rule['callers']): Rule => {
  if (method !== 'GET' || callers === 'public') return { method, route, callers }
  const reads: readonly Caller[] =
    callers.includes('member') && route !== '/v1/packet/:member' ? [...callers, 'thread'] : callers
  return { method, route, callers: route.startsWith('/v1/') ? [...reads, 'console'] : reads }
}

export const POLICY: readonly Rule[] = [
  // -- public ----------------------------------------------------------------------------------------------------------
  rule('GET', '/health', 'public'),

  // -- machine: the door's three calls -------------------------------------------------------------------------------
  rule('POST', '/signals/alerts', DOOR),
  rule('POST', '/signals/feedback', DOOR),
  rule('POST', '/door/reports', DOOR),

  // -- lead verbs ----------------------------------------------------------------------------------------------------
  rule('POST', '/v1/issues/:id/close', LEAD),
  rule('POST', '/v1/issues/:id/defer', LEAD),
  rule('POST', '/v1/issues/:id/block', LEAD),
  rule('POST', '/v1/issues/:id/hand-over', LEAD),
  rule('POST', '/v1/issues/:id/to-mini', LEAD),
  rule('POST', '/v1/issues/:id/ask', LEAD),
  rule('POST', '/v1/decisions/:id/take-default', LEAD),
  rule('POST', '/v1/issues/:id/replan', LEAD),
  rule('POST', '/v1/issues/:id/artifacts', LEAD),
  rule('POST', '/v1/issues/:id/errands', LEAD),
  rule('POST', '/v1/errands/requests', byThread(LEAD)),
  rule('POST', '/v1/errands/:id/check', byThread(byConsole(LEAD))),
  rule('POST', '/v1/artifacts', byThread(SHARED)),
  rule('POST', '/v1/artifacts/:id/links', byThread(LEAD)),
  rule('POST', '/v1/artifacts/:id/retire', byThread(LEAD)),
  rule('POST', '/v1/artifacts/:id/restore', byThread(LEAD)),
  rule('POST', '/v1/artifacts/:id/revisions', byThread(LEAD)),
  rule('POST', '/v1/artifact-collections', byThread(LEAD)),
  rule('POST', '/v1/artifact-collections/:id', byThread(LEAD)),
  rule('POST', '/v1/artifacts/:id/annotations/:annotationId/reply', byThread(LEAD)),
  rule('POST', '/v1/marks/:id/reply', byThread(LEAD)),
  // the agent of a chat files the marks sent to it
  rule('POST', '/v1/marks/file', THREAD),
  rule('POST', '/v1/sessions/:session/note', byConsole(byThread(SHARED))),
  rule('POST', '/issues/:id/ship', LEAD),
  rule('POST', '/issues/:id/withdraw', LEAD),
  // an agent's note is recorded as the factory's, a member's as its own, both fenced as data, and neither may wake; any Issue, as a session note reaches any lead
  rule('POST', '/issues/:id/note', byConsole(byThread(SHARED))),
  rule('GET', '/issues/:id/quality', SHARED),
  // a lead on another machine asks the mini to land or deploy over its socket (`REMOTE_LEAD`); the handler refuses a token
  rule('POST', '/v1/issues/:id/requests', ['owner']),
  rule('GET', '/v1/issues/:id/requests/:kind', ['owner']),
  // the callers of `GET /v1/issues/:id`, which the wildcard below names; the handler redacts as that read does
  rule('GET', '/v1/issue-set', READ),
  rule('POST', '/signals', byThread(FILE)),
  rule('GET', '/slots/home', LEAD),
  rule('PUT', '/slots/:id', byThread(LEAD)),
  rule('DELETE', '/slots/:id', byThread(LEAD)),
  rule('POST', '/slots/:id/cost', byThread(LEAD)),
  rule('POST', '/slots/:id/start', byThread(LEAD)),
  rule('POST', '/slots/green', byThread(LEAD)),
  rule('POST', '/slots/answered', byThread(LEAD)),
  rule('POST', '/merge-windows', byThread(LEAD)),
  // agw on the mini for a lead on another machine; only its socket passes the route (`api/leads.ts`)
  rule('POST', '/v1/relay', LEAD),
  // `factory lead check-room`: `make deploy` runs it, and the deploy of a lead too
  rule('POST', '/v1/lead-hosts/:name/check', LEAD),

  // -- inside /v1 where a wider row would let a reader in -----------------------------------------------------------
  // Whole texts and contents (a Decision's form, an artifact's revisions, the owner's pages, the Errands): the read token
  // sees them only through the read models, which hide a work repo's words.
  rule('GET', '/v1/errands', SHARED),
  rule('GET', '/v1/errands/:id', SHARED),
  rule('GET', '/v1/yours', SHARED),
  rule('GET', '/v1/settled', SHARED),
  rule('GET', '/v1/decisions', SHARED),
  rule('GET', '/v1/decisions/:id', SHARED),
  // what a lead says and does now, its own words and its commands: neither a lead nor the read token
  // an ask the release loop answers with a tested commit; of a chat's agent only on a message of his (`thread-gate.ts`)
  rule('POST', '/v1/deploys/:project/now', byThread(OWNER_AND_DELEGATE)),
  rule('POST', '/v1/hosts/:host/drain', OWNER_AND_DELEGATE),
  rule('POST', '/v1/hosts/:host/return', OWNER_AND_DELEGATE),
  rule('GET', '/v1/sessions/:id/live', OWNER_AND_DELEGATE),
  // its terminal as it stands: commands and their output, so the same two
  rule('GET', '/v1/sessions/:id/screen', OWNER_AND_DELEGATE),
  // its sentences and kinds of work, a work repo's too: the read token never sees them
  rule('GET', '/v1/sessions/:id/story', SHARED),
  rule('GET', '/v1/sessions/:id/story/stream', SHARED),
  // a lead's tree as it stands, file texts too: the same two as its terminal
  rule('GET', '/v1/sessions/:id/changes', OWNER_AND_DELEGATE),
  // the standing words hold his own words, as a Decision does
  rule('GET', '/v1/permissions', SHARED),
  rule('GET', '/v1/artifacts', SHARED),
  // the read token gets no spans: a wait's reason may hold a work repo's words
  rule('GET', '/v1/issues/:id/spans', SHARED),
  // the now read: the Console, the owner's agents and the leads; the read token has the pulse
  rule('GET', '/v1/now', SHARED),
  // what is broken, with the act of his where one helps: the read token has the pulse
  rule('GET', '/v1/faults', SHARED),
  rule('GET', '/v1/limit', SHARED),
  rule('GET', '/v1/bottleneck', SHARED),
  // the list behind "shipped": titles and addresses, as the now read; a work repo is one count
  rule('GET', '/v1/shipped', SHARED),
  // How fast: titles, as the shipped list; a work repo is one row of numbers
  rule('GET', '/v1/way', SHARED),
  // what there is to check out; the read token gets a work repo's entries without words
  rule('GET', '/v1/look-at', READ),
  rule('POST', '/v1/looked', byConsole(PERSON)),
  // "not useful" on a result and its Undo, a row of his own: one row, it starts nothing and one call takes it back
  rule('POST', '/v1/not-useful', byConsole(OWNER_AND_DELEGATE)),
  rule('POST', '/v1/not-useful/undo', byConsole(OWNER_AND_DELEGATE)),
  // a pin of a product in the rail is one row of his, the same on every device
  rule('POST', '/v1/products/:key/pin', byConsole(PERSON)),
  rule('POST', '/v1/products/:key/unpin', byConsole(PERSON)),
  // every agent at work: titles and plans, which the read token gets from the read models alone
  rule('GET', '/v1/at-work', SHARED),
  // the agents that ended: titles, plans and chat titles, as the read of the agents at work
  rule('GET', '/v1/ended', SHARED),
  rule('GET', '/v1/ended/days', SHARED),
  rule('GET', '/v1/flow-map', SHARED),
  rule('GET', '/v1/flow-map/list/:of', SHARED),
  rule('GET', '/v1/flow-map/standing/:id', SHARED),
  // step names of open repos, a work repo's as a count: not for the read token
  rule('GET', '/v1/places', SHARED),
  rule('GET', '/v1/machines/macbook/mode', SHARED),
  rule('GET', '/v1/artifact-collections', SHARED),
  // before `/:id`, which admits the read token: a search would show it a work repo's words
  rule('GET', '/v1/artifacts/search', SHARED),
  rule('GET', '/v1/library', SHARED),
  // the head holds chats, matters and documents by name, so the read token gets neither (`/v1/products/live` it does)
  rule('GET', '/v1/products', SHARED),
  rule('GET', '/v1/products/:key', SHARED),
  // what is new since a revision: the document's own words, so the callers of the document route below
  rule('GET', '/v1/artifacts/:id/changes', [...SHARED, 'read']),
  // by id only, and the handler answers the read token with an artifact outside the work repos (a Decision aside), 404 for any other
  rule('GET', '/v1/artifacts/:id', [...SHARED, 'read']),
  rule('GET', '/v1/artifact-pictures/:name', [...SHARED, 'read']),
  // a view's figures are read with the caller's own class, so the read token's redaction of the reads it binds to stays; the artifact is as visible as above
  rule('GET', '/v1/artifacts/:id/view', [...SHARED, 'read']),
  // a document's plans, read apart from the document; the read token gets none of them
  rule('GET', '/v1/artifacts/:id/plans', SHARED),
  // tenant and repo names of work repos: the read token never sees them; a lead and a member read the figures with those names redacted
  rule('GET', '/v1/throughput', SHARED),
  // test, suite and branch names are a repo's own words, a work repo's too
  rule('GET', '/v1/test-failures', SHARED),
  // the daily letter quotes Report titles, plan names and the reasons of pauses and drains
  rule('GET', '/v1/letter', SHARED),
  // the away letter quotes Errand summaries, drain projects and incident repos, work repos' among them
  rule('GET', '/v1/away/letter', SHARED),

  // the owner's words on a running page, a work repo's too: the read token never sees them
  rule('GET', '/v1/marks', SHARED),
  rule('GET', '/v1/marks/:id', SHARED),
  // a screenshot of the same page: the Console reads it through its listener
  rule('GET', '/v1/marks/:id/crops/:which', SHARED),
  // the owner's chats: the read token never sees the words, as with his marks
  rule('GET', '/v1/threads', SHARED),
  rule('GET', '/v1/threads/search', SHARED),
  // it answers chats too: the same callers
  rule('GET', '/v1/find', SHARED),
  rule('GET', '/v1/threads/tiers', SHARED),
  rule('GET', '/v1/threads/:thread', SHARED),
  rule('GET', '/v1/threads/:thread/notes', SHARED),
  rule('GET', '/v1/threads/files/:sha', SHARED),
  rule('GET', '/v1/threads/:thread/notes/versions', SHARED),
  rule('GET', '/v1/threads/:thread/renewals/:id', SHARED),

  // what a lead looked at before it shipped: the handler answers the read token 404 for a work repo's Issue
  rule('GET', '/v1/issues/:id/picture', READ),
  // the read token hears of no work repo and no chat there: the handler drops both
  rule('GET', '/v1/left', READ),

  // -- read ----------------------------------------------------------------------------------------------------------
  rule('GET', '/v1/projects', READ),
  rule('GET', '/v1/projects/:name', READ),
  rule('GET', '/v1/projects/:name/hygiene', READ),
  rule('GET', '/v1/projects/:name/setup', READ),
  // a member's packet repeats the team's words, which the read token never sees
  rule('GET', '/v1/packet/:member', COLLAB),
  // the words of acts and findings, a work repo's too: the read token never sees them
  rule('GET', '/v1/changes', SHARED),
  // the why of an Issue put first is the owner's and his agents' words
  rule('GET', '/v1/queue/next', SHARED),
  // what stands in line, the why of an Issue put first included: not for the read token
  rule('GET', '/v1/queue', SHARED),
  // an hour's parts and the why of a correction name projects
  rule('GET', '/v1/limits', SHARED),
  // claims about a product's work, and the owner's words of a decision
  rule('GET', '/v1/insights', SHARED),
  rule('GET', '/v1/decision-results', SHARED),
  // the owner's spoken words behind Hermes' writes: his, his delegate's and Hermes' alone
  rule('GET', '/v1/words', OWNER),
  rule('GET', '/v1/words/:memo', OWNER),
  rule('GET', '/v1/*', READ),

  // -- collab: the team's verbs, beside the owner's (a member is recorded as itself) ----------------------------------
  rule('POST', '/issues', byThread(COLLAB)),
  rule('POST', '/v1/issues/:id/amend', byThread(COLLAB)),
  rule('POST', '/v1/issues/:id/name', byThread(COLLAB)),
  // a member's cancel of an Issue a plan row filed needs shippedElsewhere: `cancelIssue` refuses the rest, 403 naming the row
  rule('POST', '/issues/:id/cancel', byThread(COLLAB)),
  rule('POST', '/issues/:id/seat', byThread(COLLAB)),
  rule('POST', '/issues/:id/prio', byThread(COLLAB)),
  rule('POST', '/issues/:id/cures', CHANGE_WRITERS),
  rule('POST', '/planning/after', byThread(COLLAB)),
  rule('POST', '/planning/unafter', byThread(COLLAB)),
  // edges by verb (`link --relax` is the link route); a lead's own waits are `defer`
  rule('POST', '/issues/:id/link', byThread(COLLAB)),
  rule('POST', '/issues/:id/unlink', byThread(COLLAB)),
  rule('POST', '/issues/:id/supersede', byThread(COLLAB)),
  rule('POST', '/v1/errands/:id/turn-back', byThread(byConsole(COLLAB))),
  // `matter later`: one matter moves one time and starts nothing, `--now` takes it back
  rule('POST', '/v1/matters/:id/later', byConsole(OWNER_AND_DELEGATE)),
  // two Errands of one matter become one: the Queue Manager's and the orchestrator's (`app/errand-join.ts`)
  rule('POST', '/v1/errands/:id/join', TEAM),
  // a lead or an asker by its Issue or key, a member, the orchestrator, or he (the use case checks each)
  rule('POST', '/v1/errands/:id/return', byConsole([...COLLAB, 'agent'])),
  // the record of what was turned on the machine: a lead writes it too, Hermes does not
  rule('POST', '/v1/changes', CHANGE_WRITERS),
  // `queue next` stores a place in the order: it starts nothing, changes no Issue and one call takes it back. A chat's
  // agent: for an Issue of its own, any other on a message of his (`thread-gate.ts`)
  rule('POST', '/v1/queue/next', byThread(byConsole(CHANGE_WRITERS))),
  rule('DELETE', '/v1/queue/next/:issue', byThread(byConsole(CHANGE_WRITERS))),
  // how many places a product has until a time, and lending while nobody else could start: the owner's and his delegate's;
  // the places also a chat's agent's, on a message of his
  rule('PUT', '/v1/queue/places/:project', byThread(byConsole(OWNER_AND_DELEGATE))),
  rule('DELETE', '/v1/queue/places/:project', byThread(byConsole(OWNER_AND_DELEGATE))),
  rule('PUT', '/v1/queue/lend', byConsole(OWNER_AND_DELEGATE)),
  rule('POST', '/v1/machines/macbook/mode', byConsole(OWNER_AND_DELEGATE)),
  rule('POST', '/v1/changes/:id/judge', CHANGE_WRITERS),
  // a correction is a record beside the rule's verdict; nothing acts on it, and "judged wrong" from his page is his row.
  // Taking one off is his and his delegate's: an agent must not remove what he said
  rule('POST', '/v1/limits/:hour/correct', byConsole(SHARED)),
  rule('DELETE', '/v1/limits/:hour/correct', byConsole(OWNER_AND_DELEGATE)),
  // one flag on a finding of the rules, taken back with one call
  rule('POST', '/v1/insights/:id/not-useful', byConsole(OWNER_AND_DELEGATE)),
  rule('DELETE', '/v1/insights/:id/not-useful', byConsole(OWNER_AND_DELEGATE)),
  // the team record: a member logs and answers only as itself, writes a note, and pauses a member (the handler refuses `all`)
  rule('POST', '/v1/team/log', TEAM),
  rule('POST', '/v1/team/refer', TEAM),
  rule('POST', '/v1/team/take', TEAM),
  rule('POST', '/v1/team/decline', TEAM),
  rule('POST', '/v1/team/note', TEAM),
  rule('POST', '/v1/team/pause', TEAM),
  // lifting a stop is the owner's and the orchestrator's alone: a member that could resume would lift its own pause
  rule('POST', '/v1/team/resume', OWNER_AND_DELEGATE),

  // a chat and a message in one; what his screen sends (and his memo Hermes passes on) is stored as `owner`, every other
  // call as `host`, and either starts a session
  rule('POST', '/v1/threads', byConsole(OWNER)),
  rule('POST', '/v1/threads/files', byConsole(OWNER)),
  rule('POST', '/v1/threads/:thread/messages', byConsole(OWNER)),
  rule('POST', '/v1/threads/say', [...byConsole(OWNER), 'iris']),
  rule('POST', '/v1/threads/say/undo', byConsole(OWNER)),
  // Try again on the chat's page: the waiting messages get new starts
  rule('POST', '/v1/threads/:thread/retry', byConsole(OWNER)),
  // Stop beside "Working for …": it ends a turn and starts nothing; Go on is the retry above
  rule('POST', '/v1/threads/:thread/stop', byConsole(OWNER)),
  // a probe chat says fixed texts of the server's only, and these three rows reach no other chat
  // no message, so no agent starts and no words are anybody's: a lead may (`app/threads.ts` refuses an unknown repo)
  rule('POST', '/v1/threads/open', byHermes(LEAD)),
  rule('POST', '/v1/threads/probe', byHermes(LEAD)),
  rule('POST', '/v1/threads/:thread/probe-end', byHermes(LEAD)),
  rule('POST', '/v1/threads/:thread/probe-stop', byHermes(LEAD)),
  rule('POST', '/v1/threads/:thread/probe-seat', byHermes(LEAD)),
  rule('PUT', '/v1/threads/:thread/seat', byConsole(byHermes(THREAD))),
  // his read mark and his pins: one row each, taken back with one call
  rule('POST', '/v1/threads/:thread/read', byConsole(HIS_AND_HERMES)),
  rule('POST', '/v1/threads/:thread/unread', byConsole(HIS_AND_HERMES)),
  rule('POST', '/v1/threads/:thread/pin', byConsole(HIS_AND_HERMES)),
  rule('POST', '/v1/threads/:thread/unpin', byConsole(HIS_AND_HERMES)),
  rule('POST', '/v1/threads/:thread/put-away', byConsole(HIS_AND_HERMES)),
  rule('POST', '/v1/threads/:thread/put-back', byConsole(HIS_AND_HERMES)),
  // the agent's receipt and what it says on its own: its handlers refuse another chat
  rule('POST', '/v1/threads/:thread/take', THREAD),
  rule('POST', '/v1/threads/:thread/say', byHermes(THREAD)),
  rule('POST', '/v1/threads/:thread/show', byHermes(THREAD)),
  // a plan it landed: its handler lets no one but that chat's agent tell one
  rule('POST', '/v1/threads/:thread/landed', byHermes(THREAD)),
  rule('POST', '/v1/threads/:thread/rhythm', byConsole(byHermes(THREAD))),
  // the chat's page and title: its handlers refuse another chat
  rule('PUT', '/v1/threads/:thread/notes', byConsole(byHermes(THREAD))),
  rule('POST', '/v1/threads/:thread/name', byConsole(byHermes(THREAD))),
  // closing and moving a chat: his screen, his token and the chat's own agent
  rule('POST', '/v1/threads/:thread/end', byConsole(byHermes(THREAD))),
  rule('POST', '/v1/threads/:thread/reopen', byConsole(byHermes(THREAD))),
  rule('POST', '/v1/threads/:thread/split', byConsole(byHermes(THREAD))),
  rule('POST', '/v1/threads/:thread/join', byConsole(byHermes(THREAD))),
  rule('POST', '/v1/threads/:thread/undo', byConsole(byHermes(THREAD))),
  rule('POST', '/v1/threads/:thread/move', byConsole(byHermes(THREAD))),
  rule('POST', '/v1/threads/:thread/pass', byConsole(byHermes(THREAD))),

  // -- owner only: everything else that exists today -----------------------------------------------------------------
  rule('POST', '/issues/:id/reopen', OWNER),
  // files an Issue and moves what needed the old one: a member gets filing only through `POST /issues`
  rule('POST', '/issues/:id/refile', byThread(OWNER)),
  // Stop of an Issue, from its card in a chat or its agent's page: the Console's, as his act
  rule('POST', '/issues/:id/pause', byConsole(byThread(OWNER))),
  rule('POST', '/issues/:id/answer', OWNER),
  // an owner gate's answer, recorded under the caller's own actor, so his delegate's reads as its own
  rule('POST', '/v1/gates/:id/answer', byConsole(OWNER)),
  rule('POST', '/v1/decisions/:id/answer', byConsole(OWNER)),
  // taking a word back starts nothing: the Console's Undo and the Undo of its toast
  rule('POST', '/v1/permissions/:id/withdraw', byConsole(OWNER_AND_DELEGATE)),
  // the Undo of that take-back, for ten minutes after it
  rule('POST', '/v1/permissions/:id/restore', byConsole(OWNER_AND_DELEGATE)),
  rule('POST', '/v1/decisions/:id/change', byConsole(OWNER)),
  rule('POST', '/v1/artifacts/:id/annotations', byConsole(PERSON)),
  // his look at an artifact: his own, or relayed by the orchestrator on his word; never a lead's
  rule('POST', '/v1/artifacts/:id/read', byConsole(OWNER_AND_DELEGATE)),
  // "mark as new" and its Undo: rows of his own beside his seen mark, on a document or a collection
  rule('POST', '/v1/artifacts/:id/unread', byConsole(OWNER_AND_DELEGATE)),
  rule('DELETE', '/v1/artifacts/:id/unread', byConsole(OWNER_AND_DELEGATE)),
  // a collection's read mark stays his own
  rule('POST', '/v1/artifact-collections/:id/read', byConsole(PERSON)),
  rule('POST', '/v1/artifact-collections/:id/unread', byConsole(PERSON)),
  rule('DELETE', '/v1/artifact-collections/:id/unread', byConsole(PERSON)),
  // his look at the Console: the visit marker moves by his mark alone, never by a read
  rule('POST', '/v1/since/visit', byConsole(PERSON)),
  rule('PATCH', '/v1/artifacts/:id/annotations/:annotationId', byConsole(PERSON)),
  rule('DELETE', '/v1/artifacts/:id/annotations/:annotationId', byConsole(PERSON)),
  // his delegate gives a Spec's verdict as `orchestrator`, or relays his own where it was his alone (`giveVerdict`); his own verdict replaces either
  rule('POST', '/v1/artifacts/:id/verdict', byConsole(OWNER_AND_DELEGATE)),
  // the orchestrator and a member close an Errand only with evidence, as `done`, recorded as themselves; a lead closes its own
  // Issue's Errand as `not_needed` with a note, recorded as the lead, and a chat's agent as `not_needed` on a message of his
  // (`finishErrand` checks each); an approve is his, or relayed
  rule('POST', '/v1/errands/:id/done', byThread(byConsole(['owner', 'orchestrator', 'agent', 'member']))),
  rule('POST', '/v1/errands/:id/approve', byConsole(OWNER_AND_DELEGATE)),
  // a pin is one reversible timestamp, and an Issue may be filed for the owner to have one pinned: a lead pins like it retires
  rule('POST', '/v1/artifact-collections/:id/pin', byThread(byConsole(LEAD))),
  rule('POST', '/v1/artifact-collections/:id/unpin', byThread(byConsole(LEAD))),
  rule('POST', '/v1/checkpoints/pass', OWNER),
  rule('POST', '/v1/loops/:name/run', OWNER),
  rule('POST', '/v1/desk/push', byConsole(OWNER)),
  rule('POST', '/v1/errands/:id/push', byConsole(OWNER)),
  rule('POST', '/signals/:id/promote', byConsole(OWNER)),
  rule('POST', '/signals/:id/dismiss', byConsole(OWNER)),
  rule('GET', '/door/routes', SHARED),
  rule('POST', '/door/routes', LEAD),
  rule('POST', '/door/routes/remove', LEAD),
  rule('GET', '/projects', SHARED),
  rule('GET', '/projects/:name', SHARED),
  // a plan a chat's agent landed is read and filed by it (`factory plan put --folder`)
  rule('POST', '/projects/sync', byThread(LEAD)),
  rule('POST', '/planning/pass', byThread(OWNER)),
  rule('POST', '/planning/settle', OWNER),
  rule('POST', '/planning/replan', OWNER),
  // the slate: a planning sitting, the owner or a chat's agent ranks and holds plans, never a member; a hold of the
  // owner's ends for the agent only on a later message of his (`app/planning-slate.ts`)
  rule('POST', '/v1/plans/rank', byThread(OWNER)),
  // Stop and Go on of a plan's card in a chat: the Console's, as his act
  rule('POST', '/v1/plans/pause', byConsole(byThread(OWNER))),
  rule('POST', '/v1/plans/resume', byConsole(byThread(OWNER))),
  rule('POST', '/v1/plans/close', byThread(OWNER)),
  // the settings in force (an acceptance line names `factory capacity get`): a lead reads them, the read token does not
  // and `console`, the one read outside `/v1` it has: a view binds `capacity.get` and reads it as whoever opened it (`read-views.ts`)
  rule('GET', '/capacity', byConsole(SHARED)),
  rule('POST', '/capacity/refresh', OWNER),
  // the owner's away record: a lead and the Pulse read it, only the owner and his orchestrator set or end it (a queue-class switch no agent holds)
  rule('GET', '/v1/away', READ),
  rule('PUT', '/v1/away', OWNER_AND_DELEGATE),
  rule('POST', '/v1/away/end', OWNER_AND_DELEGATE),
  // a planning session takes and gives back a repo's marks
  rule('GET', '/v1/marks/holds', OWNER_AND_DELEGATE),
  rule('POST', '/v1/marks/holds', OWNER_AND_DELEGATE),
  rule('POST', '/v1/marks/holds/release', OWNER_AND_DELEGATE),
  // every account by the hour, the same callers as the accounts' status
  rule('GET', '/v1/accounts/lines', READ),
  // a mode override on an account (packages/accounts/docs/accounts.md §Modes): owner and orchestrator, written through packages/accounts so claude-account sees it
  rule('POST', '/v1/accounts/:id/mode', byConsole(OWNER)),
  rule('DELETE', '/v1/accounts/:id/mode', byConsole(OWNER)),
  // the order for short weeks (accounts.md §The order for short weeks): the same callers as a mode, and one call takes it back
  rule('POST', '/v1/accounts/short-order', byConsole(OWNER)),
  rule('POST', '/capacity/admit', OWNER),
  rule('GET', '/queue/order', OWNER),
  rule('GET', '/queue', SHARED),
  // a chat's agent pauses one repo's queue and runs it again, each on a message of his (`app/capacity-queue.ts`)
  rule('PUT', '/queue', byThread(OWNER)),
  rule('PUT', '/queue/prio', OWNER),
  rule('PUT', '/queue/quiet', OWNER),
]

/** What of the lead's own a call of `remote_lead` must be about; each is a check of `remote-lead.ts`. */
export type RemoteScope =
  | 'any'
  | 'issue'
  | 'issues'
  | 'issue-query'
  | 'decision'
  | 'artifact-read'
  | 'artifact'
  | 'artifact-new'
  | 'artifact-link'
  | 'errand'
  | 'errand-raise'
  | 'errand-request'
  | 'errand-done'
  | 'errand-return'
  | 'mark'
  | 'project'
  | 'chain'
  | 'signal'
  | 'merge-window'

export interface RemoteRule {
  method: Method
  route: string
  scope: RemoteScope
}

const own = (scope: RemoteScope, method: Method, ...routes: string[]): RemoteRule[] =>
  routes.map((route) => ({ method, route, scope }))

/** Every route a lead on another machine may call; all else is 403 on its socket. The two hook routes are the socket's own. */
export const REMOTE_LEAD: readonly RemoteRule[] = [
  ...own('any', 'GET', '/health'),
  ...own('any', 'POST', '/v1/relay'),
  ...own(
    'issue',
    'POST',
    '/v1/issues/:id/close',
    '/v1/issues/:id/defer',
    '/v1/issues/:id/block',
    '/v1/issues/:id/hand-over',
    '/v1/issues/:id/to-mini',
    '/v1/issues/:id/ask',
    '/v1/issues/:id/replan',
    '/v1/issues/:id/artifacts',
    '/issues/:id/ship',
    '/issues/:id/note',
  ),
  ...own('issue', 'GET', '/v1/issues/:id', '/v1/issues/:id/spans', '/v1/issues/:id/picture', '/issues/:id/quality'),
  ...own('issue', 'POST', '/v1/issues/:id/requests'),
  ...own('issue', 'GET', '/v1/issues/:id/requests/:kind'),
  ...own('issues', 'GET', '/v1/issue-set'),
  ...own('issue-query', 'GET', '/v1/decisions', '/v1/errands'),
  ...own('decision', 'GET', '/v1/decisions/:id'),
  ...own('decision', 'POST', '/v1/decisions/:id/take-default'),
  ...own('artifact-read', 'GET', '/v1/artifacts/:id', '/v1/artifacts/:id/changes'),
  ...own(
    'artifact',
    'POST',
    '/v1/artifacts/:id/revisions',
    '/v1/artifacts/:id/retire',
    '/v1/artifacts/:id/restore',
    '/v1/artifacts/:id/annotations/:annotationId/reply',
  ),
  ...own('artifact-new', 'POST', '/v1/artifacts'),
  ...own('artifact-link', 'POST', '/v1/artifacts/:id/links'),
  ...own('errand', 'GET', '/v1/errands/:id'),
  ...own('errand-raise', 'POST', '/v1/issues/:id/errands'),
  ...own('errand-request', 'POST', '/v1/errands/requests'),
  ...own('errand-done', 'POST', '/v1/errands/:id/done'),
  ...own('errand-return', 'POST', '/v1/errands/:id/return'),
  ...own('mark', 'GET', '/v1/marks/:id', '/v1/marks/:id/crops/:which'),
  ...own('mark', 'POST', '/v1/marks/:id/reply'),
  ...own('project', 'GET', '/projects/:name', '/v1/projects/:name/plan'),
  ...own('chain', 'GET', '/v1/chain'),
  ...own('signal', 'POST', '/signals'),
  ...own('any', 'GET', '/slots/home'),
  ...own('any', 'PUT', '/slots/:id'),
  ...own('any', 'DELETE', '/slots/:id'),
  ...own('any', 'POST', '/slots/:id/cost', '/slots/:id/start', '/slots/green', '/slots/answered'),
  ...own('merge-window', 'POST', '/merge-windows'),
]

/** The row a lead on another machine passes this request by, or nothing: it is refused. */
export const remoteRuleFor = (method: string, route: string): RemoteRule | undefined =>
  REMOTE_LEAD.find((candidate) => candidate.method === method && candidate.route === bare(route))

/** `/x/` and `/x` are one route (a group's `/` route carries the prefix's trailing slash). */
const bare = (route: string): string => (route.length > 1 ? route.replace(/\/$/, '') : route)

const matches = (rule: Rule, method: string, route: string): boolean => {
  if (rule.method !== method) return false
  route = bare(route)
  if (rule.route.endsWith('/*')) return route.startsWith(rule.route.slice(0, -1))
  return rule.route === route
}

/** Whether a known caller passes a row: listed on it, and a member named in its `members` when the row narrows them. */
export const permits = (rule: Rule, caller: Caller, member?: MemberName): boolean => {
  if (rule.callers === 'public') return true
  if (!rule.callers.includes(caller)) return false
  if (caller !== 'member' || !rule.members) return true
  return member !== undefined && rule.members.includes(member)
}

/** The row for a request, or nothing: a route without a row is refused. */
export const ruleFor = (method: string, route: string): Rule | undefined =>
  POLICY.find((candidate) => matches(candidate, method, route))
