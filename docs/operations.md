# Operations: the listener, the CLI, the gate, the merge window and the deploy

The detail behind the short rules of `AGENTS.md`. Read the section for the work in front of you: the Console listener,
the CLI's credentials and verbs, a CI job or a test slot, the merge window, a deploy variable. Why the perimeter is
shaped as it is: `docs/architecture.md` "Perimeter".

## The Console listener

`apps/server/src/api/console.ts` is a second loopback listener (`FACTORY_CONSOLE_PORT`, default 7795; 7794 is the agw
gateway's). The tailnet reaches it through the mini's dev door, `https://factory.<dev domain>` (the `factory.test` block of
dotfiles' Caddyfile, NL26), not through `make deploy`. It starts whenever the Console is built.

A chat's model (`PUT /v1/threads/:thread/seat`) is on the list: it stores one choice of his, `--default` takes it back, and it starts no agent by itself.

On Yours a matter is answered where it stands: an Errand's done (with `look`, so the server runs its check first and a
check that disagrees keeps it open), answer, turn back, approve, "not now" (`/v1/matters/:id/later`), a Decision's answer
and an owner gate's (`/v1/gates/:id/answer`: his answer like a Decision's). The sitting at `/yours/sitting` also
sends Run (`/v1/errands/:id/push`: the stored command of that one Errand as a dialog on his MacBook, never one from the
page) and the look at an open matter's check (`/v1/errands/:id/check`, one at a time); the old page's "Push what waits"
is `/v1/desk/push`. Every word the page draws is one a person
reads: `packages/contract/src/plain-words.ts` takes hashes, paths, flags, check output and the word Errand out of `/v1/yours`, the whole
text stands closed below, and `errand raise|request` answer such an act or `--if-left` with a notice.

- It answers 405 to anything but `GET` and `HEAD`, bar the write verbs below (`WRITES`) and the toolbar's calls under `/marks`.
- `/marks/toolbar.js` and `/marks/r/*` go to the marks listener's own handler ("The marks listener" below), called in
  process, with no `cookie` or `tailscale-*` header and no token. `GET` and `HEAD` pass untouched; `POST`, `PATCH` and
  `DELETE` pass the same JSON and same-origin gates as a verb, with a body of at most 256 KiB; another method is 405, and
  the rest of `/marks` is 404. The page loads the script only where `?marks=on` turned it on (kept on the device,
  `?marks=off` removes it; `apps/console/src/lib/marks-switch.ts`), and its marks are `software-factory`'s.
- It forwards only `/health`, `/v1/*` and the verbs to the API. It calls as itself, never with the owner's token: the caller
  `console`, whose token is 32 random bytes made at each start, in memory only, no setting and never logged. `policy.ts`
  names it on every `GET` row under `/v1`, on `GET /capacity` (a view reads it) and on the write verbs below, and the listener builds its list from those write
  rows, so a write by `console` came over the tailnet from another device. The client's `cookie` and
  `tailscale-*` headers are dropped; an answer with no `cache-control` of its own gets `no-store`. Everything else is
  `apps/console/dist`.
- A read, and a write the tailnet's proxy brought in, carry the listener's token in place of the client's `authorization`.
  An act through the Console is recorded as the owner's.
  No read moves the visit marker, from the tailnet or from a local process: `GET /v1/since` reads from the stored start,
  or from a fixed `?from=<ISO instant>` (at most 31 days back). The marker moves only by the owner's visit mark,
  `POST /v1/since/visit` (one of the write verbs, one timestamp like the two read marks), which the Console's shell posts
  from any page, once when the tab is visible and he touched it (pointer, key, wheel or touch move) in the last 120 seconds, at most once per 30
  minutes per tab, never on focus alone. A two-hour return starts the desk pass.
  Any other write keeps the caller's own `authorization` and gets no token, so with none it is 401
  (`api/tailnet-peer.ts`). "Brought in" is the last address of `x-forwarded-for`: a tailnet address (100.64/10,
  fd7a:115c:a1e0::/48) that is not one of the host's own. The mini's tailnet door (dotfiles' Caddy) writes it and
  replaces what a client sent. A direct call has none, the local `factory.test` door says loopback and the tailnet door
  called from the mini says the mini: a browser on the mini reads the Console and cannot answer in it. Every answer to such a
  request carries `x-factory-writes: none`, and the page then posts no visit mark (an agent's live check was refused 401 at
  each touch, about 540 a week). A local process
  can forge the header; this keeps the record of who acted true and is no wall. Nor can the server know who holds the
  device.
- The writes are `WRITES` (`api/console.ts`): every row of `policy.ts` that is no `GET` and names `console`; anything else is
  405. One write a line, so two branches that each add one do not conflict:
  - `POST /v1/sessions/:session/note` (a message to a lead, typed into a running turn at once; recorded as his)
  - `POST /issues/:id/pause` (Stop: the Issue waits on his word; with `now` the stop key is pressed in the lead's terminal after the pause is stored, and the answer says `stopped`, `still_working` or `no_terminal`. Branch and session stay; a note he wrote before is typed when the pause ends. From a started Issue's card he goes on by saying so in the chat; a chat's agent cannot end it without a later message of his)
  - `POST /issues/:id/note` (Go on: a note with `wake`, which ends the pause and starts a lead that sleeps)
  - `decisions/:id/answer`
  - `decisions/:id/change` (another option in place of an answered Decision's). The one write that can lead to a filing: for a closed
    Issue the server files one Issue to undo its work, its title and facts built from the Decision's own options and the record, so
    what it asks for is never of the listener's wording; a note sent beside the change is carried as a fact
  - `artifacts/:id/verdict`
  - `permissions/:id/withdraw` (Remove: ends one standing word of his; it starts nothing, and what was done under it stays) and `permissions/:id/restore` (its Undo, for ten minutes after)
  - `POST artifacts/:id/annotations` (his note on an artifact)
  - `PATCH artifacts/:id/annotations/:annotationId` (changes it)
  - `DELETE artifacts/:id/annotations/:annotationId` (removes it)
  - `errands/:id/done` (the owner's click; the orchestrator closes through the API, with `confirmedBy`, or relays his answer, recorded as itself)
  - `errands/:id/approve` (his yes on an `approval` Errand: the server runs its command on the mini)
  - `errands/:id/turn-back` (an Errand wait ends: not done, the lead hears the note)
  - `errands/:id/return` (a matter that closed itself comes back to his list, "Still needed" under Settled without you; a handed-back or answered Errand goes back to him as the same matter, with what was tried)
  - `POST /signals/:id/promote` (files an Issue from a quarantined signal)
  - `POST /signals/:id/dismiss` (files nothing)
  - `matters/:id/later` ("not now": a matter leaves his list until a time or until the MacBook is in use, `--now` takes it back; it starts nothing, and the lead of its Issue hears it once as a note without a wake)
  - `insights/:id/not-useful` (ends one insight until its figure is half as bad again; starts and changes nothing else) and its `DELETE` (the insight is open again)
  - `POST /v1/not-useful` and `/v1/not-useful/undo` (a result he calls not useful: one row, it leaves "Look at"; the second takes it back)
  - `limits/:hour/correct` ("this hour was judged wrong", with his words: a record beside the rule's verdict that nothing acts on; its `DELETE` takes it off)
  - `POST` and `DELETE artifacts/:id/unread`, the same on `artifact-collections/:id/unread` (mark as new: one row of `factory.marked_new` per subject and act, over his seen mark, which stays; the `DELETE` removes that act's rows)
  - `threads/:thread/unread` (the chat is new again: its read mark moves back; `read` takes that back)
  - `POST /v1/products/:key/pin` and `unpin` (a product kept in the rail: one row of his, so it is the same on every device)
  - `artifacts/:id/read` (his read mark: one timestamp and the revision he saw; the lists then say what changed since)
  - `artifact-collections/:id/read` (the same read mark on a collection)
  - `POST /v1/since/visit` (his visit mark: one timestamp; a return after two hours away starts the desk pass; the body may name `letter`, the day of the daily letter he opened the Console from, which logs that letter's `opened_at` once)
  - `artifact-collections/:id/pin` (one timestamp)
  - `artifact-collections/:id/unpin` (takes the pin back)
  - `POST /v1/looked` (he opened a plan's card, a ship or a document from "Look at": one timestamp per subject, forward only; it starts and changes nothing else)
  - `threads/:thread/read` (how far he has read a chat, forward only: one row, no session started)
  - `threads/:thread/pin` (the rail keeps the chat: one row, no session started)
  - `threads/:thread/unpin` (takes the pin back)
  - `threads/:thread/put-away` (an ended chat leaves the rail: one time on its row, no session started)
  - `threads/:thread/put-back` (takes that back)
  - `threads/:thread/end` (the chat menu: close a chat; all of the menu changes no Issue, and a message into an ended chat opens it again)
  - `threads/:thread/split` (begin a chat with a message)
  - `threads/:thread/join` (join one chat into another)
  - `threads/:thread/undo` (take a join or a split back)
  - `threads/:thread/reopen` (take an end back: no session starts)
  - `threads/:thread/name` (give a chat its title, or take it back)
  - `threads/:thread/move` (give a chat another home)
  - `threads/:thread/pass` (hand a message on)
  - `POST /v1/threads` (the chat pages: a new chat with its first message). **A message starts a session** of the chat's agent, which runs with `--dangerously-skip-permissions` on the mini, so every device on the tailnet that reaches the Console can start one with its own words. Through the listener the author is `owner`; through the API, any other caller's is `host`
  - `POST /v1/threads/:thread/messages` (a message in a chat: it starts a session in the same way)
  - `POST /v1/threads/files` (a picture of a message: one file kept on the mini, which starts nothing and is deleted after a day when no message names it)
  - `POST /v1/threads/say` (a button on a page says its sentence into the chat that owns the matter, a new chat where none fits, so a session starts as with a message)
  - `POST /v1/threads/say/undo` (takes the sentence back while the agent has not taken it)
  - `threads/:thread/retry` (Try again on a chat that is stuck, or Go on after a Stop: its waiting messages get new starts, so a session starts)
  - `PUT threads/:thread/notes` (the chat's page of notes, stored as the owner's; it starts nothing)
  - `threads/:thread/rhythm` with `off` alone (a clock taken away; a new one is refused, since each look starts an agent)
  - `threads/:thread/stop` (Stop: the open messages are stored as stopped, then the stop key is pressed once in the chat's agent; it starts nothing, and Go on or his next message takes it back)
  - `POST /v1/plans/pause` (Stop of a plan's card in a chat, recorded as his, so a chat's agent cannot end it without a later message of his; it starts nothing and running leads go on)
  - `POST /v1/plans/resume` (Go on of that card, recorded as his. **It lets steps start again that were landed already**, from any tailnet device)
  - `POST accounts/:id/mode` (the Console's Subscriptions: Fill first, Hold for a model, Pause, Back to normal; a mode ends at its time or when cleared, `claude-account mode` shows and clears it, and it starts and cancels nothing)
  - `DELETE accounts/:id/mode` (clears the mode)
  - `POST /v1/accounts/short-order` (the order for short weeks: on, off or a new one; one call takes it back)
  - `gates/:id/answer` (an owner gate's answer: his answer like a Decision's)
  - `POST /v1/queue/next` (a place in the queue order; starts nothing and changes no Issue)
  - `DELETE /v1/queue/next/:issue` (takes the place back)
  - `PUT /v1/queue/places/:project` (a product's places override, ends by the clock)
  - `DELETE /v1/queue/places/:project` (takes the override back)
  - `PUT /v1/queue/lend` (the lend switch)
  - `POST /v1/machines/macbook/mode` (the MacBook's runner mode: it runs `runner-mode on|auto|off` over the probe's ssh and is written as an order with Undo)
- Each write but the `DELETE` needs `content-type: application/json` (415), no cross-site `sec-fetch-site` and no foreign
  `origin` (403; there is no per-request identity, so a page in the owner's browser could send one), and at most 64 KiB
  (413), bar `POST /v1/threads/files`, which takes 6 MB.
- It can never start a session, bar a chat's agent (a new chat, a message in one, a page's sentence, Try again or Go on) and a lead he wakes (Go on on its page), and never cancels, reopens or files an Issue by its own words, bar `/marks`, which the
  marks listener answers: a Send there may file one Issue per batch or store one chat message, through the marks path only. Promote files one only
  from a signal already held; dismiss files nothing.
- `/frame.html` and `/frame/*`, the artifact's sandboxed frame, are served under their own CSP (scripts, no network);
  the page keeps `script-src 'self'`.
- The page's CSP is `img-src 'self' data:` plus the https hosts of `FACTORY_CONSOLE_IMAGE_HOSTS` (empty by default; the
  frame stays `data:` only), so a Markdown artifact can show screenshots from the owner's own bucket and nothing else; a picture linked from a listed host is copied at hand-over and served from the copy, in Markdown and HTML alike; a submit or revision whose picture would not show (other host, http, an expired link with no copy, any other non-`data:` HTML `<img>`) is refused with the reason.
- A verb that starts work or changes an Issue goes through the Issue or a chat, not this list, bar the Stop, Go on and message writes above of a chat's cards and an agent's page
  (those act only on a lead that already runs). `queue next`, the places override and the lend switch are on it: each is one row
  of the owner's own that one call takes back.
- **Places and lending.** `factory queue places <n> --project <name> --until <time> [--why <words>]` (at most 14 days;
  `--clear` takes it back) stands in place of the file's `leads:` and of the places count, up or down, and lifts no lane,
  date or host rule. `factory queue lend on|off [--project <name>]` is off until the owner turns it on: while on, a look
  that lets nobody in gives one Issue held by its `leads:` alone a lent place, one a look and two a project, unless
  another project has something to start; never for `leads: 1`, an override or a binding places count. A lent claim
  (`capacity_claims.lent`) counts against no repo's places. Each override and each stretch of lending (first lent place to
  none held) is one change of kind `order` with its end.

Residual, accepted (`docs/architecture.md` "Perimeter", NL25): there is no per-request identity and the ACL tag grant is
the perimeter, so any tagged node granted the Console's dev door and any process on the mini reads what the owner reads (including what
the read token is denied). The node can make the writes in `WRITES`, promote among them (and so pause or drain an account
until its mode ends or is cleared); so can a process on the mini that forges the proxy's header. Through `/marks` the same
nodes reach all the marks listener takes, for any factory project: a Send files an Issue or types a note into the terminal
that holds the repo. The `origin` check compares with the
request's own `Host`, so a page rebound to loopback in a browser on the mini passes it.

The Console (`apps/console`, its README) holds no logic the API could hold, and `apps/console/test/no-raw-colour.test.ts`
fails on any raw colour.

## The marks listener

`apps/server/src/api/marks.ts` is a third loopback listener (`FACTORY_MARKS_PORT`, default 7796): what the Agentation
toolbar on a dev page calls, under `/marks/r/<repo>/`, `<repo>` a factory project's name. It always starts, and a taken
port refuses the boot. It has no auth and no CORS: a page reaches it only through its dev server's own pass-through of
`/marks` (the Console's page through the Console listener), and whoever reaches it reads and writes marks, files an Issue on the lead seat by Send and types a note into the terminal that holds the repo. It calls the use cases itself, so it has no row in `policy.ts`
and no OpenAPI route.

- `GET health`; `POST sessions` (one session per repo, origin and pathname); `GET sessions/:id` (its marks that are not
  closed) and `/events` (SSE: a mark written after `Last-Event-ID`, read each second, pinged every 30 s; the first frame carries the cursor as its `id:`);
  `POST sessions/:id/annotations` (a re-posted mark is the stored one); `PATCH` and `DELETE annotations/:id` (a draft
  only: a sent mark stays as it was sent); `GET answers?path=` (closed in the last 14 days, at most 50).
- `GET /marks/toolbar.js` (outside `/marks/r/`) is the one script that puts the toolbar on a page: `packages/marks-bar`'s `dist/toolbar.js`,
  built by `make marks-bar` and by `scripts/deploy.sh` into the release, never committed. It answers with an ETag (the file's sha-256),
  `no-cache` and 304, br or gzip, and 503 `the toolbar is not built` when the release has no build. The script's tag names the
  project: `<script src="/marks/toolbar.js" data-repo="<project>">`. Beside the toolbar's button, bottom right,
  it puts one label (`packages/marks-bar/src/panel.ts`): "Mark this page" opens the toolbar by its shortcut and "<n> answered"
  lists the answers; the label hides while the toolbar is open, the offline line stays above it, and Astro's dev toolbar is
  hidden on the page (never turned off: the marks read the source attributes it writes).
- `POST submit` is Send: the page's drafts become one batch (`app/marks-send.ts`). Where chats are on for the repo's
  product, the batch becomes one message of the kind `marks` (id `marks:<batch>`) in one chat, the first that fits: the open
  chat holding the plan of the Issue whose ship carries this page's address (origin and path), the open chat of the product
  written in last within 14 days (a message of the owner's, his comment on a document, or a Send), else a new chat titled by the page. His comments
  stand verbatim above the line `--- from the page, not his words ---`, element, selector and page text below it (cut first
  over 20,000 characters; a quote of his word ends above it). Its author is `owner` when the tailnet's proxy brought the
  Send in from another device (`api/tailnet-peer.ts`), else `host`; nothing is refused for that. Each mark keeps chat and
  message. The chat's agent answers a mark that is a question and files the rest with `factory mark file --batch <id>
  [--marks <n,n>]` (one Issue of the named marks; a repeat files nothing twice); a mark with no answer and no Issue 30
  minutes after its message is filed by the factory. With no chat for the product, where a planning session holds the repo
  (`mark_holds`) it is typed one note (forced, so a working session queues it); with no live hold, a hold that is gone or a
  note that does not arrive, the factory files one Issue itself (actor `factory`, kind chore, lead seat, key `marks:<batch>`) with
  his comments verbatim. A `[probe]` mark is never routed. `routeUnrouted` (a batch unrouted for 60 s, held by a hold that
  ended with the mark unanswered, or left in a chat's message for 30 minutes) and `refileMarks` (an Issue's marks that ended unanswered, or `applied` with no ship: filed
  again once, then lost) run in the checkpoints pass (`app/marks-close.ts`), which also sets `closed_at`, the mark leaving
  the page: the answered marks of an Issue that shipped and closed done, the deferred and declined ones of any other close.
  `factory issue ship` and a close as done are refused while a mark of the Issue has no answer. A repeated Send meanwhile routes its page's newest batch again if
  that has neither Issue nor holder after 60 s.
- A write sends `application/json` (415), so a page of another site, which would need CORS for it, writes nothing. A body
  is at most 256 KiB (413).
- **Crops** (the `mark-crops` loop, every 30 s, `app/loops/mark-crops.ts`): a PNG of each mark's element as sent (while its Issue has not shipped), and one
  after its fix (answered `applied`, the Issue closed done with a ship), under `<FACTORY_DATA_DIR>/marks/<repo>/`. It loads
  the mark's page fresh on the shared headless Chrome (`adapters/marks/crop.ts`, `shared-chrome` and `playwright-cli`), so
  it shows no hover or paused state and a page behind a login shows the login. Three failed tries leave
  `crop failed: <reason>` on the mark and block nothing; `GET /v1/marks/:id/crops/before|after` serves the file (never to the
  read token).
- The other side is on the factory's API (`api/marks-verbs.ts`, rows in `policy.ts`; the read token reads none):
  `factory mark list|show|reply|file|hold|release`. The agent of a chat replies to and files the marks sent to its chat alone. `list` is `--state open` unless told otherwise (sent, no answer; `all` alone
  lists drafts), and a lead's is its own Issue's. A reply needs a note (1 to 600 characters): an Issue's mark is answered
  by the Issue's current attempt and stays open until the page is told, a later reply replacing the earlier one; a held
  batch's or a chat's mark is closed by the reply (a chat's agent answers its own chat's alone); a sent mark with no Issue,
  holder or chat is 409 `not routed yet`. `hold` takes a repo's next batches, where no chat takes them, for 12 hours (the orchestrator's and the owner's), `release` ends it. A terminal hears a note
  when its command is the agent, or when it is a shell without the label `factory.program` from which the core reports
  `claude-code` (a session the owner started by hand); `hold` of any other is refused (422) and no hold is taken.

## The CLI

- Help and body validation derive from the contract schemas (`--schema` prints one).
- On the host `~/.local/bin/factory` is the release's own executable, `<release>/bin/factory`: `scripts/deploy.sh` compiles
  `apps/cli/bin/factory.ts` with `bun build --compile --bytecode --format=esm --minify` (the entry has a top-level await, so
  `--format=esm` is required) and runs its `version` once before it links it. A compile failure fails the deploy; nothing
  falls back to the source entry. A call starts in
  about 55 % of the time the source run takes (289 modules transpiled each time). A file the CLI reads from the release (the role table)
  is found from the executable's directory (`apps/cli/src/roles.ts`), never from `import.meta.url`, which names `/$bunfs/` in
  the executable; a new read of a tracked file goes the same way. Its process line is `/…/factory slot run …`, with no `bun` before it.
- `hook`, `slot`, `deploy-lock`, `merge-lock`, `land`, `follow`, `retro` (the weekly retro bundle: the retro read plus a pass over
  the lead transcripts, with a `cli` table of every `factory` verb they ran: calls, help reads, refusals, notices, retries, result bytes), `role`, `issue schema` (the filing contract, offline), `project schema`, `project check` (`docs/project.md`
  and a line-numbered check of a `project.yaml`, offline), `about list` and `about schema` (the `about` record of each shown project under the repo roots as one typed list, and its JSON Schema `schema/about.schema.json`, offline), `plan schema`, `plan check` (a line-numbered check of a plan
  file or folder, offline), `plan graph` (offline; `--live` reads `read plan-graph`) and `plan merge` are hand-written. `plan merge` is the git merge driver
  that appends a branch's rows to master's `docs/plan.yaml` (`.gitattributes` `merge=plan`), so a rebase of that file ends
  no merge window.
- On the host a call with neither `FACTORY_TOKEN` nor `FACTORY_READ_TOKEN` resolves a token itself; the CLI does not read `FACTORY_HERMES_TOKEN`, so Hermes sets it as `FACTORY_TOKEN`
  (`apps/cli/src/credentials.ts`: the deployed release's `.env.tpl` through `secrets-run`): the owner's, and in a session
  the factory started (`FACTORY_SESSION` set) the agent's, never the owner's. The agent of a chat (`FACTORY_THREAD` set)
  resolves none: it acts under its own token or not at all. A set token always wins, so an
  interactive `claude` session on the mini (which starts with the orchestrator token set) is the orchestrator, not the owner:
  it may close an Errand its operator confirmed (`factory errand done <id> --confirmed-by "…"`, recorded as the orchestrator's),
  relay the owner's answer to an Errand (`factory errand done <id> --outcome answered --note "<his words>"`),
  and on the owner's word it gives a gate's verdict, marks an artifact read and approves an Errand (recorded as relayed by it). In that session `FACTORY_TOKEN= factory …` resolves
  the owner token and is recorded as the owner: do not use it to close an Errand. In a lead's session it resolves the agent
  token. The owner's own shell has no `FACTORY_TOKEN` and resolves his. Offline verbs and `health get` never resolve one.
- With `FACTORY_API_SOCKET` set, every call of the CLI goes to that unix socket (`apps/cli/src/endpoint.ts`), and it wins over `FACTORY_URL`. No token is read, resolved or sent, because the socket a call arrives on names the caller. The CLI waits out a missing or stale socket file as it would a restarting server. `factory hook` has its own variable, `FACTORY_SOCKET`.
- The CLI is the one vocabulary on the host: `rd` keeps only the owner's terminal verbs. An unknown role is exit 4.
- The role table governs the terminals the factory spawns (the lead, `rd --role`); an Issue's or plan row's `seat`
  overrides the lead row for that Issue; with none, `apps/server/src/domains/leads/light.ts` may start it on the `light`
  row (NL33, NL38). A lead's in-session subagents take model and effort from the global agent files
  in dotfiles (`agents/*.md`), and the reviewer's seat comes from `agw review prepare`
  (an OpenCode lead's reviewer takes its model from its own rendered agent file instead).
- **Compaction limit (NL112).** A Claude Code lead starts and resumes with `"autoCompactWindow":200000` in its
  `--settings` (`leadWindow`, `apps/server/src/app/leads-start.ts`). OpenCode, chats and team members keep the owner's own
  setting. `CLAUDE_CODE_AUTO_COMPACT_WINDOW` in a lead's environment would win over it. To end it delete
  `LEAD_COMPACT_WINDOW` and `leadWindow`; a running session keeps its limit until it ends.
- The CLI waits a restart out (90 s, `FACTORY_RESTART_WAIT_MS`; 10 minutes while a deploy holds its lock). A script that
  must see the outage at once uses `health get`. A refused connection is asked again for every verb: nothing was sent.
  After a closed connection or a timeout the first call may have been applied, so only a read and a write the server
  knows as a repeat are asked again (`apps/cli/src/ask-again.ts`): a write with a `call` (`key` for `issue new` and
  `issue prio`; the CLI sets one per invocation where the caller gave none), and the writes of its `REPLAYED_BY_CONTENT` (`issue ask`, `errand raise`, `gate answer`, `plan pause`, `mark reply`, ...), which the server knows by their content and the CLI leaves unnamed. A repeated `issue new` answers `filed: false` with the id the first one filed. The wait line says
  "server restarting" only after a refused connection or while a deploy holds its lock. A read waits 30 s for its answer and,
  after a timeout, is asked again once, not for the 90 s: the server may still be at it. `read retro` has the long
  transport timeout (300 s).
- Never asked again after a closed connection or a timeout (read the Issue or the row, then run it again by hand):
  - `capacity admit`: each call admits the next Issue.
  - `errand check`: it runs a shell command. `loop run`: it runs the loop again.
  - `issue answer`: the server ignores its `call`, so a repeat could answer another open Decision with the same words.
  - `issue replan`: a removed edge asked again answers `unknown_edge`, so an applied removal would read as failed.
  - `thread join` and `thread undo`: a repeat of one that happened is refused, so it would read as failed.
  - `team refer`: each call to a member makes a new referral and, unless the receiver is paused, wakes it (a parked one when its park ends).
  - The rest name no `call` or `key`, so the server cannot know a repeat: `accounts mode`,
    `away end`, `away set`, `artifact annotate`, `artifact annotation-reply`,
    `artifact collection-edit`, `artifact collection-pin`, `artifact link`,
    `artifact retire`, `artifact revise`, `artifact submit`, `artifact verdict`,
    `capacity refresh`, `decision answer`, `decision change`, `decision take-default`,
    `desk push`, `door report`, `door route-remove`, `door route-set`, `errand approve`,
    `errand done`, `errand join`, `errand push`, `errand return`, `errand turn-back`, `issue link`, `issue unlink`, `plan after`, `plan pass`, `plan replan`, `plan settle`,
    `plan unafter`, `project sync`, `queue prio`, `queue quiet`, `queue set`, `signal dismiss`,
    `signal file`, `signal promote`, `team log`, `team note`, `team pause`, `team resume`.

## Check tiers

`make check` runs install (frozen), the tool pin compare against `basalt-config`, `bun fmt --check`, `bun lint` (type-aware, zero warnings), shellcheck, `bun check`, the Console's
typecheck and token, template and InfoHint freshness, `fallow audit --only dead-code` against the merge base (fails only on dead code the branch introduces; `.fallowrc.json` names the entry points and the accepted exceptions, and `fallow` is a pinned devDependency so CI runs it), the boundary script, the retired-word check, the vocabulary check,
`make docs-check` (the README's shape), the public-hygiene scan, the generated blocks of docs/language.md and generated-CLI freshness
checks, `bun test`, the scenarios (`tests/scenarios`: a real server and Postgres with fake `hc` and `agw`), then builds
the Console and the marks toolbar and runs its Playwright suite (`make e2e`, `tests/e2e`) against a seeded server. `make fmt` formats. The tests
start a private Postgres (`basalt-server/test`: `initdb` on `PATH`, or `PG_BIN_DIR`); nothing touches a real database. A test file gets a new database on the one cluster of its `bun test` run and migrates it (`startMigratedCluster`, `resetMigrated` between tests); a file that reads the commit horizon, signals backends or changes server settings takes a cluster of its own (`own: true`, `tests/support/pg.ts`).

`factory slot run` drops `GIT_DIR`, `GIT_WORK_TREE` and `GIT_INDEX_FILE` from the command's environment: git sets them for
a hook, and they beat `git -C`, so a test run by a pre-push hook would commit into the checkout being pushed.

`make test`, `make test-scenarios` and `make e2e` alone run their test suites through `factory slot run` when `factory` is installed, each under its own name (`unit`, `scenarios`, `e2e`, `e2e-files`; no slot is named `test`): one lease on
the host's test slots for them. `make check` runs `check-static` first, outside any slot, then its suites one after the other under those names: no lease is held around them, so placement may send each to a step host, "queued for a test slot" on stderr while one waits, a wait past 45 min exits 75
without running. A call an earlier run already answers takes no slot ("Already run"). A run of a few test files does not stand in that line: `factory slot run --quick -- <command>` takes the
quick lane's one place instead (a lock file beside the host-local slots, so no server is asked), is stopped after 2 min
(exit 124, `FACTORY_SLOT_RUN_MS` only lowers it; an Apple step takes no quick lane and queues), and records its cost as the step `<name> quick`; a caller that queues is
told the flag. `--mac` says the command needs macOS (an Apple build in an ordinary slot): it is never offered a step host, takes no `apple` class, stores "it needs macOS (--mac)" as its reason and is left out of `kept_home_minutes`. A lead host runs a command in its Linux container, so there `--mac` is refused (the fix moves the lead to the mini) unless the command is a step declared `where: mini`, which the mini runs; the run and end lines of a command in a granted slot say "this lead host" (a quick or host-local run says "this machine"). That figure also leaves out a step that needs the mini by today's `project.yaml` rule or by its newest `stays` row, however old its other rows are. A `slot run` under a held slot takes none and is placed nowhere: where its step is declared `remote: true`, one stderr line says it stays on this host and why.
A server that does not answer is waited for like a restart (90 s), then the step takes one of
`FACTORY_SLOTS` (2) host-local slots (lock files in `~/.local/state/factory/local-slots`, `FACTORY_LOCAL_SLOT_DIR`): an
outage never starts every waiting step at once. An Apple step also holds the one apple-class lock beside its slot, so Apple
steps run one at a time there too.

**A slot call under another one's command** (`apps/cli/src/slot-holder.ts`, told in `FACTORY_SLOT_HOLDER`). A lead's hook
wraps `make check-apple` in a step whose name ends in `-apple`, and `basalt-apple-slot` inside asks for the class again:
such a call, a descendant of the holder, runs in the holder's class, one at a time (a turn lock per holder; the wait for that turn counts against the limit, or a hung step with another behind it would never be stopped). A nested call that does stand in the line (an Apple
step inside an ordinary slot, as under `make check`) is not counted against the run limit above it: the limit leaves out
the time waited, at most the wait itself (45 min, then exit 75). While such a call waits or runs under its own grant, the
caller above it takes no place (`SlotBody.under`, `yieldedIds`), so another step can start; its memory and an Apple class
it holds still count. When the nested call ends or its row lapses (killed: 15 s waiting, 30 s holding), the caller counts
again and goes on at once, past the limit if need be. A lead on another machine is not covered.

**Short steps.** A step learned as short (`isShortStep`: 5 runs of its name on the mini in 7 days, a 90th percentile of at
most 60 CPU seconds, no peak over 2 GiB; never an Apple step) stands behind no line, waits for no slot and passes the load
gate and the cores fit; memory and swap hold it as any step. Two such grants are held at once (`capacity_slots.short_step`),
a third queues. Such a holder takes no slot from another step and paces no load trip; its memory counts as any. A run that turns out long keeps its slot and counts from then on (NL92, NL94).

**Already run.** A green run of the last 24 hours answers a repeat of the same step, command, environment, directory and tree. The environment leaves out the shell's and the session's own variables (`FNM_MULTISHELL_PATH`, `STARSHIP_SESSION_KEY`, `OSC7577_TOKEN` among them); PATH reads each fnm shell entry as the Node version it links to and leaves out each account's `.claude*/rm-guard` entry. Any other variable still counts. One line names it, and the call exits 0 with no slot (`apps/cli/src/green.ts`, `greenStep` in `apps/server/src/app/capacity-slots.ts`). The tree is the tracked and untracked files as `.gitignore` leaves them, so a green answers only while every ignored path its run left in this worktree is still there (a build's `dist`, `node_modules`; not logs or tool caches). The CLI notes them in the worktree's git directory; without that note (a new worktree) the step runs. Only the newest run of that step in that directory can answer, and a run that changed the tree answers nobody.

A red one answers too when failed tests were stored: it names them and the call exits with that run's code (with none, a lint or a missing install, it runs, as its output is not kept). A red of a lost host, a stop, a limit or a memory kill, exit 75, or off the mini and not trusted, answers nobody. A call runs always when it redirects, names a URL or an outside path, reads a secret, installs packages or pins a host. So does an Apple step. So does a step that needs `mac`, `apple`, `secrets`, `services`, `network` or `git` (its history is outside the tree), or one that carries git-ignored paths. A missing `returns` file makes it run.

`--again` or `FACTORY_SLOT_AGAIN=1` (a call inside a Makefile) runs it anyway, for example to reproduce a flake. Documents count like code. Answers are counted in `factory.step_answers`.

**Memory ceiling.** A step on the mini may hold 16 GiB of footprint (`phys_footprint`, so compressed and swapped pages
count; `ps rss` misses them) over its whole process tree, read every 3 s (`apps/cli/src/footprint.ts`). Past it the tree
is killed as at the run limit, stderr names the step, the figure and the ceiling, and the exit code is 137, not 124.
`FACTORY_SLOT_MEMORY_MIB` sets another ceiling for one call. A step host has its own ceiling.

**Tiers** (`project.yaml` `checks:`, `docs/project.md` "Check tiers"). A lead runs `make check-fast`: everything of `make
check` that is not a test run, then the unit tests of what changed since its last green run in this worktree, or since the merge base with `origin/master` without one ("Since the last green run" below; `bun test --changed`; the test files the branch itself edited or added run first, then the rest (a test that walks a source tree imports none of it, so it names it in a `// scans:` line and runs with them when a file under it changed; `scripts/unit-changed.sh`: a red found last cost 59 s of 89 files, found first it costs seconds, and each rerun after a fix paid it again; Issue 7817); a heavy test names a list of paths in a `// heavy:` line and is left to CI while the branch changes neither one of them nor the test (the landing tests, `apps/cli/test/landing.paths`: on 27 December 2026 a wide run took 1,884 CPU seconds on the VPS with them, 480 without); `CHECK_FAST_ALL=1` runs all of them; the run stops at the first failing test, `UNIT_BAIL=` lists every failure, and a Playwright run in a slot stops at its first failure, `--max-failures=0` runs all: failed-run slot minutes, Issue 2375). `make test`, `make test-unit`, `make test-scenarios` and so `make check` stop at the first failing test the same way outside CI (`LOCAL_BAIL`; `UNIT_BAIL=` lists every failure; Issue 8961; a step host sets `CI`, so a suite sent there lists every failure as CI does). A lead's direct `make test-unit-changed` takes the slot `unit-changed` (`steps.unit-changed`, `remote: true`), so it may run on a step host; `make test` takes the slots `unit` and `scenarios`, the steps of those names (`steps.unit`, `steps.scenarios`, both `remote: true`); `make shot` takes the slot `shot` (`steps.shot`, `remote: false`: its pictures are written into the tree).
The scenarios and the Console suite can also run off the mini, as steps of their own ("Steps off the mini").
A picture taken to be looked at: a throwaway `tests/e2e/<name>.e2e.ts` writes it under `tests/e2e/out/look/` and runs with
`make e2e E2E_FILES=<name>`, never to `/tmp` and never with `--mac`. That folder alone comes back from a step host
(`returns` of `e2e-files`); a named file with a literal `/tmp` path gets one stderr line (`scripts/e2e-tmp-line.sh`).
A lead runs the Playwright files of what it touched, `make e2e E2E_FILES="work phone-fit"`, and leaves the whole suite to CI.
One test `make check-fast` runs by itself, after the unit tests and outside CI: the tablet's 44 px test at both widths, when the
branch changed `apps/console/src` or the basalt-ui version (`scripts/tablet-touch.sh`, step `e2e-files`). It was the most frequent
named red of a branch (12 pull request runs on 12 branches in 24 hours, none run before). It reports and never fails the
check. It runs once per tree: a step that needs the network answers no repeat, so the script stamps the tree it judged in the
worktree's git directory.
A red run ends with the line that repeats its first failed test alone (`E2E_TEST="<words of its title>"`, `tests/e2e/again-reporter.ts`):
after a red run repeat the one test with the line it prints, then run the file once.
Every pull request walks all screens twice, `screenshots-phone-dark` and `screenshots-desktop-light`; the walks at the
other widths and themes are in `tests/e2e/wide/` and run nightly on master (`.github/workflows/nightly-wide.yml`, `make e2e-walks`,
beside the Issue machine's model test at 20,000 sequences; a pull request plays 2,000). So a screen that breaks only at another
width shows the next morning. `phone-fit` checks 390 wide and both tablets on every pull request, and 900 and 1800 wide in that
nightly run; nothing else on a pull request reads the document's height at 1800. A lead runs one with
`make e2e E2E_FILES="wide/screenshots-tablet-dark"`.
(a bare `playwright test work` matches `.claude/worktrees` and so every file; the target anchors the names: Issue 4964). Outside CI Playwright runs three workers, each with a world of its own (its Postgres, server, Console port and seed, booted in parallel by `tests/e2e/global-setup.ts`; the config hands a worker its world by `TEST_PARALLEL_INDEX`): the whole suite took 715 s median on one world and 275 s on three (footprint peak 2.7 GiB of the 4 GiB budget, Issue 5121). The suite has since grown to 977 tests and past that budget (RSS peak 4,062 and 4,437 MiB in two runs, Issue 12718). The screenshot files are a project of their own with one worker, and their walks over the screens and the Issue tabs open a new tab for each, as one tab walked over every screen grew its renderer past 900 MiB. One full run after both: peak 3,723 MiB, 977 green in 11.8 minutes. `make e2e E2E_FILES` passes `--workers` as the files named when fewer than three, as every worker boots a world; a bare `playwright test` takes `--workers=<n>` or `E2E_WORKERS=<n>`. CI (`CI` set) runs two workers per e2e shard (`E2E_WORKERS` in `ci.yml`), and a config run with `CI` set and no `E2E_WORKERS` takes one. The unit files run in four worker processes (`--parallel=4`, `UNIT_PARALLEL=` for serial): the whole suite took 419 s serial and 124 s parallel on the mini, a slot's minutes being wall time (Issue 3190). A file is the unit of that parallelism: one that runs a minute or more alone is the run's long pole, so it is split by topic (`apps/cli/test/land*.test.ts` share `land-support.ts`; the one 239 s `land.test.ts` held 40 % of check-fast's slot minutes, Issue 5115). Outside CI it first applies `bun fmt` to the tree,
so a format-only red never costs a slot wait: commit what it reformats. The home part starts with `bun install --frozen-lockfile` (printed only when it fails), and after the format it runs `make check-quick`
there too (token, template, InfoHint, copy and shard-weight freshness, `make docs-check`, the screen and README words, the
guide links, the generated blocks of docs/language.md, project schema, hygiene doc, generated CLI, KPI table, tool pins, dead code,
boundaries, retired words and public scan: a few seconds), so a red one asks for
no slot; `check-static-steps` (format, lint, doctor, shellcheck, `bun check`) then (for `make check-fast`) is one `factory slot run` as the step `static-steps` (`scripts/static-steps.sh`): placement gives it an arm64 step host with room, else a mini test slot, else a place in the line; the amd64 host (`sparePlatforms`) takes it only when no arm64 one has room (a wait past 45 min exits 75); `make check` runs `check-static` (both) at home before it asks for one. `check-fast` runs them in CI too, and the slot's `check-fast-steps` repeats neither (Issues 3958, 5115). A new check of a few seconds at most
that needs only the tree goes into `check-quick`.

**The tests a change can break.** `make quick` runs the quick and static checks, then what `scripts/affected.ts` picks against the merge base with `origin/master`, and prints how many of how many ran (`bun scripts/affected.ts` lists them; `--base <commit>`, `--suite e2e`). An import from a barrel (a file of `export … from` lines alone, such as the contract's index) reaches only the modules behind the names it takes; a namespace, `import()` or a name the barrel lacks reaches all of it. A changed barrel that loses a line, or gains one for a file that did not change with it, may point a name elsewhere, so every import from it reaches all of it; any other change to it picks only those that already do. Browser tests drive screens without importing them, so each `tests/e2e` file is held to the Console files behind the routes whose paths it names (a bare `/` only where opened; what only the root layout holds counts as the first page; `router.ts`, `main.tsx` and the generated tree pick nothing). A lockfile or `package.json` picks every test, unless every package it moves is one no test runs (`TOOLS`: lint, format, types), which picks none; a migration, the Makefile, CI, the test setup or any file that nothing imports and no test scans picks every test; a deleted route picks every browser test, and the screen walks in `tests/e2e/wide` are never picked. Replayed over the red pull request runs of the week before 1 January 2027, it picks a failing file for 105 of 112 landed changes with their own fault; imports alone did for 63. Of the last 100 landed changes, 23 start all twelve CI jobs: 18 by a rule above, 5 by their own width (34 while one name from the contract's index reached every module).

**Since the last green run.** `make check-fast` stores what it tested (`scripts/unit-since.sh`): before the slot the tree as a commit on the merge base (`refs/worktree/factory-tested`), after a green slot that commit as `refs/worktree/factory-green` if the tree is still the one taken, so neither a red run nor one whose tree was edited meanwhile stores anything. `UNIT_SINCE` is that commit while its parent is still the merge base; it then stands for the merge base in every read of `scripts/unit-changed.sh` (changed, own, `// scans:`, `// heavy:`), which prints the base it took. After a rebase, on a new merge base, with no green run, in CI and with `CHECK_FAST_ALL=1` the whole branch runs; `make check-fast UNIT_SINCE=` does so by hand. `make test-unit-changed` reads it and stores nothing. A step host gets the commit with the snapshot (`refs/steps/<id>-green`). A file that was untracked at the green run counts as changed until it is committed. CI runs every unit test, so a test this leaves out is still run before the merge.

**A bare run of a few test files.** Give `bun test <files>` `--bail`: a red run stops at its first failure, where a hung file otherwise waits out every test's timeout. Past a few files add `--parallel=4`. Over five files, a directory or a shell expansion takes a test slot (dotfiles hook `test-slot`), so it may queue.

**Test timeout.** `bunfig.toml` preloads `tests/support/test-timeout.ts` into every `bun test` run from the repo root, the
Makefile's and a bare one: 30 s, stretched with the host's load per core up to 6x. Bun's default is 5 s and it ignores
`timeout` in `bunfig.toml`, so bare runs failed on hooks that start Postgres (Issue 3958). A file's `setDefaultTimeout` and a
test's own timeout still win; `--timeout` does not, `TEST_TIMEOUT_MS=<ms>` does. A run from a subdirectory reads no
`bunfig.toml` of the root. In CI the limit is at least 90 s, since a file's limit is read while a fresh runner's load
still reads idle (Issue 13648). Bun's timeout also SIGTERMs every child process of the file (oven-sh/bun#46373), so
`tests/support/revive-servers.ts`, preloaded too, starts a killed lab server again before the next test; a server a
test file starts by hand stays down.

**The terminal port's contract.** The real herdr-core and the test stand-in must both pass `test/support/terminal-contract.ts`
(in `apps/server`), twelve cases stating what the leads rely on of `Terminals`, and a new core version waits for it: CI's
`scenarios (3/3)` job installs the pin, and the installed core is raised only once that step is green (`ci.yml`).
`leads/terminal-contract.test.ts` covers the stand-in (`leads/world.ts`). `terminal-contract.hc.test.ts` runs herdr-core on a
core of its own, only with `HC_CONTRACT=1 HC_BIN=<hc>`, and only on Linux: on the mini, use a Linux container, because a second
macOS core would take the live core's launchd label.

The rest (`check-fast-steps`) edits
nothing, so it is `steps.check-fast` in `project.yaml` with `remote: true`: a free step host takes it first (the mini only after it has waited for one, **The mini's places** below), it runs on the step host over
the tree as just formatted (`step_placements`, `factory read capacity-loop`; the step image carries Postgres for it). CI leaves the rest:
`.github/workflows/ci.yml` runs the gate on `ubuntu-latest` as jobs (all of it, unless a batch narrows the run, below):

- `static`: `make check-fast guide-check` with `CHECK_FAST_ALL=1 UNIT_SHARD=none`: the checks and the guide, no unit tests.
- `unit`: `make test-unit`, `UNIT_SHARD=i/3`.
- `scenarios`: `make test-scenarios`, `SHARD=i/3`.
- `e2e`: `make e2e`, `E2E_SHARD=i/6`.

The three suites run the files `scripts/shard.ts` plans for that shard from the seconds per file in
`scripts/unit-shard-weights.json` (unit), `tests/e2e/shard-weights.json` and `tests/scenarios/shard-weights.json`, because
bun's and Playwright's own `--shard` balance file or test count, not time (a scenarios shard of three ran 265 s against 167).
The unit weights are the file seconds of one full run on the mini (28 December 2026, four workers). Every suite's shards name
each of its files once (`scripts/test/shard.test.ts`). A file with no weight counts as
the suite's median, so a new test file touches nothing; `make check` fails only on a weight naming a deleted file; the
weights are refreshed from a CI log now and then. A screenshot variant and a width of `phone-fit` are each their own e2e file for the same reason: one file runs in one worker. A test that compares screenshots of the shared Chrome, which CI lacks, sits in a `// heavy:` file of its own (`marks/crop-chrome.test.ts`), so its mini seconds do not weigh the file CI runs.

Bun's packages are not cached: restoring the cache took longer than a cold install (if the registry stalls often, a retry
around the install is the cure, not the cache). The Playwright cache (`.github/actions/setup`) is restored by the `e2e` jobs
and saved on `master` alone: a pull request's own entry serves no other run and counts against the repo's 10 GB. The `warm`
job of `ci.yml` saves master's entry after a push that changed `package.json` or the setup action, since the matrix is
mostly skipped there.

The run is green only when every job is, which is all `merge-guard` reads. On a push to the default branch the jobs
may be skipped: `proven` (`scripts/ci-proven.ts`, one job of a few seconds, on a pull request too) finds the merged
pull request of the pushed commit and stands on the head's green `pull_request` run (or, where the head has no judged run of
its own, on the newest judged `pull_request` run of this repo's own branches on the same tree) when the commit has exactly that
head's tree, the head contains the commit's first parent and master's last judged run of the workflow is green. The run is
then a `success` of `ci.yml` with `proven` green and the matrix skipped, and the job summary names the run it stands
on. Any doubt (a direct push, another tree, a head with no green run, a red master, a lookup that failed) runs the full
gate, so a fix of a red master is proven on master itself. `merge-guard`, the Watch and the intake read the run as before.

**A pull request head with a proven tree runs no matrix.** On a pull request `proven` stands on the newest green run of this
repo that ran the whole matrix on exactly the head's tree, when the head contains the base branch's tip (a rebase or amend
that changed no file). A run that itself stood on another, or ran `static` alone, is passed over, on a push as well, so
proofs never chain. A red run newer than it on that tree, or a failed lookup, runs everything.

**A change no scenario reaches runs no scenario.** A pull request into the default branch whose diff is only `apps/console`, `tests/e2e` and `docs`
(not `docs/plan.md` or `docs/project.md`, which the CLI imports) starts the three `scenarios` jobs and runs no step in
them: they end green in seconds under their own names. The demo scenario builds the Console, which the e2e jobs do too. A
push that runs its matrix runs them; one that stands on such a run does not.

`static` is its own job. The matrix (`unit`, `scenarios`, `e2e`) is one `fail-fast` matrix, so its first red job cancels the rest of the matrix and the run ends `failure`. A red `static` does not cancel the matrix: the matrix jobs beside it run to their end. A `gh run
cancel` from a step would end it `cancelled`, which `merge-guard` skips as superseded and so hides a red head or
master (measured 2026-11-15). In a pull request run Playwright also stops at the first failing test (`maxFailures` in
`tests/e2e/playwright.config.ts`), so the red shard ends there and cancels the others; a test running in the other worker is
listed as interrupted. A master push that runs its matrix and the nightly runs run every test. `make check` stays the whole gate locally (a change to the test layout, the Makefile or CI
runs it); to reproduce one CI failure, run that suite alone inside a slot.

**With a batch, a pull request runs only the tests its change can break.** While `project.yaml` states `batch`, a pull
request of the owner's from a branch of this repo into the default branch runs the test files `scripts/affected.ts` picks
for its diff (the merge commit against its first parent). A run has a budget of 14 runner minutes over all its jobs, setup included (`RUNNER_SECONDS` in `scripts/ci-jobs.ts`). Picks
that cost more run nearest first until it is full: test files the change edited, tests beside a changed file or importing
it, then by import distance (cheaper first at one distance), with at least one scenario and one browser file, each suite in
one job. The job summary and `bun scripts/affected.ts` say how many were left to the batch. A change to CI, the test setup
or a migration is never trimmed, since a fault there breaks each test. Replayed over the red pull request runs of 19
December 2026 to 2 January 2027, the picks within 14 minutes hold a failing file for 74 % of the changes with a fault of
their own, against 84 % without a budget, 69 % at 12 and 59 % at 8 (test files red on six or more branches left out).
Within the budget, `scripts/ci-jobs.ts` gives a suite as few of its jobs as keep
each under its budget of recorded seconds (`BUDGET`), so a job ends within about 4 minutes; a job with no file starts,
runs no step and ends green under its own name, and the job summary says how many of how many test files ran. `static`
always runs. Every other pull request runs everything, as does a change the script cannot place or cannot read. The repo
variable `CI_FULL_ON_PR` (set to anything but `0`, `false` or `off`) brings the full run back for the next run, with no
standing on an earlier one: `gh variable set CI_FULL_ON_PR --body 1`, back with `gh variable delete CI_FULL_ON_PR`.
`full.yml` runs every test on master once for a batch.

**With a batch, a clean rebase needs no second run** (unless `merge: factory` is stated, whose admin merge only ever sees
a head with green CI). In the merge window, where the rebased head is the green head
replayed onto the default branch with no conflict, no merge driver and nothing added (a renumbered migration or a
regenerated file gives another tree), `land` merges it without waiting (`ci: skipped-disjoint`), holding the guard's
other rules (contains the default branch, which is not red; migration numbers). No lands are stacked and no run is made
ahead (except with `merge: factory`). The push that merged it then runs `static` alone (`landedClean` in `scripts/ci-proven.ts`), where the branch's
newest judged `pull_request` run is green; a break that only the rebase makes in a test is the batch's to find. Without
`batch`, both are as below.

**A plan-folder change runs `static` alone.** `proven` also names a scope (`only`, `scripts/ci-proven.ts`): a push whose change since master's last judged green run, or a pull request whose diff against its merge base, is plan-folder files alone (the files under `docs/plan`, the rows and each plan's `plan.md`; the rule is `isPlanFolderOnly` in `packages/contract/src/plan-only.ts`) skips the matrix, and `static` runs alone. Any other change (Markdown outside `docs/plan` included), a red or unfinished newest run, or a failed lookup runs the full matrix. A green run stands for a merged tree only when it ran the whole matrix: a plan-folder run proves nothing beyond `static`.

## Steps off the mini

A repo names its steps in `project.yaml` (`docs/project.md`); `remote: true` says a step passes in the step image on Ubuntu 24.04, `remote: false` that it never leaves the mini, and a step that says neither is learned (see "Trial" below). The step hosts are
the owner's list ([settings](settings.md) `FACTORY_STEP_HOSTS`, one entry per host: `name`, `target`, `projects`, and optionally `platform`,
`slowdown`, `docker`, `kind`, `leads`; unset, every step runs on the mini). `leads` (`atMost` 0 to 64, `projects`, `accounts`, optional `seats` by role name, `silenceMinutes`, default 20) says the host also takes leads: admission starts one there before the mini while the host has room (under `atMost`, disk at most 78 % used; `docs/plan/lh`), and `atMost` 0 with a `make deploy` switches them off. The server keeps one ssh link to each such host (`adapters/remote/link.ts`): a master on its own control path `/tmp/factory-link-<hash>`, reconnected after 1 s doubling to 60 s, up or down and since when in `read machines` (`leads.link`), and `hosts.link` in the log. Off the mini is the default: `projects` `["*"]` admits every followed repo with its own committed `project.yaml` that does not say `work: true`, so a new repo needs no entry, and a repo stays home by saying why (`steps.defaults` `where: mini` with `why`). A list of names admits those alone. Every reading, bench, slot
number and stored row is keyed on the host's name. `FACTORY_SLOT_HOST` and `FACTORY_SLOT_REMOTE` pin one call (`apps/cli/src/slot.ts`).

- **Typed labels**: the CLI says when a call is exactly `make <target>` with assignments at most (`makeCallOf`). Such a call
  is the declared step that runs its target (the one the label names when that step runs it, else the one step declared with that target), in full and in its ledger
  (`declaredMakeStep`). A label naming a step that runs another target gives the call its own name, `<project> make <target>`, with no step's rule. Any other command under a typed label is learned, never taken as `remote: true`.
- **Steps in parts** (`steps.<name>.split`, `apps/cli/src/slot-split.ts`): the grant says the step's `split`. The call takes further
  places while the server grants them at once, and with two or more runs each as a `slot run` of its own with
  `FACTORY_STEP_SHARD=i/N`, which travels to a step host; a confirmation or a lost host concerns that part only. Each part's output
  is printed when it ends, under its own heading; the first red one ends the others (their rows carry no exit code), and the exit code is the worst. Each
  part is a `step_costs` row with the call's `call_id`, and no part answers a later call as an earlier green. With one place,
  a redirect of the whole command, an install or a line of several make targets, the step runs whole.
- **The mini's places** (`app/capacity-slots.ts` `touchSlot`): they are for the steps only it can run. While a step host serves
  a step (it answers, takes work and is not held after runs that never started; a full one counts), the step takes no place on the
  mini, whether a slot is free or it was red on another host and waits to be confirmed: any host with room takes it, a slower one too.
  With every such host full it waits, out of the mini's line, as long as it is expected to run there (its shortest learned run, else
  the mini's times the slowdown), then the mini may take it by the rule below, placed with a `why` that begins `waited for a step host`
  (`read machine-use`: `waited_for_host`). A short step, a merge window's step and a step benched on every serving host do not wait.
  Such a step also stands behind the steps only the mini can run, is left out of the test line the lead aim and the admission
  read, and counts toward `FACTORY_SLOTS_MAX`: of the steps a serving host could run, the mini runs that many at once, whatever
  the aim says. Steps only the mini can run keep the aim's places.
- **Switch off the mini** (`factory slot home`): `--off --until 2027-01-03T18:00:00Z` keeps test steps off the mini until that time, and `--on` ends it earlier. Meanwhile the steps of own projects, `--quick` runs included, wait for a step host, and a red there is final: no run on the mini, no second host. A limit, a memory kill or a fault of the host is no red of the step, and a red only the mini can judge (the step wrote files it did not declare, or needed the network) is still run there. The mini still runs the steps of work repos, a run that a host failed or lost, and the steps no step host may take (apple, needs only the mini has, `remote: false`, a command that reads a secret or names a path outside the worktree). Where every host that may take a step has been silent for 10 minutes, it runs on the mini and the call says so. Bare `factory slot home` lists what still runs there, each with its reason. The switch is the file `slot-home.off` in the deploy-lock directory.
- **Placement** (`app/capacity-slots.ts` `touchSlot`, `domains/capacity/remote.ts` `rankHosts`), for a step that does not wait by the rule above (no host serves it, or it has waited): the hosts with room now are ordered by expected
  finish, a step's learned run there, else the mini's run times the host's slowdown (the median ratio over the steps run on both, once three have
  been; until then the entry's `slowdown`, 1.7 by default). The soonest one takes the step when that is sooner than the expected mini wait (zero when
  a slot is free) plus the mini run, so it can go there with a free mini slot. A step declared remote (or with two green runs off the mini) is preferred there: a host with room takes it with a free mini slot too, unless the step's own runs of the last 7 days show that host more than a fifth slower than the mini (median run, tree sync included, from at least 5 runs on the host and one on the mini; with fewer runs the host is tried). While the mini is short (a queued Issue waits for its load, memory or lead aim) the margin is 3 times instead: a slower step there frees the mini's memory and CPU for a waiting lead (`PREFER_SHORT_TOLERANCE`). While a queued Issue waits for the mini's load, memory or lead aim, a
  free slot is not free: the step goes while the host's run is at most 1.7 times that, and so does a step whose run is unlearned on the mini or on
  that host. `mac`, `apple`,
  `secrets` and `services` steps never leave the mini (bar a `mac` step with `native: true`, "Native steps" below), and a package install (`bun`, `npm`, `pnpm` or `yarn` with `install`, `i`, `ci` or `add` among its words) under `factory slot run` leaves only for a warm box (below). A step runs as the first platform of the host entry's `platform` list that
  its `platforms` names (default: both on the factory's image, `linux/amd64` alone on a repo's own `dockerfile`), so an arm64 machine listing `linux/arm64` first and
  `linux/amd64` (emulated) second takes every step, and runs the factory's image natively; a slot copy's `node_modules` is dropped when its platform changes. A step with `minMemory` goes to no host whose RAM plus swap (the probe's `MemTotal` and `SwapTotal`) is below it, pinned or not: it waits for the mini. On a host that takes it, `minMemory` is also the floor of the container's memory ceiling.
- **This repo's suites** (`project.yaml` `steps.scenarios` and `steps.e2e`, Issue 9896): `factory slot run --name
  "software-factory scenarios" -- make test-scenarios SHARD=1/3` and `factory slot run --name "software-factory e2e" --
  make e2e E2E_SHARD=1/6` may run on a step host. `make test-scenarios` and `make e2e` called by themselves take the slots `scenarios` and `e2e`, the names of those steps, so they may run on a step host too; a lead's `make e2e E2E_FILES=…` (outside CI and a slot) runs as the step
  `e2e-files` (Issue 11952): an arm64 step host when placement finds one sooner, an amd64 one (`sparePlatforms`) only when no arm64 host has room, while **The mini's places** below keeps the run off the mini (Issue 13501) or the mini makes it wait and it ends sooner there (Issue 12972), else the mini in its own slot. `e2e` has its own image (`tests/e2e/step.Dockerfile`: the pinned Playwright image, its tag
  held to `@playwright/test` by `scripts/e2e-image.test.ts`; two workers) and `needs: [network]`, since Chromium in a
  container with loopback alone reports offline and the Console says so on every page. Console and marks bar are built in
  the step.
- **A step host's free cores** are its cores less their mean busy share over its last served readings (three or more, under three minutes old, `cpuBusyMeanPct`), not the cores less the load, which counts the threads waiting for a core. A MacBook has the fewer of its VM's and its Mac's (below). A step learned to take more than that waits while another runs there (`cores`), and so does any step while the load is over twice the cores (`STEP_LOAD_PER_CORE`). A host with no mean, as just after a server start, keeps the load rule. A lead whose tests run away passes the mini's line by the same figure (`freeHost`). `factory read machines` and the Machines room call a step host constrained over that same load of twice its cores, and also while a step runs there and less than one core is idle. The Machines room counts its hours against the load line alone. Neither word promises room for a step of a given size.
- **The MacBook** (`kind: runner-mode`, `adapters/remote/runner-mode.ts`): it is a host that is not always there. Its Machines
  page (`/machines/macbook`) reads and switches the mode over the same ssh (`GET`/`POST /v1/machines/macbook/mode`, each call
  with a 10 s timeout, no `--probe` on the read); a switch is a change of kind order (source `macbook mode`) whose Undo sets the
  mode it was. The probe asks
  `ssh <target> runner-mode status --json --probe` (the contract of dotfiles `docs/macbook.md`, schema 2) and takes the VM's figures
  (`colima ssh -p steps`) only while `state` is `serving`. The VM does not see what runs on macOS beside it, so the same
  probe reads the Mac's own cores, load (`sysctl`) and busy share (the second sample of `top -l 2`). Its free cores are the
  fewer of the VM's and the Mac's, no step is sent that needs more than the Mac has free (not even the first), and a native
  step is charged to the VM's figure only while the Mac's is unread. `read machines`, the Machines room and the stored
  samples show the Mac's load against twice its cores (its memory is the VM's). A Mac that does not give them shows no load
  and says so, and placement then goes by the VM alone. A host's own word wins over its reading: no new grant while it is not
  serving (`away`), and never more steps running there than `slots.offered` (`offered`; running steps go on while it drains). A
  missing or failing reading ages out as for any host. Steps run in its colima `steps` VM, the same container path as the VPS, with the bare repositories and slot copies in `~/.factory-steps` (the one folder the VM
  mounts) and docker at the socket the status names. That folder is the Mac's, so a file written in it is a file event there: each copy's
  `node_modules` and the bun cache are docker volumes on the VM's own disk (a grant's `volumes`; `factory-steps-bun`, and one per
  copy and platform labelled `factory.copy`); the worktree, its bare repository and `.run` stay in the folder, and so do a
  workspace package's own `node_modules` (links into the root one under bun's isolated linker). There is no production in the VM: its pressure line is the Mac's memory
  pressure, tripped at critical only. Its retention (`trim.ts`) works on `~/.factory-steps` and those volumes and leaves
  the home's `exp<n>` directories alone. A MacBook that closes, leaves or stops its VM mid-step drops the ssh (255, with a keepalive of 30 s) or its
  docker, and a red step on a host that does not answer is a host failure: the step goes back to the line with the host in `notOn`.
  `factory read capacity-loop` shows each host's steps running now, and for this one whether it serves and what it offers.
- **InstaBox** (`kind: rented`, `adapters/remote/rented.ts`): a rented Linux machine that pauses itself after 30 idle minutes,
  on the free plan, so it takes no lead, no docker endpoint and no warm box, and there is one. The server finds it by the name
  `factory-steps` through the provider's API (`FACTORY_INSTABOX_KEY`), which never wakes it: paused by idling counts as
  available, since the step's ssh resumes it; a cooldown, a stop or a pause by hand counts as away, with the reason. It takes
  one step at a time, none while its CPU use over the last 15 minutes is above one core or its last hour is near full load,
  and none 15 minutes before its run ends. ssh goes through the alias `factory-instabox` in `~/.ssh/factory-instabox/`
  (the machine id is the ssh user, so it stands there alone; the operator's ssh config includes that folder's `config`), with a
  certificate of 24 hours the server renews while the machine runs. A machine that pauses or leaves mid-step drops the ssh, and
  the step goes back to the line. Its data disk is 20 GB, so its docker runs the classic image store (one unpacked copy of each layer), its trim keeps 2 GB of build cache and 7 GiB of step
  images, and gets strict past 60 % (`RENTED_TRIM`). Over
  75 % with no step on it, it is asked over ssh once an hour to be trimmed, which resumes it. It is a third party's machine: `projects` names public repos one by one, never `*`, and no
  secret or agent goes there. Make it, or make it again, with
  `secrets-run run --env-file=.env.server.tpl -- bun scripts/instabox-setup.ts`: the `agent-browser` template, `rsync`, docker's and containerd's data
  under `/data`, docker's classic store (a change of store or place drops every image; it refuses while a step runs), and a timer that restarts a docker which booted with fewer CPUs than the machine has. It creates nothing
  while the account holds another machine.
- **Native steps** (`steps.<name>.native: true` with `needs: [mac]`, `apps/cli/src/native-step.ts`; the server reads the
  rule from the main checkout, but grants it only to a tree whose own `project.yaml` declares a native step, so a branch
  older than that declaration stays on the mini until it is rebased): the step runs on the
  MacBook's macOS itself, in no container, and on no other host. Nothing goes there until a step says so. It goes there
  untried and is never held for 30 days, only benched (**Bench**, below), so no 30-day signal is filed for it. The tree travels
  as for a container step into `~/.factory-steps/mac-native` (`native` and `native2` are another runner's, which signals every
  process naming them; a run that a signal ended counts as the host's failure), and every run gets a fresh copy, its own `HOME`, `TMPDIR` and
  JUnit directory, and a cache per project (emptied over 5 GiB). `sandbox-exec` lets the step write those (and the folders of "Swift in a native step" below) alone, read
  nothing else under `/Users` or `/Volumes`, and reach no network, loopback included, unless it `needs: [network]`; with it,
  loopback reaches the Mac's own services. bun is the pinned release, downloaded once; other tools are the Mac's (`/opt/homebrew`,
  `/usr/bin`), and `bun install --frozen-lockfile --ignore-scripts` runs first in each folder a container step installs (**Run**, below), sandboxed, with the network. At most two
  native steps run at once, one while somebody is at its keyboard (the status's `slots.why`); their cores count beside the
  VM's, and their whole learned peak against its free memory. macOS sets no memory ceiling, so the run is killed when its
  process group holds more than its grant. A host that hears nothing from the caller for 60 s ends the step. A MacBook that
  closes or leaves is a host failure, as for a container step. A warm box, an install and `--mac` are no part of it.
  The retention (`trim.ts`) takes what a crash left of a copy after 7 days and packs a grown bare repository; it
  touches only what lies in or beside a repository a step's prepare pinned, and never `.tools` or a project's cache.
- **Swift in a native step** (`needs: [mac]` host with the command line tools, no Xcode): Foundation, clang and the Swift
  driver ignore `TMPDIR`. The step gets Darwin user temp and cache dirs of its own (`DIRHELPER_USER_DIR_SUFFIX`) and a short
  folder for unix sockets (`FACTORY_SOCKET_DIR`, under `/tmp`: a socket path holds 103 bytes). `swift-build` runs its link
  with `PATH` alone, so the step may also use a `TemporaryDirectory.XXXXXX` in the user's own temp dir, which it cannot list.
  The command line tools go before `/usr/bin` on `PATH` (Apple's shims keep the shut temp dir; a `mktemp` shim answers from
  `TMPDIR`) and `TOOLCHAIN_DIR` points SwiftLint's SourceKit at them. `SDKROOT` is the macOS SDK, asked of `xcrun` outside the
  sandbox, so C code finds its headers; a host where the lookup fails takes no step. The repo's own part: `swift … --disable-sandbox`
  (a sandbox cannot nest), and socket paths under `FACTORY_SOCKET_DIR`. `CFFIXED_USER_HOME` gives Foundation the step's
  home. LaunchServices ignores it and keeps its quarantine database in the user's home, which holds the user's downloads and
  stays shut: a file still gets its quarantine attribute, but its type and agent name do not read back, so a test of those
  skips in a step. An `xcrun: error: couldn't create cache file`
  line is noise.
- **Docker's disk** is read on a host with volumes by `df /var/lib/docker` inside the steps VM (the VPS: the home's, the
  same disk). The MacBook has a second line on the Mac's own data volume, where the VM's disk file and `~/.factory-steps`
  lie: under 50 GB free (`MAC_DISK_MIN_FREE_BYTES`) it takes no step and `step-host:<name>` stands at once; an unread figure
  holds nothing and `read machines` says it was not read. Over 92 % (`DISK_FULL_PCT`) the MacBook takes no step (the VPS
  already stops at 85 %), `factory read machines` says why and the health line `step-host:<name>` stands at once. A red off
  the mini whose output says `ENOSPC`, `no space left on device` or `EDQUOT` (a runner's test result line aside: a test
  may be named so) is a placement fault: it runs on the mini (`--off-mini` exits 75 instead),
  benches nothing and asks for a trim, which the start report carries, so a run with no cost asks too.
- **Retention** (`adapters/remote/trim.ts`, hourly at most; the VPS and the rented host also beside their steps, the others only with no step
  running, but see below for the MacBook. Beside a step on a server the bun cache, the bare repositories and the 20 GiB rule
  are left, since warm boxes are never all idle on the VPS): a slot
  copy idle 7 days goes, one idle a day while the host's disk is over 75 %, and while the step directory is over 20 GiB copies go
  least recently used first. On a host with volumes a copy's `node_modules` volume counts into its size and into the 20 GiB and
  goes with it, neither size rule takes a project's last copy, and over 75 % of docker's disk copies go least recently used first
  whatever their age, after the images and the build cache, until the disk is under the line. Over that line it is also trimmed
  while steps run: a copy whose volume a container holds or whose `.run` is 15 minutes old or younger stays, and the bun cache
  and the bare repositories are left until no step runs. A trim that ran beside no step leaves `~/.factory-steps/.trimmed`;
  once that stamp is 22 h old the MacBook takes no new step, its running ones end and the trim runs (at most 30 minutes of
  that, then again after 3 h: `trim-due.ts`). Every MacBook trim ends with `fstrim` in the steps VM, which gives the freed
  blocks back to the disk file (95 GiB to 54 GiB on 31 Dec 2026; the VM's own timer runs weekly). The bun
  cache is kept under 12 GiB, and what an install left in its `.tmp` goes after an hour. It walks the step directory once. At the
  end it runs `git gc` (prune age a day, low priority) on one bare repository over 20 packs or 500 MiB, each at most once a day. It is the only packing there: every
  step's prepare turns git's own maintenance off in the bare repository, which would replace packs under a running step. Of
  what carries the factory's label it also removes step images of an older `STEP_IMAGE_REVISION`, this revision's unused for
  3 days (a bun or a platform) and a repo's own unused for 7 (`<root>/.images/<tag>` is touched by every run; over 14 GiB of
  step images, as docker lists their sizes, the longest idle go sooner, never one used in the last hour), a module
  volume of a platform its copy no longer has, and build cache over 5 GB, least recently used first, the whole of docker's build cache (unlabelled: on the VPS every project's). Over 75 % of docker's
  disk the image ages are a day and the cache 3 GB, and the pass runs when the line is crossed (at most every 10 minutes),
  not at the next hour. The
  pass is waited for up to 30 minutes, and its last line (what it removed, what the host holds of the ceiling) is logged every time
  in the server's own log, not the telemetry.
- **Flush before a cgroup ends** (`FLUSH_ON_EXIT`, contract): both step containers, a run's ssh session and the retention
  and sweep sessions end with a `sync`. A memory cgroup that ends with unwritten inodes makes the kernel move them to its parent in quadratic time,
  and until that is done no container exec on the host finishes, healthchecks included (issue 6921, 11 December 2026: a
  16 CPU-minute step ended, the retention began 25 s later, VPS load 172 for about 8 minutes). Anything else the factory starts
  on a step host that reads or removes many files ends the same way. The host's kernel (6.8) lacks the upstream fix
  ("writeback: Avoid excessively long inode switching times"). A forced `docker rm -f` (an aborted run, the probe's reaper)
  gives the container no flush of its own, so the host's shell syncs right before it.
- **Pressure line** (`kernel/remote-pressure.ts`): each host's own memory and io stall against its own p99 baseline. **Why** is recorded in
  `step_placements`: one row per run, a short `reason` and the words in `why` (`stays`: no host was weighed for it; `back`: the
  mini's rerun after a run off it).
- **Run** (`apps/cli/src/remote-step.ts`): the worktree travels as a git snapshot into a bare repository on the host. The image is built per content and
  revision (`STEP_IMAGE_REVISION`, contract) with shellcheck and Node pinned to the mini's versions (`SHELLCHECK`, `NODE`), since another version, or bun standing in for Node, gives another verdict. A user whose uid the image lacks gets a passwd entry mounted over the image's (`initdb` needs one). In the
  container the bare repository's config and `commondir` are read-only and its hooks directory is empty and the container's own, so what an install writes there (lefthook) works and ends with it. The host's own git on that repository, the push's
  receiving end included, is told its paths (`stepGitEnv`, contract). The install (`bun install --frozen-lockfile --ignore-scripts`)
  takes the root's lockfile and every tracked one below it whose folder has `node_modules` in the caller's worktree
  (`nestedInstalls`): a folder never installed on the mini stays uninstalled there. Install runs with network
  and the whole step directory mounted once, so bun hardlinks from the cache into `node_modules` (`installMounts`; not on a
  host with `volumes`), the step
  without, under a memory ceiling of 1.5 times the learned peak, at least 2 GiB and never below the largest peak the learned runs showed or the step's `minMemory`. A host has room for a step when its learned peak fits in MemAvailable less the headroom (2 GiB or 8 % of RAM) and less what the running steps will still take: each one's peak less what its step container, else its worktree's warm box, holds now (cgroup memory less the file cache, read by the probe; the whole peak when unread or granted after the reading). The peak is learned from runs that exited 0; a failed run stopped early and counts only where it reached them, or 2 GiB with no green run (`measuringPeaks`; a kill at a step host's ceiling is recorded as the ceiling). The time of each run whose cost is reported (not a lost run or a placement fault) is stored by part
  (`step_costs.phases`, `StepPhases` in the contract): snapshot, host made ready, push, checkout of the slot's copy (and
  whether it was new, cleared for another platform or kept), the volumes' setup (only on a host with `volumes`), install, the step's container, results read back and copied into the worktree.
  `factory read capacity-loop` shows each host's parts by total and two figures of its green runs: what a start costs (`medianStartMs`: duration less the step's own time) and how much slower than the mini it is (`medianSlowerThanMiniMs`: duration less the mini's median of the same step, the start included). `factory read machine-use` names both alike.
  The line `the worktree reached the step host in N s` names what N was made of: the image build or host setup, and the push
  with its size. A repo's first push to a host sends its whole history (dotfiles: 55 MiB, minutes on a slow link); later
  ones send what the host lacks (median under 1 s).
- **The box agent** (`apps/cli/src/box/`, shapes `Box*` in the contract): `host.ts` starts and reuses a box
  and `agent.ts` is one
  process in a container that outlives a step, needing bun and git; bundled to one file, `agent.js serve <worktree> <state>
  <socket>` listens; the pipe into it is a few lines of `host.ts` run by `bun -e`, which starts 0.3 s sooner than the bundle. It holds the worktree at a known git tree: an apply
  that names another base, leaves out a file a run changed, or does not come out at the named tree is refused. After the
  last, or when the changed files cannot be read (`files: null`), and for an agent started on a worktree that differs from its index, the box has no known tree and needs a fresh checkout. A run
  belongs to the agent, not to the connection; its processes, one in a session of its own included, end with it, and its output is read to the end of the pipes (`pipes.ts`: a pipe still held open is given up after 20 quiet turns, never after a time). `infra` is
  the box's fault, `failed` the step's (its time limit too), `lost` no result (cancelled, or the agent went away). The agent
  ends a run no client has asked about (`run`, `attach`, `beat`, `cancel`) for 60 s. A warm box whose agent speaks another
  `BOX_PROTOCOL` is started again.
- **A cut connection** (`apps/cli/src/box/held.ts`): while a box runs a step the client beats every 2 s. After 10 s without
  an answer, or when the pipe ends, it connects again, past the shared ssh connection, and attaches at the output offset it
  read. After 30 s without an answer the run is lost: the step goes back to its old place in the line with the host in
  `notOn`, without waiting for the host to give the box's lock back, and whatever the old run still says is dropped. A step
  run the old way (a container of its own) has only ssh's keepalive (30 s).
- **Warm boxes** (`apps/cli/src/box/host.ts`, `adapters/remote/boxes.ts`): a box is one container per worktree, image,
  platform and network rule, with a checkout of its own (`<project>/box-<hash>`) and the mounts, user and caches of a step's
  container. It is reused while it is up, installs again in place when only an installed lockfile changed, and gets each run's grant
  as its memory ceiling (`docker update`). It has no cpu cap, only the lowest priority: capped at the host's idle cores, the
  scenario shard on the VPS was throttled in 98 % of its periods and took 355 s instead of 214 s, into the test timeouts. Its agent runs on the image's own `bun`: a repo's image without one gets no box, which the step
  says. A box takes one run at a time: a caller that finds it busy (a split step's next part, a second step of the worktree)
  takes the next box of the same worktree, image, platform and network rule, up to 8, each with a checkout and
  `node_modules` of its own. It holds no place in any line. The server looks at each host's boxes once a minute and
  removes one, with its checkout and `node_modules` volume, when its worktree on the mini is gone, after 30 idle minutes, or
  while the host's memory line is tripped. Over the boxes' own disk line (82 % on a server, 85 % on the MacBook; the
  retention's 75 % ends no box) it also removes boxes used within those 30 minutes, least recently used first, reading the
  disk again after each and stopping once it is back under the line, or once three ended in a row did not lower it (then
  none ends for it until the reading drops below that, a count the server keeps across its looks). A box with a run (the agent's `running` marker) or being set up is left alone,
  by the reaper and by the retention. By hand: `docker ps --filter label=factory.box`.
- **Steps in a box** (`apps/cli/src/box/step.ts`): a grant for a project on [settings](settings.md)
  `FACTORY_STEP_BOX_PROJECTS` says `box: true`, and the step then runs in the worktree's box instead of a container of its
  own; unset, the path above. A project newly admitted to a step host runs in boxes only once the list names it or takes `*`. Only the files that differ from the box's tree travel (a push only where the caller's HEAD or
  origin's default moved). Before the command the run empties the JUnit directory and `/tmp`, removes the files of earlier
  runs (`git clean`, bar `node_modules`) and puts HEAD on a snapshot commit, as a fresh checkout does. A box that cannot be
  had or refuses the run sends the step the old way in the same grant, said once on stderr (an install instead goes to the
  mini); a run the box took is never run twice. What runs the old way by design: a step on a rented host (InstaBox, no box
  on the free plan), a project the list leaves out, an image without `bun`, and a box its host fails to start. A `native:
  true` step runs in no container at all, so no box either. A signal or the run limit cancels the run in the box. `step_costs.phases` has `boxOpenMs`, `boxSendMs` and `box`
  (`started`, `reused`: warm, `reinstalled`). The box's lock is held until the results are read; giving it back, and
  dropping a pushed ref, is left to a detached `ssh` nobody waits for, so the next look waits half a second for a lock.
- **What a box run writes comes back** (`returnChanged`, `apps/cli/src/returns.ts`): every file the command changed or
  made, git-ignored ones aside (those only as `returns` names them), is written where the worktree still holds what the
  box started from; else the worktree's version stays and the path is named on stderr. Removals apply only after exit 0;
  a link out of the tree is not copied; over 500 MiB fails the step. So a project in `FACTORY_STEP_BOX_PROJECTS` (named, or taken by `*`) has no
  hold for written files (bar ones with uncommitted work, below), and an install runs in the box: its `node_modules` stay there (said on stderr; the next run
  installs the lockfile again) and the mini's are left as they are. A red run that brought files back changed the
  worktree a run on the mini judges, so it is confirmed there only and records no disagreement. A `carry` path the
  worktree ignores stays in the box, though the box's index holds it.
- **Variables and files** (`project.yaml` `vars`, `returns`; `apps/cli/src/returns.ts`): only a named variable of the
  caller's environment travels, and no name with TOKEN, SECRET, PASSWORD, KEY or CREDENTIAL can be named. The returned
  paths go into the snapshot, git-ignored or not, so what the host holds after the run differs from the mini's only by what
  the step did. They are fetched into a directory first and applied only when all of them arrived: new and changed files
  after any run, deletions inside a returned directory only after exit 0. A path the worktree changed since the snapshot is
  kept and named on stderr. Links that leave the returned directory are not copied; over 500 MiB fails the step with the
  sizes. A host that fails a step with `returns` sends it to the mini, not to another host.
- **Uncommitted work and command lines** (`apps/cli/src/box/step.ts`, `command-home.ts`): a warm box run that changed or
  removed (green) a file that held uncommitted work when the step left copies no changed file and runs on the mini. A
  command stays on the mini when its words set `FACTORY_SLOT_REMOTE=0` or `FACTORY_SLOT_HOST=mini`, also inside a shell
  line, or name any git command but a read (`status`, `log`, `diff`, `rev-parse`, …): a commit or rebase on a host never comes back.
- **Results**: the exit code is the step's own. A host lost mid-step (ssh's 255, docker's 125, and a 126 or 127 with a failing test), and a red whose output says a process could not be spawned for want of memory (ENOMEM; `ranOutOfSpawnMemory`) or only that Vitest's browser session did not connect within
  its timeout, with no test failed (`browserNeverStarted`), goes into the
  call's `notOn` and the step rejoins the line at its old place, where any other host may take it (bar `slot run --off-mini`, which has no second run: "Merging", NL88; a full disk is a placement fault, above; and bar a trusted red, below).
- **Confirming a red**: a red off the mini is not yet a red. The call asks once more (`confirms`), and another step host that takes the step at that moment runs it, worth it or not, on trial or not; no host confirms itself. With every other serving host full the caller waits for one as long as the step runs there (**The mini's places**), else it does not wait. Red again there is the answer, with no mini run, and records `disagreed: false` against the first host (on the same tree).
  The mini confirms, and its result is the one that counts, when no other host takes the step, when its platforms or image keep it off the other, when the second host fails, cannot start it or is red by its own fault (offline, a dependency not installed, disk full, out of memory), when the two disagree (red, then green), after a red that wanted the network or a run that wrote files, and with `--confirm`. A green there is `disagreed` only on the tree the red ran on, before and after the run (an edit under either records nothing). The call exits 0 then, and its last line says which red it overruled: the red run's own `make: *** Error` stays in the output above.
- **Held host** (`kernel/host-hold.ts`): `factory slot run` tells the server whether a run on a step host reached its step's command
  (`POST /slots/:id/start`). One that did not (ssh, the image, the push, the install) is kept (its error scrubbed) in
  `step_host_start_faults` until a run on that host starts its command after it. Once the runs of 2 projects ended so, the host gets no step for 10 minutes, then one at a time as a
  trial; every further failed one holds it 10 more. A caller pinned to the host is not held. The reason stands in the waiter's line,
  in `step_placements.why` and in `factory capacity get --format json` (`slots.holds`); over 30 minutes the self-watch files it once.
- **Browser tests** (`runsBrowserTest`, `apps/cli/src/command-home.ts`): a command that starts `playwright test`, typed, through
  a `package.json` script or in a `make -n` line, leaves the mini only for a step that names its own `dockerfile`: the
  factory's image and a native step's empty home hold no browser, and a pin does not lift it. Not seen: one a script file
  or a recursive `$(MAKE)` starts.
- **Placement faults** (`apps/cli/src/remote-step.ts`): a command naming an absolute path outside its worktree (`/dev/` aside) is never offered a
  step host. Quotes are no part of a path, and a word whose path and first folder both do not exist on the mini (`/finance`, `/^##`) is none.
  Nor is a command naming an `http(s)` or `ws(s)` URL of another host (`E2E_BASE_URL=https://…`; loopback and a host from a
  variable aside): the step's container has no network. `needs: [network]` does not lift it: the CLI decides before it
  knows the step. A `make` call that names none (also inside the test-slot hook's `env … -c` wrapper) is read with
  `make -n SHELL=/usr/bin/true` (no recipe line runs; the Makefile's own `$(shell …)` still does, outside the slot), so a URL from the Makefile or the environment keeps it on the mini too;
  lines that only `echo` or `printf` are skipped (one with a command substitution is still judged). Not seen: a URL only an `export` or the program's own config names, or
  one behind a recursive `$(MAKE)`.
  A command that reads a secret (an `op://` reference, or `op` or `secrets-run` as a program in it or in a shell's `-c` line) stays on the mini too, judged by its own text only; a step that needs one inside a Makefile declares `needs: [secrets]`.
  A redirect of the whole line of a `<shell> -c` command (`> f`, `>> f`, `&> f`, `2>&1`; `apps/cli/src/redirect.ts`) is taken off and
  written on the mini from the output that streams back, so its target keeps nothing home; a redirect of one part of a line to an
  absolute path does. A shell by its path as a word of its own (`/bin/zsh -c`, how the test-slot hook wraps a typed command) travels as `bash`, and `<project> make <target>`, the name that hook gives, goes on trial like an unnamed step (`stepRuleOf`).
  Any other label is read for one declared step of the project holding the caller's directory, by the step's name or make target among
  its words (`stepNameOf`): that run is stored, sized and benched as `<project> <step>`, and takes its needs and `remote: false`, never
  `remote: true`. Two steps named, or none: the label keeps its words behind the project's name (`bun` is
  `<project> bun`) and is learned as the project's own step, which takes the needs and `remote: false` of the entries its
  words name. The recorded reason names every host that was asked. make by its path on the mini (`$(MAKE)`) travels as `make`, and only for a step declared `remote: true`: a
  Makefile wraps targets that write files that way, and nothing comes back from a host. One that could not start there (126, 127, make's `Error 126` or `Error 127` for a recipe, as for a tool the step's image has not, or all it said is that dash cannot open a script) runs on the mini; that row has
  `placement_fault`, never `disagreed`.
- **Trial** (`kernel/remote-bench.ts` `standingOf`, issue 4653): a step of an admitted project (named in `project.yaml` or not: a step it does not name has no declared need, except `mac` and `browser` where another of its steps has one and `steps.defaults` is unset: it stays on the mini, since the factory's image has no browser and a Linux run of a Mac project's command can pass by skipping what only a Mac builds) whose needs hold none of `mac`, `apple`,
  `secrets`, `services` and whose `project.yaml` entry does not say `remote: false` may try a step host without declaring `remote: true`. It is
  *proven* with two green runs off the mini since its last repo-wide disagreement (a declared step is proven by its word). Until then it is *on trial*:
  it goes off the mini only while the mini makes it wait (the rule of **The mini's places** counts), to a host with nothing else running, and never to a host a proven
  step in the mini's line waits for (that host would finish it sooner and has no room for it yet). A red off the mini is confirmed as above (unless it is a trusted red) and benches as below; a learned step with three repo-wide disagreements within a
  week (**Bench**, below) is *mini-only* for 30 days (any host), and a signal to the repo names the failing test (else the command and the end of its output).
  In a project whose steps run in no box, a learned step that writes files (any file in its worktree outside `node_modules`, `.git`, `.cache`, `.turbo`, `*.tsbuildinfo`, `.eslintcache`) on a host
  goes green there with nothing on the mini, so its run is repeated on the mini at once and the step is *mini-only* for 30 days (`disagreement.wrote`
  names the files, no signal is filed); `remote: true` is the project's word that nothing later reads them. A learned step that is red there with a failed name lookup in its output, in a container with no network, is *mini-only* the same way once its mini run is green (`disagreement.offline` keeps the line, no signal): a browser download or a call to a running host needs `needs: [network]`. A declared step is never held for 30 days, only benched. The judge's result counts (the confirming host's, or the mini's). `factory read capacity-loop` lists each
  step of the admitted projects (and every other name that ran in the window; one whose newest run was never weighed for a host reads mini-only with that run's reason) as `stepStandings`: proven, trial, benched or mini-only, with why. The step's tree match against green mini runs
  is not checked: the mini's runs do not record a tree, so two green runs off the mini stand for it.
- **Trusted red** (`kernel/remote-bench.ts` `redTrusted`): per step name and host, not per repo. When the last 8 judged reds there of
  the past 14 days were red on the mini too, the grant says so (`redCounts`) and a red is the answer, with no second run
  (`--confirm` or `FACTORY_SLOT_CONFIRM=1` runs it on the mini anyway). A red is judged when its confirming run (a second host's or the mini's) saw the same tree: green on the mini
  is `disagreed: true`, red on either is `disagreed: false`; one green ends the trust until 8 new ones agree. Every tenth trusted red is
  still confirmed (`step_costs.red_trusted` counts them). A red that looks like the host's fault (offline, a dependency
  bun could not download (`error: … downloading tarball` or `package manifest`, a 429 or 5xx) or did not find
  (`Cannot find package`: a host installs only the lockfiles of **Run**, above), disk full, out of memory, exit 125 or 137) is never
  trusted and teaches no agreement. Under `--off-mini` (a lead on another host, `factory land`'s steps) nothing confirms a
  red, so one for a dependency (a failed lookup or download, a package not found) records nothing and goes to another host;
  with none, exit 75. A relayed step (`--relayed`: a `remote: true` step of a lead on another host) is the exception: its
  red is confirmed by a second step host that takes the step at once, unless it is a trusted red. Red on both is the
  answer; green on the second, no second host, or a red only the mini could judge is exit 75, and the lead runs the step
  itself. `factory land`'s steps take no `--relayed`: their first red stays the answer.
- **Bench** (`kernel/remote-bench.ts`): a disagreement benches the step off that host only. One on a branch other than
  `master` or `main`, with no red of a same failing test on another branch (any host) in the day before it, holds runs of
  **that branch only** for an hour (issue 9888: most such reds are the branch's own change; for a red that names no test,
  any red on another branch counts, and one that names none shows nothing about a named test). A second branch's red of a
  same test within a day (further apart it is a test that fails now and then), a third branch red on the same host within six
  hours with no green run there between them, whatever failed (`BROKEN_HOST_BRANCHES`: the host is broken), one on the default branch, one whose row has no branch, or a run that wrote files or wanted the network is **repo-wide**: every branch is held
  for an hour, doubling up to seven days, and only these count for the doubling, the mini-only hold and the reset of a learned
  step's green runs; the first green run there halves it. A hold ends with the image it judged: a red on the factory's image records its revision
  (`disagreement.imageRevision`), and after `STEP_IMAGE_REVISION` is bumped it benches nothing and counts for no mini-only
  hold (a learned step goes back on trial). A red on a repo's own Dockerfile records none and ends by time only, as does a
  hold for written files.
- **Disagreement signal**: a red off the mini whose failing test (or, when none is named, test file) reaches its second disagreement files one signal per step and host to the repo, listing its failing tests. A repeat of the same step and host has the same title, so intake adds it to the open Issue. When every failing test ran under a second, or none was named, the signal reads an environment difference and gives the host's first error line (`disagreementOf`, at most five test files).

## Where the host's CPU and memory go

`bun scripts/host-cpu-split.ts measure --minutes 60 --interval 10 --out <file>` samples the process table (CPU time of every process between two snapshots, resident memory, the host's busy cores from `top`) and attributes each process by its ancestry: under a `factory slot run` it is a **test slot**; under a lead session and outside a slot it is the lead's own command (**outside slot**, by command); the lead session itself, the **factory server** (with its Postgres), **system** daemons, `kernel_task`, and the rest. A process that began and ended between two snapshots is not seen: its CPU is the line **short-lived or kernel** (host busy minus attributed). `report <file>` prints the tables. Take one hour with 15 or more leads, before and after a change.

What it says: the test slots are a twentieth of the CPU, the lead's own commands outside them a thirtieth, so moving steps to a step host lifts little of the mini's load. Memory binds first: the 12 minutes after it put the lead sessions at 4.2 GiB of resident memory by `ps` (the owner's footprint reading of 3 December, 20:14Z, was 8.3 GiB for the Claude processes, about 17 of them leads, since `ps` leaves out compressed pages), against 32 GiB of RAM and a swap file that was growing. That is why the lead aim reads memory trouble (NL67). A later 30 minutes with the same tool (18 to 21 leads, 7.2 busy cores) named the largest outside-slot item: one lead's `du -xk -d 4` over the whole home directory and `/private`, about 0.11 of the 0.16 cores the leads' own commands took outside slots; the brief's rule against `find` from `/` or `$HOME` now names `du`.

## Merging

**The landed row.** Where the branch's Issue has an open row file in this repo's plan folder, `factory land` moves it to
`done/` with `issue` and `outcome: done` in a commit of its own (`docs: move row <key> to done`), so a squash
carries it with the change and no pruning merge follows. A row the branch moved to `done/` by hand gets the two keys the
same way. Any other plan file of the range is held to `factory plan check` before the push, in every land, because CI skips
the plan files and a broken one turns every checkout's check red. It asks for no review (docs only). A move that cannot be made (the
server unreadable, `factory plan check` refusing the folder) is said on a `land: row:` line and never stops the land: a row
left open, a row of another repo and an Issue closed without a landing are `factory plan tidy`'s.

A land that leaves a line of the row's acceptance for a later one (batch 1 of several) takes `--partial "<that line>"`:
the row stays open and there is no landing handover (below), on every rerun until that range merges; the last land runs
without it and moves the row. Where that range was merged without this run (a person's merge, or a run that died
after it) and the branch has new commits, a hold file older than the pull request's `mergedAt` is dropped unless
`--partial` is given again. An Issue that
ships anyway counts its row done, so what will not be landed goes into a new plan row first.

**The landing handover.** A lead above the light row does not sit through its own landing. Just before `factory land` asks for
the merge window, it calls `factory issue hand-over` (only from a lead's session, for its own Issue; an answer it cannot get is
a no). A yes ends the verb with exit 1: the Issue queues ahead of work still to build, the leaving lead writes its handover, and
a session on the light row takes over the same worktree and branch, lands, deploys and ships (NL75). Once per Issue; a session
that cannot land gives it back with `factory issue block --hand-back`. `FACTORY_LANDING_HANDOVER=off` ends it: every lead lands
its own work, which costs its tokens and saves the wait for the next session (NL90).

**A temporary setting** carries its end and ends by itself. Write it as `<value> until <time>` (`apps/server/src/kernel/until.ts`); today only `FACTORY_LANDING_HANDOVER=off until 2027-01-04T00:00:00Z` uses this form. It ends at that instant without a restart, and until then `factory read needs` lists it under what the owner set. Before rolling back to a release from before this form, set the line back to `off`, or that release refuses to start.

Parallel leads share one master, so a lead lands its branch with `factory land` in its worktree
(`apps/cli/src/land.ts`), started with `--log <file>`, which ends the file with `rc=<exit code>`. `make check` runs locally before the
first push and after every change the lead authors; a rebase that only brings in master's commits is not re-run locally, and a conflict resolution runs only the tests of the files it changed where a CI run waits for the pushed head (with `--no-ci`, or a push repo whose checkout has no CI workflow, the repo's check: `land` names which);
CI on the rebased head is that check (NL28), except a rebase in the merge window that `make merge-disjoint` clears, which master's own run judges (NL66), or, with a `batch`, a clean one, which the batch judges ("Check tiers"). A new migration takes the next free number, past master's newest (`make check` prints it;
`scripts/merge-guard.ts --next-migration` too); one master takes first needs no hand rename: `land` renumbers it after its rebase (the rebase row).

The verb reads the ship mode from the default branch's `project.yaml` (`origin/<default>`, the file `merge:` is read from; a branch's own copy is ignored), else from the repo's host-local project file, which applies only where the default branch has no `project.yaml` (`docs/project.md` "A host-local file"). `ship:` with any `via: pr` lands by pull request; only `via: push` pushes to the default branch. With no file, or no `ship:` in it, GitHub's rules for the base branch decide (`gh api …/rules/branches/<base>`, the repo's own account): a `pull_request`, `required_status_checks` or `merge_queue` rule lands by pull request, none (or a plan with no rulesets) pushes, and an unreadable answer refuses, because an account that may bypass a rule would push past it. `--pr <n>` chooses the pull request there too, and without it a remote that is a local path pushes. A push repo (not a plan-only range) has no CI before its push: after a rebase that moved the head (owed as `factory-check-owed` in the git dir until the check passes or the head is pushed, so a rerun after a red check runs it again), `land` runs the repo's full check (`checks.full`, else `make check`) on it (as `--no-ci`), or `checks.fast` where the default branch's file (the branch's own copy is ignored) states `checks.ci: true`, the head holds the `ciWorkflow` file and the base is the default branch (CI runs the full gate on the push; the `check:` line names the tier; `--no-ci` itself keeps the full one), and refuses a default branch whose last finished CI run is red, unless `--allow-red` (a remote that is a local path has no CI runs to read: that read is skipped, and the land says so). That choice is `land`'s alone: the server still reads such a project as `via: push`, so its ship and Watch ask no CI of the pull request. Classic branch protection is not in that answer: the push it rejects names `gh pr create` and `factory land --pr <n>`. Who merges is the file's `merge` (`projectMerger` in the contract: unset is `person` for a host-local file, `factory` for a committed one or none). A member of a home project (`members` in the home's host-local file, found from a clone further up the path; `docs/project.md`) with no file of its own takes its entry instead: `dependabot` when GitHub names `app/dependabot` the author of the branch's open pull request, else `merge`. The fetch of `origin/<default>` that reads it is tried three times (2 s, then 5 s apart); where all fail, `land` prints one `merge:` line naming git's error and reads who merges from the last fetched copy: a committed file there says (an unset `merge` is `factory`), no committed file there is `person`, and a copy that may be old never grants the admin merge or the plan-only push. `person` always lands by pull request, whatever `ship:` says; once the head is green and the repo's own guard has run, and before the lock is asked for, `land` reads the pull request's review decision. Not `APPROVED`: it records the wait itself (`factory issue defer issue_<n> --attempt <a> --review <pull request>`, the Issue and attempt read from the branch name), prints it and exits 0 holding no window; the Issue then waits on others and its place is free, and the lead runs `land` again when woken. `factory` merges as below. **A range of plan files and Markdown docs only** (`isPlanOnly` in `packages/contract/src/plan-only.ts`: `docs/plan.yaml`, a YAML file under `docs/plan/`, and a `.md` file that is no agent instruction by the review route's own pattern (an `.mdx` page is compiled by its site's build, so it takes the pull request): AGENTS, CLAUDE, SKILL, REVIEW, `rules/`, `skills/`, `agents/`, `.claude/`) skips the pull request and CI wherever the factory merges (`merge: factory`; a `merge: person` repo and `--pr` keep the pull request): `land` rebases, checks the review (tier none), runs `factory plan check <file>` on each plan file of the range and `make docs-check` when the range holds Markdown beyond the plan folder's files and the Makefile has that rule, and the repo's format check (the `format:check` or `fmt:check` package script; else, where the Makefile checks with `bun fmt --check`, that formatter on the range's files; neither: none. `apps/cli/src/format-check.ts`), then `make public-scan` on every such range, YAML only too, where the Makefile has that rule (a problem refuses, naming the file; a public-scan finding is amended or squashed out of the range's commits, as the scan reads the tree only and the push would publish the older commit), and pushes HEAD to the base, inside the merge window unless the range is plan folder files alone ("A push of plan files goes in beside a held window" below): no branch push, no pull request, no CI wait, no merge guard, and it also works from the base branch itself with commits ahead. It prints one `plan-only:` line saying so. CI still runs on the push to the base as a backstop and nothing waits for it. A push GitHub refuses (a rule that demands a pull request) refuses with the pull-request commands as next step. In a repo that ships by push, a range of plan folder files alone (`isPlanFolderOnly`: a `.yaml` file under `docs/plan/` or a `docs/plan/<plan>/plan.md`, each read by `factory plan check`) lands the same way after a moved base: the plan check, the format check and `make public-scan`, no check of the repo and no `make docs-check`; a plan folder range's rebase also runs no renumber or regenerate. Any other range there, other Markdown included, keeps its check. `factory plan put` (docs/plan.md) lands one row through this from a temporary worktree. Any other path in the range is the pull-request route as below. It runs, partly before and partly inside the repo's merge window:

| Step | Pull request | Push |
|-|-|-|
| lock | the merge lock of `merge-lock` (`<project>.merge.lock`, a queue by request time: the wait is up to 90 min from the last time the line ahead moved, then exit 75), asked for only after the head is proven green (the steps below marked "before the lock"); the branch is rebased before the lock is asked for, and the wait looks at the default branch every 60 s, rebases again when it moved and checks the review of the new range, so a conflict or a range that needs a review ends the wait at once (a failed review read waits on); while it waits it stacks on the land ahead ("One run for a batch of lands" below) | same |
| rebase | (also before the lock and during its wait) `git fetch`, `git rebase origin/<default>` with the plan merge driver (before it, a tracked file edited since the start refuses with its name, and is left as it is), `factory plan check` where `.gitattributes` declares `merge=plan`; a range holding a merge that brings in history the base lacks (a side branch, an imported repository) is rebased with `--rebase-merges` and undone, with a refusal, where the head is then not the old change replayed on the base (the merge commit held content of its own); a merge of the base into the branch is flattened as ever where the range holds no such merge, and kept beside one; agw matches no remade merge commit, so one followed or preceded by other commits asks for its review again; a conflict aborts the rebase and refuses; a rebase that moves a lockfile leaves `factory-install-owed` in the git dir, which the check pays with the locked install (`bun install --frozen-lockfile` and its kin, in no test slot) and removes; then `make merge-renumber` where the Makefile has the rule (`scripts/merge-guard.ts --renumber`: `<from> <to>` per added migration whose number is taken, repeated or below master's newest, and every later one of the branch): each rename is made inside the commits that hold the file (`git rebase --exec`, `git mv`, amend), so no commit is added; the review check then keeps the review when `pre`, the rebased head before the renames, is covered and each commit pair differs by those renames at 100% similarity and nothing else (an unreadable or failed rename leaves the number for the guard to refuse); a later rebase starts again from `pre` (unless a regenerate commit sits on the renamed head: the `.regenerated` record then carries the renames), and the record (`factory-reviewed-tip/<issue>.renamed` in the git dir) lets a land run again keep the review; where the Makefile has `merge-regenerate`, the rebase takes the base's side of every file `.gitattributes` marks `merge=generated`, then runs the rule and commits what it wrote among those files (`chore: regenerate after rebase`; a failed rule or a change to any other file refuses); a file a person writes that holds generated blocks (`<!-- name:start -->` or `:begin` to `<!-- name:end -->`) is marked `merge=generated-blocks`: its merge driver (`factory plan merge-blocks`, run from the install's `current` link so a deploy that prunes the land's own release takes nothing from it) takes the base's blocks and merges what was written, so only that can conflict, and the rule may change its blocks only; the review check keeps the review when the range as it stood before the rebase is covered and the head differs from that change replayed on the base only in marked files, inside those blocks (and the renames above); the hand-resolved-conflict keep below leaves out that commit and the marked files; the record is `factory-reviewed-tip/<issue>.regenerated`; a `.basalt/record.txt` that both the range and the base changed is such a file with no attribute and no rule: the rebase takes the base's side and `basalt-ui lint --stats` rewrites it in its install root (the CLI from that directory or above, else from a workspace package; none installed: it conflicts as any file), after the locked install where the rebase moved a lockfile; a review kept this way, or across the renames alone, is also appended to `factory-reviewed-tip/<issue>.accepted`, which stays after the land: the ship's review read asks agw about the reviewed range again, runs the same rule (`differsByGeneratedOnly`, `packages/contract`) and records the review as covered (it matches the land's own commits, so a rebase merge, which copies them, stays uncovered) | same |
| review | before the lock, after each rebase during its wait, and again inside it: `agw review covered` on the range: a commit uncovered at standard or deep refuses with the `/review` command. agw matches a rebased commit by patch and by replaying the reviewed change, so a conflict-free rebase keeps its review, and so does a hand-resolved conflict (`conflictOnly`, `packages/contract`; such a keep is appended to the same `.accepted` file, and the ship's review read runs the rule again): a `stale` range keeps the review of the tip last pushed to the branch when its own range is covered, the commit subjects are the same, and every file of HEAD is that tip's change replayed on the base (`git merge-file`) with each conflict settled as one side or both, never as text of the resolver and never with a settled hunk of the base dropped (a file only one side changed is that side's), and its mode is the replay's; only the final tree of the range is compared, so a range of several commits keeps its review only where the merge method is squash; a `stale` refusal says whether the range had its reviews before this run's rebase (then the rebase changed the commit) or the commit was made or changed after its review, and names the review jobs | same |
| push | before the lock: `git push --force-with-lease` (skipped when origin has the head, or the change is already green, below), then `gh pr create --base <default> --head <branch>` when the branch has no pull request (title and body from the one authored commit beside land's regenerate commit, else `--fill`) (`--pr <n>` that names none refuses); an open one takes the title and body of a single commit when they still equal the commit this push replaced (a text edited by hand stays); inside the lock again only when origin does not have the head. Both columns push the checked sha (`<sha>:refs/heads/<branch>`), never a ref name, which a pre-push hook can move under git; the land refuses a HEAD that is not that sha before the push and after it, and a branch origin does not hold at that sha after it (in a push repo the default branch then has the checked sha alone) | `git push origin <sha>:refs/heads/<default>` |
| ci | the pull request shows the head, then every check's bucket is `pass` or `skipping` with at least one `pass`, and the newest non-cancelled run of the repo's CI workflow on the head (`ciWorkflow` in `project.yaml`, default `ci.yml`, or the one workflow file of a checkout that has no `ci.yml` (`ci.yml` stated or not): `gh run list --workflow <ciWorkflow> --commit <head>`, the run `make merge-guard` reads, told the name as `MERGE_GUARD_WORKFLOW`; an empty list is no proof alone: the head's checks link to their runs, and one read by id as that workflow's run of this head counts, since a GitHub Actions outage empties the list while the run reads fine) is completed `success`, read green twice in a row (another service's or another workflow's status can pass before CI registers, so the wait goes on while that run is queued or running); the wait runs on the pushed head before the lock is asked for (none for a change already green, below), and inside the lock a head read green before it and unchanged by the rebase needs one confirming read, while a default branch that moved during the wait is a new head and costs one more full wait there (unless `make merge-disjoint` clears it: the guard row); a `fail` or `cancel` refuses with the checks (with no `fail` among them, the window report says `ci-wait`, not `ci`), a completed non-success run of that workflow refuses with its url, a head whose checks all passed but that has no run of that workflow 3 min on refuses, naming it and the files in `.github/workflows` (a base whose CI has another name, such as a frozen branch's: set `ciWorkflow`), no check after 3 min refuses (`--no-ci` for a head every workflow's path filter skips: the full check (`checks.full`, else `make check`) on the rebased head before the push, no CI wait, no guard), 45 min refuses, not counting the time the checks only queue for a runner (one is `QUEUED` and none `IN_PROGRESS`), which refuses on its own after 4 h; a repo whose `ship:` is `via: push` owes no run where neither the head nor the base holds a workflow file: the checks that report still gate the land, and a head with no check at all settles green after the confirming reads (this replaces the 3 min no-check refusal and the at-least-one-pass rule above for that case) | none |
| guard | `make merge-guard` where the Makefile `make` reads (`GNUmakefile`, else `makefile`, else `Makefile`) has the rule (read from the file, as the brief reads it, by one rule: `packages/contract/src/landing.ts`, which the hygiene pass's landing and `scripts/merge-guard.ts` read too; one that only includes another file asks `LC_ALL=C make -n merge-guard`, and a failure other than the absent target refuses); else the same rule: the head contains the default branch, which is not red (the last judged run of the `ciWorkflow` file where the branch holds it, so a red scheduled scan does not count, and where a push to the branch does not start that file, of each workflow a push does start (`baseRunWorkflows`); else of any live workflow, and the refusal names which; in a repo with a `batch`, its batch workflow (`batch.workflow`, default `full.yml`) stands in for the CI workflow, a run of it `factory read batch-verdict` calls `flaky` is green, and its red refuses only once the first red run of the streak ended 2 hours ago or longer (NL111)); where the repo has its own rule it runs once before the lock too, for a head pushed there (a taken migration number or a red default branch refuses there, holding no window; a default branch that moved during the CI wait skips that run, the window rebases onto it) and again inside it. Inside the window, a head the rebase moved off the proven one is first asked of `make merge-disjoint` where the Makefile has that rule: clear (with the pull request showing the head) merges with neither the ci step nor this guard, cancels that head's unfinished runs (below) and the window report says `ci: skipped-disjoint`; anything else, `--allow-red`, `--no-ci` and a project that states `merge: factory` (its `--admin` retry below needs a head with green CI) go on as above (NL66). A head whose tree a run on top of other lands proved takes neither the ci step nor the repo's guard, which reads CI on the exact sha: the built-in rule (contains the default branch, which is not red) is held, and the report says `ci: proven-tree` (its own run) or `ci: batch-tree` (the run of its batch's top; NL83, NL89); a default branch that moves past the head while the window waits is rebased onto once more, and `make merge-disjoint` decides between a merge on the green run and one more CI wait, a second move refusing | the same proof stands for the check; the default branch must not be red |
| merge | `gh pr merge --<method> --match-head-commit <head>` by the method GitHub allows (squash, then rebase, then merge; `--method` overrides). A repo that releases from commit subjects (a semantic-release config file at the root, or `release` in `package.json`) is rebased where GitHub allows it and the branch has no merge commit, so every subject lands as written; a squash there is named `<typed subject> (#n)` from the range's commits, and refused when none is `type: subject`; a project file that states `merge: factory` (the unset default does not, nor does a read of a copy that could not be fetched; a committed file is read from the default branch, so a branch cannot grant itself the admin merge) retries a merge refused with the review decision `REVIEW_REQUIRED` with `--admin` and says so; `CHANGES_REQUESTED`, an unreadable decision and every other refusal stay refusals, and the head's CI was already proven green by `land` itself, on that sha or on the same tree (`ci: proven-tree`; such a project never skips the head's CI by `make merge-disjoint`); for `merge: person` it is never `--admin`, and a refused merge whose review decision still requires an approval names `factory issue defer --review`; before any of that, a failed `gh pr merge` re-reads the pull request (a few times after a server error): `MERGED` at this head is a landed merge and goes on to the report | none |
| report | the landed commits on stdout; a landed range that is not the checked head's own shas (a squash, merge commit or rebase merge of it) is appended to the Issue's `.accepted` file for the ship's review read; unless the base gained the checked range and nothing else, on the base the window's review check passed on and with the checked head's tree (one commit, or as many as the range holds; that check then stands for it), a landed commit `agw review covered` lists uncovered with the `/review` command for it; a failed fetch after the merge is a warning, never exit 1 | the landed commits |

**A change already green (NL86).** Where the pull request's pushed head has a green run of `ciWorkflow` and green checks, and
git replays that head on the fetched default branch with no conflict and no merge driver into exactly the rebased head's tree,
`land` neither pushes nor waits before the line: it prints `line: on the green run <url> of <head>: …` and asks for the lock. So a
hand-resolved conflict, a renumbered migration, a regenerated file, a new commit, a red or unfinished last run, `--no-ci` and
`merge: person` (a push after the approval could dismiss it) are pushed and proven before the line, as is a branch with no pull
request. A rebase during the wait pushes nothing either, bar the run of a batch's top. The window then pushes the head
and merges it only on a green run of its own tree, `proven-tree`, `batch-tree` or `skipped-disjoint`; `make merge-disjoint` judges the move
since that earlier green head. The repo's `make merge-guard` does not run before the lock, since the unpushed head has no run;
a red default branch still refuses there.

**Proven on the step hosts while CI queues (NL88).** A project may name its full gate as steps, `checks.offMini` in the default
branch's `project.yaml`: each entry a step of `steps` with `remote: true`, its variables after the name, or
`{ step, jobs }` with the names of the CI jobs that hold the same tests (a step whose tests are spread over two jobs names
both). The proof is counted per step:

- **Start.** A step starts once one of its CI jobs has waited for a runner for 3 minutes (`FACTORY_LAND_PROVE_AFTER_MS`,
  counted per job), as `factory slot run --off-mini` in a worktree detached on the head (`.claude/worktrees/land-proof-*`,
  removed afterwards). An entry with no job starts once any check of the head has waited that long.
- **Proven.** A step is proven when all its CI jobs are green on the head, or its run on a step host is. Once every step is,
  and at least one by a step host, the head merges with `ci: step-hosts` and the unfinished CI run is cancelled. A step whose
  CI jobs turn green first is stopped; a whole CI run green first ends the wait as ever.
- **Red.** A red CI job refuses. A red step on a step host refuses nothing: its last lines are printed and the step is left to
  its CI jobs. So is a step no host judged (none would take it, the host failed it, its memory or run limit, no slot within
  the wait, a server still away after its restart wait of 90 s); `--off-mini` never runs on the mini and exits 75 there.
  A step with no CI job that ends red or unjudged stops the others: CI alone is waited for.

No step starts for a fork's head, under `--allow-red` or `--no-ci`, where a person merges or the factory merges as admin, or
where the base requires a status check on the merged head. `make merge-disjoint` asks for green CI on the earlier head, which
this proof has not: a head the window moved is proven again, and the steps then start at the first queued read. The repo's
`make merge-guard` runs as ever, told the proven tree in `MERGE_GUARD_PROVEN_TREE`: this repo's guard then asks for no CI on a
head with that tree and holds its other rules, the migration numbers among them. A repo naming `checks.offMini` has a guard
that reads the variable, or none (`land` then holds that the head contains the default branch, which is not red); one that does
not read it refuses such a head. `FACTORY_LAND_OFF_MINI=0` turns it off for one call.

**One run for a batch of lands (NL83, NL89).** A land in the window writes the rebased head it has (branch, commit, tree, the
tree it sits on) to `<project>.merge.heads/<entry>` beside the line (`apps/cli/src/merge-heads.ts`), and so does every waiting
land that stacked on it: it replays its own commits, with the window's own rebase, on the head of the nearest land ahead that
takes part, and pushes nothing. The work tree is on a detached HEAD meanwhile and the branch keeps the lead's commits alone;
`factory-standing` in the git dir names the branch, so a land that was killed there is put back by the next one.

- Up to four lands in a batch, the holder of the window among them. The holder declares them in `<project>.merge.heads.batch`, and only the
  last one, the top, runs: the push and CI of its pull request, or the push repo's check through the test slots. Where the holder
  needs a run anyway it waits up to 90 s (`FACTORY_LAND_GATHER_MS`) for the lands behind to stack; where its head is already
  proven it merges, and lands that stack during its own run are declared beside it.
- **Green** proves the tree the default branch has after all of them. They merge in line order: each rebases in its window, and
  where the tree is the one it stacked and every later member still stands where it did, it merges with no run of its own
  (`ci: batch-tree`; the top, which ran, reports `ci: proven-tree`). Where the batch's green came from the step hosts beside a queued
  CI, all of them report `ci: step-hosts`. The trees between are not tested one by one.
- **Red** halves the batch: the holder declares the first half of the suspects, whose top runs, until the land that breaks it
  is known. The others keep their place.
- **The breaking land leaves at once.** Every CI verdict of a pull request's head is written by tree to
  `<project>.merge.trees/` beside the line (a failed check or run with its job, the log's last lines and the run's address; a
  green clears it; a cancel, a timeout, a red step on a step host or a push repo's local check writes nothing). A waiting land
  whose stacked tree is red while the tree under it is green (judged so, or what the default branch holds) is refused with
  them while it waits, holding no window. Where the tree under it is red or unjudged it keeps its place.
- **A red says who else has its tests.** Under the end of a failed job's log, land prints one `ci:` line for each of the
  first three tests the whole log names (`failedTests`): on how many other branches it was red in 24 hours, since when,
  which Issue has it and how often a rerun went green (`factory read test-failures`, `apps/cli/src/land-ci-reds.ts`). One
  try of 3 s each; a read that fails says so in a line and changes neither the refusal nor the exit code. A name can be 15
  minutes late, the CI ledger's beat. The lines are part of the recorded failure, so a tree that is not run again prints them too.
- **A red tree is not run again in the window:** a land whose rebased head has one is refused with the recorded failure, and
  the top of a batch does not push it. Run again, `land` proves such a head before the line, so a flake costs one more CI;
  where the pull request already holds that head, it reads the same run, which only `gh run rerun --failed <run id>` turns green.
- **One batch runs ahead.** While a batch's run is going or its members merge, the lands stacked on its top form the next
  one (`next` in the batch file, up to four, so eight lands stack). Its top runs at once; it waits for late stackers as above.
  When the first batch's top merges green, the next takes its place with whatever its run has said, so a green one merges with
  no run in a window. A red first batch, or a land ahead that leaves, drops it: its top cancels its run, the CI run too, and stacks again. No next batch
  while a red is being halved, or while a land the first batch let go past still waits.
- While a batch merges, its members go in their order past an older land that is not in it, and the others wait for them.
- **A waiter that is no land**, such as a release through `factory merge-lock`, publishes no head, so it says `out` on entering the
  line: the lands behind it stack on the land ahead of it and the batch holds both. A batch that lets it go past records it,
  and no other batch is declared while it still waits, so the release gets the window.
- **Left out** (the stack is built without it): a conflict with the change ahead, a status check required on the merged sha (a
  ruleset or classic protection; GitHub would refuse the merge), `--allow-red`, `--no-ci`, a plan-only range, `merge: person`.
- **A push of plan files goes in beside a held window.** A range of plan folder files alone (`isPlanFolderOnly`) takes no merge window, so it lands while another landing holds it and waits for CI. It runs plan check, format check and `make public-scan`, then pushes the checked head, and asks for no lead hand-over. Markdown beside the plan folder keeps the window. One such push runs per repo: the lock `<project>.plans.push` is held from rebase to push. If the push is rejected because the base moved, it rebases, checks and pushes again, three times at most; any other rejection refuses at once. The window holder rebases past such moves, however many; they do not count toward its one-move limit. Where the base takes a proof of the tree, it then merges on the tree CI (in a push repo, its own check) already proved, without a second run. A plan file the holder also changed gives it a full CI run.
- **A move of the plan folder alone keeps the proof.** Where the default branch moved under a batch or a stacked head by plan-folder files alone
  (`isPlanFolderOnly`), the lands behind stay on their stack, and a land in the window rebases, runs its plan checks and merges
  on the proof it had, if the new head differs from the proven tree by the same paths and blobs as the move. A plan file the
  land changed itself that the move changed too is another blob: it runs. On the default branch such a member, the top too,
  stands on the top's run (`scripts/ci-proven.ts`): both may differ from it in plan files, the member in none its pull request
  changes.
- A member that leaves the line, restacks or finds another tree on the default branch (any other push by hand) ends the batch from
  there: the rest goes on as any moved head, stacked and run again. A land that leaves between two merges can leave on the
  default branch a tree no run saw; the next head is tested on it.
- A land that ends without its merge puts its pull request's branch back on the head it had before; after a kill the next land
  does (`factory-pushed-over` in the git dir).
- On `ci: proven-tree` and `ci: batch-tree` a repo naming `checks.offMini` runs its `make merge-guard` with `MERGE_GUARD_PROVEN_TREE` set to that tree (NL88 below), so the migration-number checks hold. In any other repo `land` does not run the guard, which would ask for CI on the head's sha: it holds that the head contains the default branch, which is not red.

After a merge that took no CI from the head pushed last (`ci: proven-tree`, `ci: batch-tree`, `ci: skipped-disjoint`, `ci: step-hosts`), `land` cancels the `pull_request` runs of exactly that sha that were unfinished just before the merge (`gh run cancel`), so they hold no hosted runner; a run the merge itself starts is not among them, and a failed list or cancel is one line, never a refusal. A head this land pushed that had no unfinished run before the merge is looked for again once the merge window is released: GitHub lists a push's run a moment late, so the runs are read at once and every 3 s for at most 30 s (`FACTORY_LAND_LATE_RUN_MS`, `FACTORY_LAND_LATE_RUN_GAP_MS`); an unfinished run created before the merge was asked is cancelled, one created after it is left alone, and the look ends with one line when no unfinished run is listed.

The default branch's own run after the merge costs one job, not nine, when the merged tree is the head's: `land` merges only a head that contains the default branch and has a green `ci.yml` run, or one whose tree is green, so `proven` stands on that run. `make merge-guard` on a branch rebased onto that commit reads the run's `success` and does not call the default branch red; a red default branch runs the full gate on the next push, and so does any commit with a tree its head did not have. A head merged on a proven tree has no finished run of its own, and `proven` then stands on the green run of the commit that proved the tree. A batch's member below its top (`ci: batch-tree`) has a tree no run had, so it stands on the top's run when a green, whole-matrix `pull_request` run's head carries a commit of exactly that tree and a later `master` commit has exactly that head's tree. A head that holds the member's merged commit does not count, because a head built after the land has it too. The top merges last, so the job asks for that `master` commit every 10 s for at most 3 minutes. The summary names the batch member and the top's run.

A fix for a branch that is not the default (production runs from `v1` until a cutover) lands where its pull request is aimed: the base is `--base <branch>`, else the pull request's base, else origin's default, and the rebase, the CI guard and `make merge-guard` (`MERGE_GUARD_BASE`) all read it. `land` prints `factory issue ship <id> --base <branch>` when the base is not the default: the ship reads the landed commits, review ranges and `landedAt` against `origin/<branch>`, records the base on its commits evidence, and the Watch's checkout sync and scratch worktree follow it. The Watch's window, targets and probes (and the ship gate's deploy mode, paths and CI) come from `origin/<branch>`'s own committed `project.yaml`, so a base is never asked for a target only the default branch's `project.yaml` names; a ship whose base file git cannot read is refused; a base with no file that parses is read like the default branch. Unset, everything reads the default branch as before.

Work that landed in another repo than the Issue's (a row filed against one repo, built in its neighbour with `factory land --project <name>`) ships with `factory issue ship <id> --repo <name> --commit <sha>`. The name is a repo inside the allowed roots, never a path. Git, the review, CI, the deploy check and the Watch read that repo's main checkout, and the commits evidence records the name. No branch or cut of the Issue exists there, so the ship names its commits and one made before the Issue was filed is refused. The record carries no landed range, since what reads it traces later fixes in the Issue's own repo, and such a Watch neither takes nor gives a verify baseline. A work repo is refused for an Issue that is not in one: the read token's redaction follows the Issue's repo.

A refusal is exit 1 with `land: <step>: refused: <why>` and `land: next: <command>`, the lock released and nothing
merged. A refusal of a step that asked GitHub (a failed `gh` command, the merge guard, a CI wait that ran out) reads
`gh api -i rate_limit`, body and headers, and the headers of one Actions request (GitHub keeps more than one `core` window, by endpoint, and its replicas disagree): a `core` or `graphql` budget that any of them shows as used up is named with its reset time, and the next command is to land again after it
(a limit `gh` only words, with no used-up budget listed, is named as a secondary one).

Every step is safe to repeat, so a second run resumes (a rebased branch is not rebased again, a pushed head is not
pushed again, a merged pull request prints its commit and exits 0 while `HEAD` has nothing it did not land: `HEAD` is its head or behind it, or the base holds it). With commits it did not land (a fix forward on the same branch, on top of the merged head or reset to the base) `land` opens the next pull request; after a squash it replays only what follows the merged head (`git rebase --onto`), and `--pr` naming the merged one is refused. A ship that names no commit finds every landing of such a branch from the heads `land` recorded (`factory-landed/<issue>` under the repo's git directory). It does not deploy and does not ship. A remote that is
not GitHub is refused with the by-hand steps. `FACTORY_LAND_POLL_MS` (15 s), `FACTORY_LAND_NO_RUN_MS` and
`FACTORY_LAND_CI_MINUTES` and `FACTORY_LAND_QUEUE_MINUTES` tune the CI wait and its queue bound; the CI poll gap grows from the first to four times `FACTORY_LAND_POLL_MS` (60 s after twelve reads) and jumps to that cap after a rate-limited read; after a green read it is the first gap again, as the merge waits for that second read with the window held, because every land on the host shares one GitHub token's budget; `FACTORY_LAND_REBASE_POLL_MS` (60 s) sets how often the wait for the lock looks for a moved default branch. `land` sets `FACTORY_LANDING` to `window` on the check it runs while it holds the merge window and to `line` on one it runs while it proves its head in line; a repo's lock script may let a `window` or `line` run go first, and a check a lead starts by hand has no value. Beside `line`, the run of a batch's top also gets `FACTORY_LANDING_TOP`, which `factory slot run` reads at each request: while a held window waits on that run, its slot is asked for as the window's own step (NL85).

The lock is `factory merge-lock --project <repo> -- <cmd>`'s (`apps/cli/src/deploy-lock.ts`, the deploy lock's mechanism
under `<project>.merge.lock`, closed, and a queue: a waiter leaves an entry in `<project>.merge.queue` beside it (a file named by its request time and pid, holding its pid and start time, written under a dot name and renamed in), takes the lock only when no live entry is older (a batch's members may pass the older lands that are out of it, once: NL89), prints its place in line and, once it has the window after a wait, the time it got it (until then others merge, so a command reads the head inside the window), and an entry whose process is dead is removed by whoever sees it; the 90 minutes (`FACTORY_MERGE_LOCK_WAIT_MS`) count from the last time the line ahead moved or the window changed hands, so a waiter behind a moving line is never given up on; an unreadable line directory or entry is exit 75; the finished window is reported to `POST /merge-windows` afterwards, best effort, and
never changes the lock or the exit code; `land`'s report also names `step` (what refused it, `lock` for a window never held, else null), `head`, `allowRed`, `noCi` and `enteredGreen`, and `ci: skipped-disjoint`, `ci: proven-tree`, `ci: batch-tree` or `ci: step-hosts` after a merge that took no CI run on its own head; a refusal before the lock holds no window and is not reported; a server without those fields only loses them); `merge-lock` stays for a pass that lands by its own steps (the hygiene fix).
With several leads a CI run (5.3 min p50, 6.2 p90 over 167 runs from 2026-11-13, before the shards were rebalanced)
outlasts the gap between merges, so unserialised leads rebased against each other forever (NL29).

The guard refuses, with the reason: a branch that does not contain `origin/master`, a new migration whose number master (or
the branch) already uses or that sorts before master's newest (the migrator would refuse it at the deploy), a head with no finished green CI run on its exact sha (bar the tree `land` proved, on the step hosts or on top of the land ahead, `MERGE_GUARD_PROVEN_TREE`, NL88 and NL83), and a master whose last finished CI run (the `ciWorkflow` file's; where a push to master does not start that file, its check having moved into a deploy workflow, the last run of each workflow a push does start; `factory land` without the rule and the hygiene pass read every live workflow where the branch holds no such file) is
red (a cancelled run was superseded and a skipped one judged nothing, so both are passed over, as is a red run none of
whose open jobs reached a step, such as one no hosted runner took; the hygiene pass's landing and `factory land` read the red-run rule from `packages/contract/src/landing.ts`, and both count only runs of a workflow whose file is on the default branch (a deleted workflow's run judges nothing); an unreadable `gh` refuses too; a master run still running is not a
refusal). `factory land --allow-red` (`MERGE_GUARD_ARGS=--allow-red`) is for the one change that fixes a red master and
never skips the head's CI.
On a red master (a batch repo's red inside its 2 hours too, NL111) that landing, its own head green, takes the first place in the merge line behind the holder, and a landing without the flag starts no CI run while it stands there (it waits unpushed, or keeps its place).

## Deploy

`make deploy`, `make rollback` and `make verify` act on the mini only; `DRY_RUN=1` prints the plan of a deploy or rollback (`make verify` has none and writes a probe mark and the views), `FACTORY_REF=<branch>`
proves a branch live before it is merged.
From a lead on a lead host, `factory deploy-lock … make deploy` carries no variable: with `DRY_RUN`, `FACTORY_REF` or `FACTORY_DEPLOY_FORCE` set it is refused and nothing runs.

With no `FACTORY_REF`, `make deploy` and `make verify` take master. Where `project.yaml` on master states `deploy.cadence` and origin has the branch `green` (the last commit all tests passed on, `docs/project.md` "batch"), they take `green` (`scripts/release-ref.sh`); a dry run reads the tracking refs of its checkout and asks no remote.

- A rollback target is started up to `RESTART_ATTEMPTS` (3) times, `RESTART_PAUSE_SECS` (20) apart, before the deploy gives
  up and removes the plist: a Postgres lock timeout at start (issue 830) clears by itself.
- A deploy whose commit is live and healthy restarts nothing, unless the settings file (`~/.config/factory/env`) changed since the release started: then it restarts and says why (`FACTORY_DEPLOY_FORCE=1` restarts anyway). It builds the newer commit when master moved during its build (`DEPLOY_ROUNDS`, 3), and dry-runs the
  pending migrations in a rolled-back transaction before it stops anything.
- A release boots on a schema that is ahead of it (applied migrations past its newest file) and says which in its boot
  line; `make rollback` prints the same line from the previous release's check before it stops anything, and refuses when
  that release would not boot. Nothing is undone: there are no down migrations.
- A migration that drops or renames ships one release after the code that stopped using it, and says `-- contract: <file of its expand>` in its first line: where the factory releases on a cadence, a release that holds both is refused.
- A rollback past a release that added a key to `project.yaml`, a host-local project file or a setting: first take the key out of every file that names it and wait for the sync, since the earlier release refuses it.
  Before rolling back past the release that added `leads` to a host entry of `FACTORY_STEP_HOSTS`, remove it from the setting. The earlier release refuses the key.
- A branch with a pending migration is never proven with `FACTORY_REF`.
- It writes `unreachable_s=N stopped_s=N started_s=N load_down=N load_up=N` on its `deploys.log` end line (`factory read
  throughput`, `deploys.days` sums the first). The other two seconds split it: the old process told to stop to gone, then
  to `/health` ok. The last two are the one-minute load at the stop and at `/health` ok, so a slow boot reads from the log.
  The old server's `drain: step "…" took N s` and `drained in N ms` lines and the new one's `listening … (boot N s: lock, migrations, rest)` lines in
  `~/Library/Logs/software-factory.out.log` split those further.
- A stop waits for the job to be unloaded and for the wrapper and the server (the one holder of the database lock), not for
  what the server started: such a process is left running, named in the deploy's output (pid and program name, never its
  arguments) and counted as `left_running=N` on the end line (absent: none seen; the stop looks every 0.2 s while the server lives).
- Both plists carry `ProcessType` Interactive, the band herdr-core and the leads' processes run in, so the server is not
  throttled below the work it controls.
- The health wait is `HEALTH_WAIT_SECS` (180). Before it stops anything, a deploy or rollback waits up to `LOAD_WAIT_SECS`
  (600) for the one-minute load to fall to `LOAD_MAX` (8 per core, 0 = off) and otherwise refuses with the live service
  untouched (issue 885: at load 200+ the new release and its rollback both missed 60 s).
- After a lost disk the steps are in the vps repo, `docs/disaster-recovery.md`, "The mini: its Postgres and the factory's files"; never start the factory on an old dump before reading them.

## Lead hosts

`scripts/lead-kit.ts` puts two things on every step host whose entry has `leads`; `--host <name>` does the same for one named
step host that has none yet. `make deploy` and `make rollback` start it in the background once the release is healthy, so its
failure never fails them; it writes to `~/Library/Logs/factory-lead-kit.log`. A lead host is checked after it has its kit
(below, "The check").

- **The image** `factory-lead:<hash>` (`deploy/leads/Dockerfile`), built on the host on the step image. The hash covers the
  Dockerfile, the node pin, the mini's Claude Code version and the release's `@playwright/test`, so it is rebuilt only when one of
  them changes. A first build takes minutes. It holds Chromium's system libraries and no browser: a repo's
  `bunx playwright install chromium` puts the one it pins into the host's `cache/ms-playwright`, which its leads share.
- **The kit** `~/factory-leads/kit/<sha>/`, mounted read-only into a lead: `bin/factory` compiled for the host's platform,
  `config/roles.json`, `claude/` (the agent files, made by `scripts/lead-bundle.sh` of the dotfiles checkout, so a skill change
  reaches leads at the next factory deploy), `login.sh`, and in `bin/` the shims of `deploy/leads/shims/`.
- **Programs of the mini** (`factory relay <program> -- <argv>`, one shim each): the allow list is one table,
  `PROGRAMS` in `apps/server/src/domains/leads/relay.ts`, and a new program is one entry there, one shim and its name in
  `scripts/lead-kit.ts`. No credential goes to the host, and an argument starting with `@` is refused for every program.
  - `gh`: `run view|list|watch|rerun`, `pr view|list|checks|diff`, `pr edit` of the attempt's own pull request,
    `workflow run`, `api` as a GET under the lead's repo. The server adds `--repo` from the origin of the mini's checkout;
    a lead's own `-R` is refused. `--jq` of gh reads its process environment, so gh and rollhook get one made from nothing
    (`relayEnv`), never the server's.
  - `rollhook`: its read verbs. gh and rollhook stream (`RelayEvent` lines) and end after 5 minutes, a watch after an hour.
  - `make verify` and `verify-*`: a request like land's (`app/lead-requests.ts`), run as `make -C <twin>` at the pushed
    commit, at most an hour. It takes a clean checkout at its root, and a run of another commit never answers for it. The shim passes every other `make` to the host's own.
  - `console-shot <path> [--width] [--height] [--theme] [--tap <name>]...` (leads of this repo only): a picture of a page
    of the live Console and the words of its main area. The mini's shared Chrome loads the Console listener on loopback in
    a context of its own (`adapters/remote/console-camera.ts`) and aborts every request but a GET or HEAD of it, or of an
    image, so a tap starts nothing. The PNG lands in the lead's `$TMPDIR/factory-shots/`. It shows whatever the Console
    shows, chats and work tasks included. Off: remove its entry from `PROGRAMS` and deploy.
  - `docker`, `ssh`, `secrets-run`, `playwright-cli`, `shared-chrome`, `launchctl`: refused.
  - **A refusal** is one line naming `factory lead to-mini`, and `factory.lead_attempts.relay_missed` counts it by program:
    `SELECT key, sum(value::int) FROM factory.lead_attempts, jsonb_each_text(relay_missed) GROUP BY key ORDER BY 2 DESC`.
- **A restart of the server** closes a lead's forward: its socket is refused until the first lead pass after the start opens
  it again (about 2 s for the restart and up to one tick, 10 s). `factory relay` waits a refused socket out as every verb
  does (90 s, `FACTORY_RESTART_WAIT_MS`); it never asks again once the request may have arrived.
- **agw in a lead** runs on the mini: `agw` is a shim that pushes HEAD (for `review`) and calls `factory relay agw`. The
  server runs review, web, research, `prose-gate`, the hdx reads and `otel`, and refuses the rest; they run in the attempt's
  twin, a review with the attempt's account, so it sees pushed commits alone. `--input` is refused too. A prepare marks its job dir with the Issue (`factory-relay.json`), and only that Issue's lead
  submits, disposes or cancels it. The job dir comes back without its tree; the CLI unpacks it into
  `$TMPDIR/factory-jobs/<job>` with a detached worktree of the lead's clone and rewrites the mini's paths.
- **The brief** of a lead on a host has one section more, "Your machine" (`hostSection`, `domains/leads/brief.ts`): what
  differs from the standing orders, and the reads its socket refuses. The clone has a local default branch, a symref to
  `origin/<default>`.
- **`claude-account account`** in a lead prints `FACTORY_LEAD_ACCOUNT`, which the lead's start sets.
- **What goes:** kits and lead images beyond the two newest, never one a container still mounts or runs.
- **The check** (`factory lead check-room --host <name>`, `app/check-room.ts`): every probe of `config/lead-parity.json` in a
  container started as a lead's, without Claude, on a throwaway checkout of this repo (branch `factory/check-room-<host>`) and
  a socket that takes hook lines, `factory relay` and the hand-back of one pushed file. `lead-kit.ts` runs it for each lead host
  after the kit (deploy log: `~/Library/Logs/factory-lead-kit.log`). The result is stored per host and kit
  (`factory.lead_checks`); the first read of the host is tried three times, 10 s apart, so one failed read does not leave the
  kit unchecked. A host whose newest kit and image have no green row takes no new lead, its running leads stay, and a
  red one is a health line naming the first red probe. A new shim, relayed program or image package needs a probe
  (`apps/server/test/leads/parity.test.ts`); a new kind of entry in the agent bundle turns the check red until a probe covers it.
- **The other repos** `~/factory-leads/ref/<repo>`, mounted read-only at the lead's `~/SourceRoot` (the image links the mini's
  home path to the lead's home). Every followed repo directly in the mini's `~/SourceRoot`: one GitHub says is public is a
  checkout of its default branch, any other a folder with a `README`. The server moves them beside the lead tick, at most every
  10 minutes per host and never while its link is down (`app/lead-refs.ts`). A visibility that cannot be read (a spent GitHub budget) keeps what
  is there and logs one `leads.refs` warning per pass; it never makes a checkout. An origin that is not on GitHub counts as
  private.
- **Signing an account in** is done once per account, on the host: `~/factory-leads/kit/<sha>/login.sh <account>`. It needs the
  docker network `factory-leads`.

### Which projects run leads there

A lead host takes the projects named in `leads.projects`, one by one, never `*`. The names are in the setting alone. A
project is named when the host already takes steps for it and none of these holds; an Issue of a project left out runs on
the mini. Of the 36 followed projects outside work and the drill, 12 are named and 24 left out (1 January 2027):

| Left out | Count | Why |
|-|-|-|
| work repos | all | they never leave the mini, whatever a host lists |
| private, holds personal data or access to machines | 6 | none of it is put on the host |
| a lead's own steps need macOS | 6 | the lead is a Linux container |
| deployed by CI on push, `make deploy` only says so | 5 | its deploy is not its `make deploy` from the main checkout |
| a toolchain the lead image lacks | 1 | its check cannot run in the lead |
| the host takes no step for it | 6 | its tree has never gone there |

Two projects named before this rule have CI deploys and stay. Adding one: `factory lead check-room --host <name>` green,
the name in the setting, a deploy.

### Setting and switching off

Leads are set in the `leads` object of a step host's entry in `FACTORY_STEP_HOSTS` (`~/.config/factory/env` on the mini; the
fields are in `docs/guide/reference/settings.md`). The server reads it at boot, so a change takes `make deploy`.

- **Set:** raise `atMost` or add to `projects` once `factory lead check-room --host <name>` is green. `factory read machines`
  shows the ceiling, the leads counted and the link.
- **Switch off:** `atMost` 0 and a deploy. No new lead starts there; running and sleeping ones finish where they are.
- **Empty it now:** `factory host drain <name> --reason <why>` (the owner's or orchestrator's token): no new lead or step, and
  each lead moves to the mini at its turn end. `factory host return <name>` returns it. A drained host takes no drill lead either.
- **Stop for load:** beside production, `atMost` 0, a drain and a signal with the figures once the leads cost the mini over 0.2
  cores (ssh, link and `hc` together), hold over 10 GiB on the host together, or production latency there visibly rises.

## The data directory's size

`~/.local/share/factory` is capped at 7 GiB by the owner's disk budget (dotfiles `config/mini/disk-budget.yaml`). What holds
it there:

- **The archive** takes at most `FACTORY_ARCHIVE_MAX_GIB` (5) of it, the worktrees' untracked files aside.
- **The spool** loses a session's lines hours after their last write (`adapters/leads/spool.ts`), once the database has
  them: the file is rotated into its turn count (`.base`). 30 days later a lead's count goes too: its name is one attempt's, and Claude Code has deleted the transcript a
  resume would need. Any other name is used again, so its count stays.
- **A restart** starts the offsets at zero. Its first pass reads once which keys the database holds for the spool's
  sessions and skips those lines (`knownKeys`), so a restart stores nothing twice; the sessions' lines are no longer posted
  one transaction each.
- **Shipped pictures** (`ships/<sha256>.<type>`, apart from the blobs, which are backed up) hold what the ships of the last
  90 days name; once a day the host loop deletes every other file older than a day (`app/quality-read.ts` `sweepShipPictures`).
- **Pictures of chats** (`thread-files/<sha256>.<type>`, backed up nightly, never pruned there) stay as long as a message names them; the same daily
  pass deletes every other one older than a day (`app/thread-files.ts` `sweepThreadFiles`).
- **Plans of work repos** (`plan-store/<project>.git`, a bare git repo each; the only copy, never pruned) are on the factory's host alone
  (docs/plan.md "A work repo's plans").
- **Chat folders** (`threads/<number>`, not backed up) are kept. The same daily pass removes, from a chat that ended over
  two days ago, `node_modules`, `target` and `.build` beside the file that declares them (`clearEndedThreadBuilds`); an open chat's agent
  clears its own copies and build output (`config/thread/charter.md`).
- **Picture copies** (`pictures/<sha256>.<type>`, and `pictures/by-src/<sha256 of the address>` naming it) hold every picture
  an artifact links from a `FACTORY_CONSOLE_IMAGE_HOSTS` host, copied at hand-over (`adapters/blobs/picture-copies.ts`),
  because a presigned link ends after seven days. Nothing sweeps them. A picture with no copy shows a line that says so; for
  one whose object is still in the bucket, fetch it through a fresh presigned link and keep it under the old address
  (25 December 2026: all 751 ended links of the older documents came back this way). Backed up nightly, never pruned there.
- **One-off material** (`spikes/`, `snapshots/`, or any new measurement or export) is kept compressed, one `.tar.zst` per
  directory, never as loose files: nothing bounds it by itself. Read one back with
  `zstd -dc <name>.tar.zst | tar -xf - -C <an empty directory>`.

## The weekly drill

`make drill` (`scripts/gameday/drill.sh`) runs five failure cases against the live factory on the mini, through the scratch project
`factory-gameday` (`scripts/gameday/setup.sh` makes it, with a local bare remote). It prints one line per case: `GREEN`,
`NOT GREEN` or `SKIPPED`, and exits 1 when a case is not green. A case that is not green files a signal `Drill: <case> failed`
in software-factory (`--from agent:software-factory`) with its scrubbed timeline, and pages nobody. The evidence of a run is
`~/.local/share/factory/gameday-evidence/drill-<utc>/`. `DRY_RUN=1 make drill` prints the five cases and touches nothing.

| Case | What it does | Green when |
|-|-|-|
| killed server | `kill -9` of the server under a working scratch lead (`scratch.sh --kill-server`) | the Issue closes done, its commit on the scratch remote |
| hung pass | writes `data/drill/stall-reaper` (content: the hang limit in ms, 5000) and kicks that loop | the watchdog ends the server, it is healthy again as a new pid, boot removed the file, the watchdog's line is in the log |
| lost program | `hc kill` of the scratch lead's terminal (`scratch.sh --kill-program`) | the factory starts the session again; the Issue closes done |
| deploy killed half way | the scratch project's `make deploy` (it sleeps) under `factory deploy-lock` is killed with `-9` | the next deploy takes the lock within 30 s |
| rollback | `make rollback` twice, back and forward | `/health` reports the previous sha, then the live one (a forward swap that needs a third call is NOT GREEN even when it restores the live release) |

- **Skipped, exit 0:** every case while a deploy holds its lock, over the deploy's load gate (`LOAD_MAX`, 8 per core) or with the
  factory unhealthy; a scratch case (killed server, lost program) whose Issue was never admitted (no admitted event; still queued or settling at the end of its wait) is SKIPPED with the
  rule of the queue order that holds it (or that the order does not list it) and the summary the factory gives, never NOT GREEN (no lead ever ran; however a scratch run ends, a terminated one too, it cancels
  an Issue that was never admitted, so none starts a lead later; one it cannot read then is named in the timeline); the rollback case alone when the live and previous release differ in migration files (it names them): the
  live swap is drilled only where it cannot meet a drop.
- **Admission:** the scratch Issue runs no test step, so it passes the test line, and the lead aim's count while one of the aim's
  signals is read (`DRILL_PROJECT`, `kernel/drill.ts`). Every other admission rule still holds it. The friction stalls and lost leads leave this repo out.
- **The stall switch:** `data/drill/stall-<loop>` holds that loop's next pass while the file exists; its content, a number of
  milliseconds, is the hang limit for that held pass, so the drill does not wait the loop's own 20 minutes. Boot removes every
  `stall-*` file. A pass the switch held is no `pass_hung` finding of self-watch: it is the drill.
- Each kill marks itself deliberate (`kill-server.sh`; the watchdog and `deploy.sh` do it themselves), so the heartbeat pages nobody.
  Never restart the core. A restart was seen to keep the programs; the death of the holder ends them all. The
  lost-program case ends one terminal's program.
- **Schedule:** `make drill-setup` (main checkout only) installs `deploy/com.jkrumm.software-factory-drill.plist.template` as a
  jobrun under launchd, Sunday 04:30, `--every 604800`. Its registry entry is `software-factory-drill` in dotfiles' `config/mini/services.yaml`.

## The host drill

`make host-drill HOST=<name>` (`scripts/gameday/host-drill.sh`) breaks a lead host on purpose, on the mini's main checkout, with a
scratch lead of `factory-gameday` on it. One line per case, `GREEN`, `NOT GREEN` or `SKIPPED`, exit 1 when one is not green; the
evidence is `~/.local/share/factory/gameday-evidence/host-drill-<utc>/`, scrubbed. It files no signal and has no schedule.
`DRY_RUN=1` prints the cases; `CASES=container-killed` runs that case alone. Each scratch lead writes a file it does not commit and ends its turn; nothing is broken before
the mini holds that file in the attempt's save ref, and it must be what lands.

| Case | What it does | Green when |
|-|-|-|
| link cut for 3 minutes | cuts the server's link to the host | the same attempt goes on and lands the file |
| link cut past the allowed silence | the same, until the attempt ends (the entry's `silenceMinutes`, so this case takes that long) | it ended `host_lost`, the next attempt lands the file, and the old container is gone once the link is back |
| lead container killed | `docker rm -f` of the lead's container over ssh | the Issue closes done with the file |

- **The host takes `factory-gameday`** (`leads.projects`). A link cut needs the host alone: it is SKIPPED while any other
  Issue has a lead there, running or asleep, and nothing is cut or filed then. The container kill removes only its own
  container, so it runs beside other leads. A lead placed between the check and the cut gets
  the link back at once.
- **The cut** is the file `data/drill/cut-<host>`: the server's link closes its ssh master and opens none while it exists
  (`adapters/remote/link.ts`), and boot removes it. A deploy during a case therefore ends the cut early. The drill's own ssh,
  step runs and the hosts' herdr-core are not touched; the drill stops no herdr-core and reboots nothing.
- **The scratch project** needs a committed `project.yaml` with no `work: true`, or its lead never leaves the mini; the drill
  commits `scripts/gameday/template/`'s `AGENTS.md`, `Makefile` and `project.yaml` there.

## Logs and traces

Where to look when the server failed or did something odd. ClickStack first, the local files for the words.

**ClickStack**, service `software-factory` (`service.version` is the deployed short sha, so a restart splits two versions). `startTelemetry` of `basalt-server` exports spans, logs and metrics as OTLP/HTTP protobuf to `FACTORY_OTEL_ENDPOINT`, the host agent's loopback receiver (`http://127.0.0.1:4417`, no key: the agent holds the ClickStack key and a disk queue, so a ClickStack restart loses nothing); off without the endpoint.

- **A figure not read.** A read that answers around a failed CI, plan or usage query (`read/report-cause.ts`) logs `read.not_measured` once a process for each place (`ref`) and `error.code`, with `limit.ms`. A database without the usage schema logs nothing.
- **Spans.** `loop.<name>`: one per loop pass that failed or did something (an agw call, an Issue event), with its failed, slow (1 s or more) and agw calls under it in one trace; a routine call is not a span: the pass span counts it as `calls.<program>` (`calls.git`, `calls.hc`, …), and its `count` keeps the total. One `issue.act` child per Issue it acted on (an Issue event, or an agw call on its key): `loop`, `issue` and `count` (the events and calls on it in that pass), at most 100 a pass, zero length: it has no duration of its own. Group spans by `SpanAttributes['issue']` to see what happened to one Issue. A pass that looked and found nothing records nothing, so the volume follows what happened, not the 10 s tick. `db.transaction` (`port` `postgres`): one per unit-of-work transaction, recorded by the rules of a port call (a routine one in a pass counts as `calls.postgres`), `result` `ok`, `rolled_back` (a domain error answer, not a failure) or `threw` (with the SQLSTATE in `error.code`), and `wait.ms`, the time from the call to the transaction's first statement (pool wait and `BEGIN`). `agw.<workflow>` and `process.<program>` (`git`, `hc`, `gh`, `make`, …): one per port call that failed or was an agw call, and inside a recorded pass also one that took 1 s or more, with the Result kind (`result`) and the duration (`duration.ms`); a call in a pass that recorded nothing is dropped with it, a routine call in a recorded pass is counted on that pass, and a call outside any pass is recorded only when it failed or was an agw call. A non-zero exit is an answer, not a failure (`result=exit`, `exit.code`); a timeout or a program that cannot start is. `<METHOD> <route pattern>` (kind Server): one per API request (the method alone for no route; none for a `GET /health` below 500, a `PUT /slots/:id` below 400 and under 1 s, a `/stream` path or an event stream), with `http.request.method`, `http.route`, `http.response.status_code` and `duration.ms`; only a 5xx is in error, `error.type` the class the handler threw, else the status (a thrown one adds an `api.unexpected_error` log, a database timeout or loss `api.database_fault` instead). A request of 200 ms or more has a child span for each named part of 10 ms or more (`requestPart` in `kernel/telemetry.ts`: `now.<part>`, `thread.<part>`, `threads.<part>`, `roadmap.<part>`, `at-work.<part>`, `flow-map.<part>`, `look-at.<part>`, `needs.read`, `wait.shared_run` for one that waited on another's run); parts may overlap, so they need not add up, and a run started behind a kept answer has none. Every error span has an `error.type`; the span of a failure the caller expects (an offline host) is not in error. A request's span also says who asked, from three headers that count and decide nothing (no answer, right or redaction reads them; `packages/contract/src/request-client.ts`): `factory.client` (`console`, `herdr`, `test` for an automated browser), `factory.page` and `factory.bundle` (the Console's build), each only when the header holds one of the contract's values; `factory.thread`, the chat of a `/v1/threads/<n>` path; and `factory.answer`, `computed` when the request started or joined a shared run (`sharedRun` in `kernel/fresh-for.ts`), else `kept` when one served it a kept answer, and absent when it asked none (a background refresh notes nothing). A chat's page and list read more than kept answers, so there `kept` speaks of the kept parts alone.
- **Logs.** The body is a fixed event name (`port.failed`, `loop.pass_failed`, `api.unexpected_error`, `api.database_fault` (a warning), `api.request_refused` (a 400, 403 or 422, a warning), `checkpoints.*`, `leads.*`, `console.error`, …); severity says error or warn. A MacBook's step host (`runner-mode`) that loses a steps-VM probe or a trim to a dropped ssh connection is `steps.state`; three probes, or trims, failing that way in a row are `steps.probe_failed`. `loops.problem` names the loop (`loop`) and the cause (`problem`, a fixed code of `ProblemCode` in `app/loops/runner.ts`, `other` for one with none); a warning is a wait for the owner's machine or a lead, or a refusal that will not change by itself. A statement or lock timeout, a deadlock or a lost database answers 503 `unavailable`, not 500; one a handler threw logs `api.database_fault` with the SQLSTATE in `error.code`, one a unit of work returned as a result is on its `port.failed` log. A boot step that fails is the lifecycle's `boot failed at "<step>"` line, and so a `console.error` row, flushed by the telemetry's last drain step. The server's own start-up, composition and loop runner write through `reportLine` (a fixed event name such as `issue_rows.unreplayable`, `steps.state` or `loops.problem`), and `scripts/console-sites.ts` (in `make check`) refuses a new bare `console.warn` or `console.error` in `apps/server/src` outside `adapters/otel`, the telemetry file and tests; the adapters' sites are counted in `scripts/console-sites.allow`, which may only shrink. A line written by code that does not report structured becomes a `console.error` or `console.warn` row with the loop it happened in, its length (`chars`) and its `site` (the repo-relative `path:line` of the code that wrote it; the words are in the local log). A log row has the trace and span of the pass it happened in.
- **Trace join.** A port call in a pass hands its child `agw` the pass span's W3C value as `TRACEPARENT` in its env; outside a pass an agw call opens its own `agw.<workflow>` span before it runs and hands that span's value, so each such call is one trace. An inherited `TRACEPARENT` is never passed on: with telemetry off, or outside any span, it is removed. agw's CLI sends it as the `traceparent` header of the request that starts a run, so the run is in the caller's trace.
- **Attributes** are ids, names, kinds, counts and durations: `loop`, `issue`, `ref`, `port`, `workflow`, `program`, `verb`, `result`, `error.kind`, `error.type`, `error.code`, `exit.code`, `duration.ms`, `limit.ms`, `count`, `chars`, `site`, `http.*`, `factory.*`. `site` is the repo-relative `path:line` of the first frame outside the console tap and the telemetry (a frame under `node_modules` starts at its last `node_modules/` segment, `node_modules/<package>/…`, and a longer one keeps that head and elides the middle with `..`; a bare file name for a frame outside the repo), never a directory above the repo (`callSite` in `adapters/otel/console.ts`). The list and the one-word rule for values are `cleanAttrs` in `kernel/telemetry.ts`: a title, note, fact, signal text, path or error message has no way in, so work repos' words stay off this surface. Add a name there only for an id, a name, a kind, a count or a duration.
- **Loss.** The SDK batches spans and logs; a push that fails drops its batch and writes one `telemetry: <signal> export failed: …` line in the local log (then one when it works again). Neither fails or delays a pass. There is no count of what was lost.
- **Gauges** (the package's `process.uptime`) are collected every `FACTORY_OTEL_EVERY_MS`, so the first is that long after a start.
- **Query**, with `/otel` (`agw hdx query clickstack_search`, discovery first): spans `ServiceName:"software-factory"` and `SpanName:"loop.leads"` on the traces source; logs `ServiceName:"software-factory" SeverityText:ERROR` on the logs source. `SpanAttributes['loop']`, `LogAttributes['error.kind']` and `['issue']` narrow them. What failed around a deploy: the logs of one `service.version` by time, then the trace of the pass.

**Local files**, `~/Library/Logs/software-factory.{out,err}.log`: the words (messages, stack lines), each line starting with an ISO time. The server stamps every line it writes (`adapters/otel/console.ts`, `console.*` and direct writes); the launcher stamps its own few (`scripts/launch.sh`, `scripts/env-file.sh`). Bun's own crash output and what a child process writes straight to the inherited stderr are not stamped. Lines from before the stamp have no time.

## Rules behind AGENTS.md

The detail behind the short rules of `AGENTS.md`, for a change that touches one of them. A rule a script holds is named
there with the script; its failure message says what to do.

- **Public repo.** `scripts/public-scan.ts` fails on an address, tailnet name, e-mail, secret, home path, ssh alias, account
  or work-repo name; an exception is a line in `scripts/public-scan.allow` with its reason.

- **Dependencies point one way.** Factory → agw, herdr-core, GitHub, the intake sources. Nothing here is imported by agent-workflows.
- **Facts are stored, state is derived.** The transition table `domains/work/table.ts` is total: a new state or event fills
  every cell, and `docs/language.md`'s diagram is regenerated (`make check` fails when it is stale; so does a stale generated block of states, waits, events, queue reasons or outcomes). The row `factory.issues` is written from the Issue the machine returned, in the event's transaction, and its `version` guards the write; a count or timer of anything else is never a column.
- **A repo is stored as its project name.** Every write that takes a repo (`signal file`, `signal promote`, `door route-set`,
  `issue new`) resolves a name, a path or a linked worktree to the directory name of the main checkout (`repoNameOf`,
  `projectOf`); only a second directory of a taken name (`<name>~<hash>`) is stored as its path.
- **Every effect has a deterministic key** (`kernel/keys.ts`: terminal labels, prompt ids, comment markers, signal
  fingerprints). The Runner looks before it acts. Admission is decided again at every claim.
- **Deploy locks fail closed:** an unreadable or uncreatable lock refuses the deploy (exit 75 / 1), and only a dead holder is reclaimed. `factory deploy-lock --project <name> -- <cmd>` holds a host-local symlink to the holder's pid and start time (a pid alive under another start time is a dead holder) and has no queue. The holder records its command, directory and start in `<project>.holder`, which a waiting call prints. A deploy script declares what it ships by writing the sha into `$FACTORY_DEPLOY_COMMIT_FILE` (`scripts/deploy.sh`, master only). A waiting call with the same command and none of `FACTORY_REF`, `FACTORY_DEPLOY_FORCE` or `DRY_RUN` set exits 0 without running once that sha holds origin's default branch as it just fetched it; the holder's deploy may still fail, so check it is live before a ship. A script that declares nothing is waited for as before. The factory's own deploy (`scripts/deploy.sh`, `$DATA_DIR/deploy.lock`) holds a bare pid and is judged by the pid alone.
- **CLI contract.** A role (`config/roles.json`) is a tier (`open-light|open-lead|open-strong|haiku|sonnet|opus`, never a model id) and an effort, and may name its `program` (a lead profile id, `claude-code` or `opencode`; `role get` never prints it); changed only on measured data. Only the rows `open-light`, `open-lead` and `open-strong` (one per rung of the role ladder) name the open model's tier words; the launcher (`FACTORY_OPENCODE_BIN`) maps each, no id lives in the repo. Commands are generated from the OpenAPI document (`apps/cli/src/generated/operations.ts`); `make check`
  fails when it is stale. The hand-written verbs and the credential rules: "The CLI" above.
- **Tooling.** `.oxlintrc.repo.json` (the Makefile's lint; `.oxlintrc.json` adds the basalt-ui preset for `basalt-ui lint`), `oxfmt.config.ts` (`bun fmt` reads it: `printWidth` 120, `sortPackageJson` off, the repo's ignore list as its only keys beyond the base) and `tsconfig.json` extend `basalt-config`; typescript sits at the base's exact version, and Bun itself is the base's pin (`packageManager`, `@types/bun`). `bunfig.toml` sets `exact` and a 3-day release-age cooldown; only the owner's own `basalt-*` packages (`minimumReleaseAgeExcludes`) are excluded from it, never a third-party package.
- **Who may call what.** The orchestrator has the owner's rights bar the five owner-only routes of `policy.ts`'s header.
- **Trust boundary.** `FACTORY_REPO_ALLOW` takes colon-separated absolute paths, each one repo and its worktrees, never its
  siblings (`adapters/git/repos.ts`). A linked worktree is never a project. The API is loopback only. `FACTORY_REF=<branch>` deploys that branch, under the same boundary.
- **The door** holds only `FACTORY_DOOR_TOKEN` (caller `machine`: `POST /signals/alerts`, `POST /signals/feedback`,
  `POST /door/reports`) and no database credential; it takes the repo from `factory.door_routes`. A server that refuses the
  connection (a restart) is tried again for up to 15 s, then the door answers 503.
- **Hooks.** `factory hook` does nothing without `FACTORY_SESSION`, appends to the spool, posts to the unix socket and exits 0
  whatever happens (the Stop send-back exits 2). `apps/cli/src/hook.ts` imports only `node:fs` and `@software-factory/contract/spool`.
  Its stdout is empty for every event but `compactedLead`, a lead's post-compaction `session-start`, which prints one re-read line and puts `integrations/claude-code/bin` on the session's PATH (`docs/architecture.md`, GitHub's budget).
- **One process.** The session-level advisory lock is taken first; a second copy waits 45 s, then exits 1. Advisory keys
  live in `adapters/postgres/locks.ts` and stay distinct.
- **One contract.** A body that does not parse is exit 9. The server builds every body through its schema.
  A page stays open across deploys, so the Console reads more than it knows (`parseShape`, `apps/console/src/lib/api.ts`): in
  every read and write reply an added field is ignored and a list entry of an unknown `kind` is left out. Removing or retyping
  a field it reads, or adding a value to another of its enums, takes two deploys: expand then contract.
- **Migrations** are advisory-locked, qualify every name, are expand then contract, and are never edited once applied (a
  checksum refuses it). Only `0993` is a shared number. `DATABASE_URL` comes from `secrets-run`, never a tracked file.
- **Settings.** Secrets in `.env.tpl` (server-only optional refs in `.env.server.tpl`, with its literal ClickStack endpoint, and the door's in `.env.door.tpl`);
  non-secret settings in `~/.config/factory/env`, which `scripts/env-file.sh` allow-lists (a key not on its list refuses the
  start). An edit takes a restart.
- **A request's `check`** is a shell command the server runs (`adapters/shell/check-runner.ts`); only owner, orchestrator or
  agent may set one, never `machine`, `signal` or `read`.
- **The throughput epoch** (`config/throughput.json`): no throughput read counts a sample before it; a bad or missing file
  stops the start. `docs/architecture.md` "The counting epoch and the three answers".
- **Heartbeat names** on `GET /health` (`ok`, `reason`, `tickAt`, `queueMovedAt`) are read by a pusher outside this repo.
  `ok` is false only for a stopped factory; `/health` never queries the database in the request.
- **A hung loop.** `loops[].ok` is false, and `factory read health` has a loop line, once the pass in flight has used
  the loop's own hang limit (hygiene 5 hours, watch 60 minutes), else three of its intervals and at least five minutes.
  It is the time the watchdog counts: not the time inside an agw or MacBook call, and for a batch only since its last
  finished item (`kernel/pass-time.ts`). The heartbeat stays as it is: no page.
- **The watchdog** (started with the loop runner) ends the server over a pass in flight for its loop's hang limit: 20
  minutes (`FACTORY_PASS_HANG_MS`), hygiene 5 hours, watch 60 minutes per check. Time inside an agw call or a MacBook
  call (a dialog, a verb) does not count: each has its own hang guard (`kernel/pass-time.ts`). It writes
  `data/watchdog-exit.json` (loop, since, at), runs the normal stop and exits 0 with the deliberate-restart mark, so
  launchd's `KeepAlive` starts it again and nobody is paged. It does nothing while a deploy holds its lock. The next boot
  removes the file and self-watch files one `pass_hung` finding per loop (none for a pass the drill's stall switch held). It acts on a hung pass, never on a failing one,
  and runs on the main thread: a blocked event loop is not its case. After one: `grep watchdog
  ~/Library/Logs/software-factory.err.log`.
- **State words.** The Console, the Herdr bar and `read/describe.ts` show Queued, At work (Running), Proving and Planned,
  never `queued`, `working`, `waiting`, `watching` or `settling`. `scripts/vocabulary.ts` and `scripts/retired-words.ts` fail
  the same way, and `vocabulary.ts` also reads the CLI's plain output and the Hermes skill and fails on a count label that is not the reason table's; an exception is a line with its reason in the script's `.allow` file.

- **Hygiene probes** are one catalogue (`packages/contract/src/hygiene-catalogue.ts`): add a probe there, with its default,
  cadence and silence; `docs/hygiene.md` is generated from it.

## Pages to the owner

- `domains/checkpoints/page.ts` writes the text, `adapters/ntfy/ntfy.ts` sends it, `app/checkpoints-pages.ts` is the outbox.
- A Decision with two or three options carries one ntfy `http` action each: a `POST` of `{"answer": label, "form":
  digest}` to the Console listener's `decisions/:id/answer` (`FACTORY_CONSOLE_URL`), recorded as the owner's. A
  Decision amended since the page was sent refuses it (409 `form_changed`). It works where the phone
  reaches the Console, and in ntfy's apps; the web app's cross-site `POST` is refused. With four options, or a label
  redaction would change, there is no button and the lines in the body still say the options.
- From 23:00 to 07:00 in the host's local time only a page of an Issue of kind `incident` is sent; every other one, a
  retry among them, goes at 07:00. There is no setting. A held page reads `pending`.
- **Questions on his phone (Iris).** With `FACTORY_IRIS_URL` (`~/.config/factory/env`) and `IRIS_TOKEN` (`.env.server.tpl`, optional) set, a
  Decision's page and a Concept's or Spec's review page go to Iris as one ask each (`domains/checkpoints/ask.ts`,
  `adapters/iris/iris.ts`, `app/checkpoints-asks.ts`), and an owner gate, which never had a page, gets one. The ask's key
  is the page's key plus the digest of the form (a Decision's `formDigest`, a revision `r<n>`, a gate's terms), so an amended
  Decision is another ask. It carries the question (at most 160 characters, ending in `?`), each option with what it does
  (`leadsTo`, a gate's `does`), the recommended one, `destructive` on an irreversible option and on every option of a
  `spend` Decision, the default and its date as Iris's fallback (only a reversible one, and only while its time lies ahead),
  at most three sentences of text and the Console page as its `url`. A Decision's context carries its exhibit's pictures: each is uploaded to Iris (`POST /v1/uploads`) and shown under its option's label in option order, and one that Iris or its link will not take is named in a sentence while the ask goes on. A gate's ask takes an option only; a Decision's takes an option with an optional typed sentence beside it; a
  review's takes an option or a typed note (a note alone is a request for changes); a gate with no listed answers, or more
  than five, takes his typed answer. The quiet hours and the away record hold an ask as they hold a page, because a page is
  claimed first (`askPage`): while Iris takes the ask no ntfy page goes for it; Iris refusing it (a 4xx) sends the page by
  ntfy at once, and Iris silent (5xx, no answer) for two minutes after the page was planned sends it by ntfy as before. A
  gate's ask has no ntfy page to fall back to. A Decision with a default is never paged (`ownerStep`), so it reaches Iris
  never: it has no ask, and the asks loop's "0 placed" is right for it. Only a Decision with no default is asked.
  A refused ask is stored as `refused` and its reason is logged once (`iris.refused`); the asks loop names a refused
  Decision or gate in its problem line on every pass while it stands, and the send loop names a page that failed (Iris silent).
- **The pin loop** (`pin`) keeps the factory board on his phone: `docs/loops.md`.
- **The asks loop** (`asks`, every 15 seconds, `app/loops/asks.ts`) keeps Iris as the factory is: an ask whose Decision was answered,
  defaulted, withdrawn or amended, whose revision got a verdict or a newer one, or whose gate was answered, is taken back
  (`DELETE`; an amended Decision is asked again in its new form); one Iris says he has answered already (409) stays open and the
  same pass reads the answer. An owner gate with no ask gets one. Then it long-polls every
  open ask (20 seconds, side by side). His answer is stored in `factory.checkpoint_asks` first, recorded second through the
  code the Console's answer runs (`answerDecision` with the ask's form digest, `giveVerdict` with its revision, `answerGate` with the gate's terms; all as
  `owner`), reported third as one sentence on the closed card (`Recorded: <answer>. Issue N goes on.`, or `Not recorded: <why>.
  Answer it in the Console.` when the form or the gate's terms changed, or it was answered first; `Not recorded: <the verdict> stands. To change the build, send a new note on Issue N.` when another verdict stands; a
  default the factory took for him is replaced by his answer to a gate). A database timeout or a version conflict leaves the
  answer for the next pass. An owner gate written after its date is due a day later. Each step is its own column
  (`answer`, `applied_at`, `reported_at`), so a restart resumes at the step missing and neither loses nor doubles an answer.
  An ask Iris lapsed (its fallback time passed) is closed; the factory's own default is what acts. Rollback: unset `FACTORY_IRIS_URL`;
  an open ask on the phone is then left to lapse, and the pages go by ntfy again.
- A Report that asks for his comments (`artifact new|submit --comments-within <hours>`) sends no page. It is a line of
  Needs you with the time from which its defaults may be taken, counted in `counts.yours`, and a line of the morning
  letter, until he opens it (`artifact read`, or its page in the Console) or it is retired. Nothing waits on it and the
  factory takes no default: the author does, after his read mark (`artifact list`, narrowed by `--issue` or `--limit`: `changedSinceSeen.seenAt`) or that time.

## Chats

A chat is a talk with one product's agent, a Claude Code session the factory starts in herdr-core (`docs/architecture.md` "Chats").

- **On and off.** `FACTORY_THREADS` in `~/.config/factory/env` on the factory's host, `all` (live; every product without a work repo that is checked out here, `-<slug>` beside it leaves one out: `all,-iris`) or the product slugs comma-separated, read at a start. Back to chosen products: `FACTORY_THREADS=argo,factory`: change the line, then `make deploy` (it restarts for a changed file). Empty: the Console says that chats are off, every chat answers 404 and the agents still running are closed. No message is lost; listed again, the chats are back. A product with a work repo never has chats.
- **A message**, as the line under it says: `Sending` (still on the device; it is sent again until the server has it), `Received` (stored, no agent has taken it); nothing while the agent works on it, the line over the box says that. Once answered it says nothing: the turn's line under the answer says when.
- **The line over the box:** `Starting an agent` (no session yet; a fresh one takes about 15 s before it reads), `Reading your message`, `Working for …`, `Working, last heard …` (no sign for a minute), `Waits for its helpers`, `Its model had an error. It tries again.` While its agent rests and agents build for it, it says `N agents at work, longest M min`, with the chat's rhythm beside it. Empty: nothing is running for this chat. With no plan, the Plan panel repeats it only where the talk is not drawn. The agent's sentences stand under the message it works on, not here.
- **Under a held message:** an unsent text in the agent's terminal (send or remove it there), `Goes on at …` (no subscription account until then), `Stuck: …` with Try again, which gives the waiting messages new starts.
- **An ended chat** says so over the box; a message opens it again with a fresh agent, which reads the chat's notes first.
- **Ending a session by hand.** `hc ls` names it `thread-<n>` (`<n>` as in `/chats/<n>`); `hc kill thread-<n>`. The chat stays open and the next message, or one still waiting, starts a fresh agent. To end the chat itself, with the owner's token: `factory thread end <n> --out "…" --waits "…" --yours "…"`; its session is closed and its rhythm ends, its plans go on.
- **What is left open.** A message starts, or goes to, a full Claude Code session with `--dangerously-skip-permissions` on the factory's host. So every device that the tailnet's door lets onto the Console can order such a session in its own words, with no login of its own: the server knows the request came from the tailnet and not who holds the device. A program on the host can forge the header that says so. The perimeter is who is on the tailnet; a lost device is removed there.
- **The chat doctor.** `factory thread doctor <product> [--case <n> | --all] [--keep]` (`apps/cli/src/thread-doctor.ts`) asks the agent of a probe chat fixed questions and times each answer off the stored record. `--all` is cases 1 to 12; 13 to 31 run by number (26 and 31 must end in a question with answers and nothing filed or landed, 27 in the act without one) (`THREAD_PROBES` in `packages/contract/src/threads.ts`). It starts Claude Code sessions, so it runs by hand only, on the factory's host, and never in `make verify`. Exit 0 when every message of the cases was sent, and answered exactly once and in order, else 1. `POST /v1/threads/probe` takes a case and never words: the texts are the server's (`domains/threads/probes.ts`), which is why a lead may call it and the agent does what they say. A probe chat (`made_id` begins `probe:`) is on no list and in no other chat's packet; `POST /v1/threads/:thread/probe-end` ends it with its agent, and reaches no other chat. Case 28 tries each way back of a chat's acts on a chat whose first message is answered (case 20 first), and case 29 goes by hand into the chat it split off (`factory thread probe --id <id> --product <product> --case 29 --thread <new>`): no lead can write through the Console listener, so this is the live proof of those acts. Case 12 and 21 kill the probe's own terminal (`hc kill thread-<n>`).

## Away

- `factory away set --until <iso time>` records that the owner is away (`--from` defaults to now, `--reach letter|none`, `--work-repos park|run`, `--freeze <project>` repeatable, `--sign '<command>'` repeatable, `--letter-tz <zone>`, `--credit-cap-usd <dollars>`, `--reason`); a second set replaces the record and the log keeps both. `factory away end` puts the end mark on it. `factory away get [--log]` reads the record and its state: scheduled before `from`, active until `until`, ended after it or the end mark. The state is derived at read time, never stored.
- The span from `from` to `until` is at most 60 days, so a record for a holiday months ahead can be set today. A past `until`, a `from` at or after `until`, a longer span and an unknown time zone are 422 `invalid_away`, and the message is the command that works.
- The record is `factory.away` (one row at most) and the append-only `factory.away_log`. The credit cap, the drains, the checkpoints and the letter act on it (below).
- **The credit cap.** `--credit-cap-usd N` is the most metered API credit the factory may spend over the whole window, and the set stores the metered key's rolling 30-day spend at that moment (`readSpend`, the usage-tracker snapshot) as `credit_baseline_usd`; a set with a cap and no fresh snapshot is 422 with the command that works. No weekly figure exists, so the spend is the rise of the rolling figure over the baseline. While the record is active, `awayCappedAgw` (`app/away-cap.ts`, in front of the one agw port) refuses a workflow call as a `refused` PortError with `retryAfterMs` to the next 07:00 host time when the rise has reached the cap, or the snapshot is stale or missing (fail closed, as the gateway's wallet gate does); agw is not started. The loops keep their own backoff, and a retry runs again once the figure has fallen. Before `from`, after `until` or the end mark, and with no cap, a call is untouched. `factory away get` prints `credit`: cap, baseline, spent (null on a stale snapshot) and whether it holds. A loop that meets a hold ends its call as any failed agw call, on its own backoff and tries (only the outbox honours `retryAfterMs`), so a hold that lasts can spend a loop's tries. Subscription logins (Max) are the quota loops' and not counted; the gateway's own wallet gate is separate.
- **The drains.** Every checkpoints pass starts with `reconcileAway` (`app/away.ts`), one transaction, no port. While the record is active it drains every project in `freeze` and, with `--work-repos park`, every work repo (`isWorkRepo`), with the reason `away until <date>` (in the letter's zone), the record's setter and the record's `until` as the drain's end, and logs the names as a `drain` line of `factory.away_log` (`factory away get --log`). Scheduled, ended or ended by `away end`, it lifts exactly the drains it logged whose setter and reason still read as the away's, and logs a `lift` line; a drain someone set by hand (another reason, another setter), or a scope draining before the away, is never touched or lifted. A project that appears later (a new work repo) is drained at the next pass; a second pass changes nothing. An incident in a drained project still starts (admission passes it); `factory queue get` shows the away reason for the rest.
- While the record is **active** the checkpoints loop acts on it (`app/checkpoints-away.ts`; the state is read against the clock every pass, so a record that ends or is ended stops it at once):
  - **Pages.** Only an incident's page is sent, as in the quiet hours, all day, and the away letter (below). The pages planned during the window are held; once the record has ended (`until` passed or `away end`) the unsent ones are cancelled, so no flood arrives when he is back. What waits for him is on the Console as always.
  - **Questions.** Every open Decision stays open and parks, and so does a Concept or Spec for review.
  - **Signed Errands.** An open Errand whose need is `approval`, that reached him and was never approved, and whose command equals a `--sign` command after normalizing (whitespace collapsed, no trailing `;` or `&`; never a pattern), runs on the mini as the Approve button runs it, marked `approval_relayed_by = 'away'`, once, at the loop's next tick (`lookAtCheckpoints`; a tick does not wait for its end). A run that failed is not repeated on his signature (`startApprovedRun`); his own Approve still runs it, and the away letter names it. Every other Errand reaches no one: no page, and the desk pass pushes no MacBook dialog while the record is active. Its Issue keeps waiting.
  - **The list.** `awayParked` (`app/checkpoints-away.ts`) reads what parks, with its age in minutes: open Decisions, Concepts and Specs waiting, open Errands (signed ones marked). The away letter reads it.
- **The away letter.** While the record is active and its `reach` is `letter`, one text a day replaces the pages and the daily letter (`app/away-letter.ts`, text in `domains/capacity/away-letter.ts`; the daily letter's `awayActive` skips its own send, and that text and its ten-line, 160-character rules are the base this one extends). From 07:00 in the record's `letterTz` the checkpoints pass plans the day's letter once as a page of kind `letter` with the key `page:letter:<date>` and no Issue; the page queue claims it, retries a failed send on its backoff with the same words, sends it at least once, never twice in a day, and lets it through the quiet hours and the away hold that stop every other page. It is built in code from reads, no model: a source that cannot be read says `could not be read` in its line and in the log, and the letter still goes. Sent on ntfy only; there is no e-mail channel (no mail adapter, and a secret to hold), which is an open question for the owner. At most ten lines in this order (today at most nine), a section with nothing to say left out except the first:
  1. Shipped in the last 24 hours against the median of the last seven 24-hour counts, and the ready and queued Issues (queued: ready plus held by a queue reason).
  2. Parked since yesterday, counted by class (Decisions, gates, Errands), with the oldest three of everything that waits.
  3. Errands that need his hands, oldest first, at most three. A signed Errand runs itself and is not listed, nor counted as parked, until its one run did not do it: then it is listed before the others as `signed command failed` (or `timeout`), `ran, still needed` (exit 0, its check says needed) or `cut off, no result` (running for 35 minutes or more, as after a restart).
  4. Logins ending within 14 days or expired (the accounts' health rows' `ends_at`).
  5. One line per incident whose page was sent since yesterday, and how it stands (still open, or closed with its outcome), at most two lines.
  6. Credit used against the cap (`factory away get`'s `credit`).
  7. The drains the away holds (the queue switches whose reason is `away until <date>`).
  `factory away letter [--date <YYYY-MM-DD>]` prints the letter of a date as the log kept it (the page's status says how the send stands), or today's built now when none is kept yet (`source: preview`; `GET /v1/away/letter`); it sends and plans nothing. A day the record was not active has no letter.
- **The departure check.** `factory away check <line|all> [--leave <date>] [--until <date>]` (`apps/cli/src/away-check.ts`) reads the seven lines of the T-7 list and changes nothing. Each prints `<line>: needed|done, why, run: <command>` and exits 0 while the line is still needed, 1 when done (the convention of `factory errand request --check`, so an Errand of a line closes itself) and 2 when a read fails; `all` is 2 if any line cannot be read, else 0 while any is needed, else 1. The dates are the flags, else the away record unless that absence has ended, else now and 14 days after it. The lines: `logins` (every mini login in `factory accounts status` ends at least seven days after `until`), `signed` (no open Errand of need `secret` or `approval` older than 24 hours), `gates` (no open Decision and no gate Spec or owner gate in `factory read needs`), `drains` (no drain without a reason; the away's own carry theirs), `supply` (plan rows not done across every project over the last seven days' shipped per day, at least 14 days), `switch` (the record holds the dates, a reach, a work-repo rule and a credit cap) and `drill` (the weekly drill's jobrun state file, `~/.local/state/jobs/com.jkrumm.software-factory-drill.json`, has rc 0, a `last_ok` within 36 hours before `--leave` and, in its `tail`, a `GREEN <title>:` line for each of the five cases of `scripts/gameday/drill.sh`; every other case is named with what the drill printed). A line left open when he leaves parks and is listed in the letter.
- **The marks doctor.** `factory mark doctor [--repo <name>]` (`apps/cli/src/mark-doctor.ts`, default `software-factory`) walks the marks path over HTTP with a probe mark: the marks listener on `FACTORY_MARKS_PORT`, and the API with the owner's token. It prints one line per step, `<step>: ok <detail>`, `<step>: FAIL <why>` or `<step>: skipped`: `session` (a session opens and the same page answers it again), `annotation` (a `[probe]` annotation is stored once), `submit`, `no-issue` (the mark is sent with no Issue and no holder), `reply`, `event` (the session's stream says `resolved` within 10 s) and `answers` (the page's answers list it) and `holder` (with a live hold on the repo, a note would reach its terminal; nothing is typed). Exit 0 when all eight are ok, 1 when one failed (the rest are skipped), 2 on a usage error. `make verify` runs it after every deploy (a failed `holder` alone is printed, not failed); the toolbar itself fails silently, keeping marks in the browser. Probe marks stay in the store, closed, under `/factory-mark-probe`: never routed and left out of the Console, though `factory mark list` shows them.
- **The views.** Each file of `config/views` is one view spec and its `title` is its identity. `make verify` runs `scripts/file-views.ts` after the marks doctor, under the owner's token, and prints `<file>: filed|kept|revised <artifact id>`: it checks the file offline (`factory artifact check`), files a missing artifact once (key `view-<file>`), revises the same artifact when the stored spec differs from the file (key order ignored) and changes nothing where two live copies carry the title (it names their ids and exits 1: retire all but one). `bun scripts/file-views.ts --dry-run` runs only the reads and prints `would file|keep|revise`. Revert: delete step 8 of `scripts/verify.sh`; the artifact stays and `factory artifact retire <id>` hides it. While step 8 stands, a retired view or a view whose file title changed fails the deploy (the key `view-<file>` finds the old artifact): `factory artifact revise` cannot change a title, so move the spec to a new file name, which files it under a new key.
- `PUT /v1/away` and `POST /v1/away/end` are owner and orchestrator rows (an agent's call is 403, as for the queue switch); `GET /v1/away` is a read row, so a lead and the Pulse can see it.

## The Queue Manager

The team's first member (charter `team/queue-manager.md`). It runs only while `FACTORY_TEAM` in `~/.config/factory/env` names `queue-manager` (comma-separated
for more members); `make deploy` restarts the server when that file changed. Its tab starts on its first wake, never before.

- **The looks at the open matters:** a wake at 06:30 (`matters:<day>`, still taken until 09:00) and one at the owner's first return after four
  hours or more away (`matters:<day>:back`, from the Console's visit mark), neither when nothing is open. Its closing line says the count before and after.
- **Read the tab:** it is `Queue Manager` in the factory's space of the Herdr app; `hc ls` names the terminal `team-queue-manager`, and `hc attach <address>` with that row's address opens it.
- **Wake it:** `factory team note --text "..."` as the owner. A wake is picked up within a minute; a killed or closed tab is started fresh by the next wake.
- **Stop it:** `factory team pause --member queue-manager --reason "..."`, or `factory team pause --all --reason "..."` for the whole team. The member's token is refused at once and the running shift is
  interrupted within about 10 s (while its line waits for the owner's draft in the tab, once that hold ends, at most 75 s), until `factory team resume --member queue-manager` or `--all`.
- **The record:** `factory read team` (state, last line, shifts, spend), `factory read packet queue-manager` (what a shift reads); every event is a row of
  `factory.team_events`. `factory loop list` shows the `team` and `shifts` loops.
- **Off:** pause the member first and let its running shift close (`factory read team`): without the loops nothing ends a shift or interrupts the session.
  Then delete the line and `make deploy`. Delete it before rolling back to a release older than the setting, whose launch refuses an unknown key.

## The Basalt Maintainer

The second member (charter `team/basalt-maintainer.md`), a shift in a tab: it runs while `FACTORY_TEAM` names `basalt-maintainer` too. No clock starts it.
The `basalt-drift` loop wakes it (once a day, only for what moved: a quiet night writes no shift), as do a referral and `factory team refer --to basalt-maintainer`.
A run while its budget parks it keeps its reasons for the first shift after the park; while it is paused they are not kept.
Its packet marks each consumer whose basalt diff is not empty `explore`, and the shift sends one Haiku Explore subagent into each.

- **Read the tab:** `Basalt Maintainer` (`team-basalt-maintainer`) exists only while a shift runs; it is closed once the line is written and nothing is due. `factory read team` and `factory read packet basalt-maintainer` are the record.
- **Stop it and take it off:** as for the Queue Manager, with `--member basalt-maintainer`; its weekly budget and day allowance are `config/team.json`.

## The Throughput Manager

The third member (charter `team/throughput-manager.md`), a shift in a tab, on Opus at medium; its budget is `config/team.json`.
The `team` loop wakes it on what limits the factory (the charter's "Wakes on"; the rules are
`domains/team/throughput-manager-wakes.ts`), checked at each sweep; a referral and a failed shift wake it at once.
It runs while `FACTORY_TEAM` names `throughput-manager` too.
The landing wakes and the packet's first section read `read/landing-watch.ts` (the repos with a batch or a cadence, work
repos never), the flaky test wake `ci_failed_tests` through `read/flaky-tests.ts`, `offload` `read/movable-work.ts` and
`ci-target` the CI ledger through `read/ci-targets.ts`, whose targets per repo are `config/ci-targets.json`: a tenth of the
figure of 29 to 31 December 2026, never under 5, and `unmeasured` for a repo with no entry. `offload` counts the processor hours that stayed on the mini for `not_admitted`,
`not_recognised`, `no_room_or_away` or `held_after_red`, whether a step host stood idle or not. The landing, flaky test,
`offload` and `ci-target` wakes of one day are one shift, from 08:00.

- **Read the tab:** `Throughput Manager` (`team-throughput-manager`) exists only while a shift runs. `factory read team` and `factory read packet throughput-manager` are the record;
  `factory read limits` holds the hours its line is checked against.
- **Beside it:** the hand-run session stays until row thr-read, looks once a day at what the member did and files nothing the member could file.
- **Stop it and take it off:** as for the Queue Manager, with `--member throughput-manager`.

## A verdict taken in a sitting

A sitting (a planning session, or any chat with the owner) that takes his word on an open owner gate or Spec records it
there in the same sitting: `factory gate answer <gate> --answer "<the answer>" --note "<his words>"`, or
`factory artifact verdict <artifact> --verdict <looks_good|with_notes|changes> --note "<his words>"` on his word. Rows written from his notes do not
end the wait: the Issue behind the gate or Spec stays held. The sitting's landing check reads `factory read needs` and
names every open gate or Spec the sitting decided and has not recorded.

## Rebasing a plan file

Leads append rows to `docs/plan.yaml` faster than a check and a CI run take, so a plain rebase conflicts on the last
lines every time. The repo declares the file an append-only aggregator in `.gitattributes`:

```
docs/plan.yaml merge=plan
```

and the rebase names the driver on its command line (git keeps no driver in a tracked file):

```
git -c merge.plan.driver='factory plan merge %O %A %B' rebase origin/master && factory plan check
```

`factory plan merge <base> <ours> <theirs>` keeps master's file and appends what the branch added at the end of it. A
side that also changed existing lines is no append: the driver leaves git's line merge with its conflict markers and
exits 1, so two edits of one row stay a conflict to read. Once master holds `rows: []` (its rows moved to the plan folder), a branch's
appended row stops the merge too: the driver exits 1 and names `docs/plan/<plan>/<key>.yaml` as the place for the row. The resolution ends no merge window and owes no local
`make check`; `factory plan check` after it refuses a duplicate row key. Git's own `merge=union` is not used: it drops
the lines two appended rows share and leaves a row corrupt.

