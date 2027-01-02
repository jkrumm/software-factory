# Chats (/chats, /chats/$id)

- Who: the owner, at the desk, on the tablet or on the phone, to say something to a product and read what came of it.
- Question: what did I say, what was answered, and what is the agent doing about it now?
- Answer at rest: the talk itself, newest at the foot, the box under it; no figure.

## Surface

One column of the reading width: title in the page bar with the way back to the list; the head, one line of 56 px (where
the chat stands as a sentence, what is wrong beside it, its products, the menu), the talk (`Conversation`), one line over
the box, and the box (`Composer`). That line says what the agent is at, else the agents the chat waits for ("14 agents at
work, longest 35 min"), else the chat's own sentence, and the chat's rhythm beside it. "Stop answering" and "Stop
looking" stand at its end. On a phone the head drops the products, and the rhythm's words give way while an answer runs. `/chats` lists every chat by where it stands (`docs/design/chat-rail.md`, "All chats"); `/chats?new=true` asks "What
should happen?" over the box that begins a chat.

**The box** is one part everywhere. At rest it is one line: "+", "For", the model with its effort, Send; it grows while he
writes. A new chat's box on `/chats` stands open. "Just talk" is its first line and stands there when the page names no product:
no product is guessed. In a chat "For" names its product and another pick moves the chat. While the agent works it says "Add to what it does now". The model menu has one line a tier, the
effort, the factory's choice marked, and at its foot when a fresh agent goes on with the notes.

A new chat the server refuses shows its reason and what was not sent under the box, with "Put it back" (words,
pictures, attached things and "For" return to the box) and "Drop it".

The same box stands at the foot of the Overview, a product, a plan, the page of a change no agent works on, Documents and
a document, each with its own hint. It begins a chat, and the thing shown goes with the message as `about`, with no chip,
so the box stays one line. A room beside a chat has none.

From 1200 px the talk stands left and a side of 360 px right, with tabs over it: Work, Results and Notes, each only
where it holds something (Notes once written: `docs/design/chat-notes-agents.md`); with none the talk stands alone,
centred, 720 px wide. While a change is open Work stands first, else Results. One open result widens the side to 480 px,
since his marks' numbers need 400 px of picture. An open document or a room takes more width, and there the talk is
resizable. When nothing moves (nothing at work, stuck, asking him or able to start) the side is a strip of 44 px with a button and a count a
tab; his own opening or folding of it wins, kept per chat on the device. Below 1200 Talk is a tab beside them. The talk
folds away (Mod+. , and a button in a split). A talk has no tabs of its own (a search hit in its notes opens them), but a room
can stand beside it, as beside any chat (`docs/design/room-beside.md`). A hit in a message opens the chat at it
(`?at=<n>`, dropped once the chat stands there).

**The Work tab.** Question: what is being done for this chat, and does anything hang? It fits its height without a
scroll. One cell a change in the order done, stuck, asks, at work, can start, later (not under eight changes); then
"Asks you", At work (stuck first, six rows), "Next" (three), and folded the rest of each, "Later: n planned, n wait for a
change", Done and "Decided for you" ("Do it differently" starts the sentence in the box). A row ends in how long it asks
or is stuck, where it is, or the change or date it waits for. A cell and a row have the menu of a change. Last "All steps
in order" opens the order, with the day of this chat at its foot: one bar a change over the last 24 hours with his
messages on the first row. The head counts the changes the cells count ("52 of 173 changes are done"). A question is the
docked card, never a group.

**Order** is the plan: the bar with "14 of 18" and its end, under the outcome as title; then the roadmap's one sentence
and the steps as `ChainView`, each with a title and one line. More than six plans are rows with a bar each, and a picker
over one opened plan switches.

Under the steps, what was settled: **You said** (plan.md's `decided`, a click goes to the message) and **Decided for you**
(ships and rows), five lines each and "n more", side by side from the `wide` container class. Undo sends one message and
the line reads "Asked to undo", then "Taken back in Issue n". "Change" in the plan's head puts the plan's name as a chip
on the box.

The drawing is the second prototype ("Just talk" and the chat of the tablet scene) and "New chat". The rail is built
(`docs/design/chat-rail.md`); the side panel is `docs/design/clear.md`, "A chat is a captain". Where it says nothing, `apps/console/DESIGN.md` holds.

**Documents** stand under Results: title, kind, age, open comments, New or Changed, at most 30, then "All documents";
the tab counts what he has not opened or what changed. One opened is the reader every document has, at the width of the
pane: folding the talk gives it the whole width. A newer revision is offered by the reader itself, and an older one is
picked by its number, which Back undoes. In the talk a link to a document opens it here, and comments on one document are
one line. The document's own page says "In the chat <title>". The drawing is scene 3 of the second prototype.

## Cards

- Question: what did this turn set going, is it running, and how do I stop it? Only what waits for him is a raised card.
- A turn reads: his words, the answer, then one line of 20 px: "Worked 4 min, 2 helpers · 3 changes ordered · 08:51". A
  press opens the steps and the orders. His words carry a state only while it is not answered ("Received", "You stopped
  this"); "News" and "Answered" are not said. Where there is nothing to open, the line is the time alone.
- Cards stand outside that line only where they wait for him or the side does not show the work: a plan held for his
  start, a running plan where no side shows Work, a result with a picture, and everything on a phone.
- A landed plan inside the line is one row of 40 px (name, marks, "5 of 14", "Stop the plan" or "Go on"; more steps than one row holds wrap, and the line grows); a click opens the plan's order.
  Where no side shows Work (phone, folded talk tab, a room beside) it is a card: name, "Stop the plan" or "Go on", outcome, bar,
  key of the open steps, when it landed, its steps and dollars. A later landing of the same plan is one line under it.
- A plan held before a step began waits for his start and is a card everywhere: its end if started now, hours and agents
  at once, size, what was not looked at, "Start n steps", "Change it in words" (the plan as a chip on the box).
- An Issue the chat filed is one flat line: title, state, Stop. Stop of an Issue pauses it; he goes on by saying so.
- Every other act is a line inside its turn's line; acts of the agent's own idea have a line of their own, "Its own
  idea": those that follow each other within ten minutes of the first, with nothing of the talk between them, share one.
  The words of the acts are `ACT_WORDS` in `packages/contract`; a server test names a write a chat may make without one.
- A run of looks that found nothing is one line, "23 regular looks, last 10:08"; a look with news ends the run.
- No Approve: a plan runs unless it is held. A card shows what the record says after a click; the click answers in a toast.
- A chat that measures something shows one 120 px chart of that figure after the newest of the talk: a bar a full day,
  the last against the mean of the week before the chat began (`figure` of the chat's read, `read/thread-figure.ts`).
  The figure is one the factory already counts, step wait on the mini or changes shipped, named by the words of the
  chat's rhythm, else of an open measure row of a plan it holds. Changes shipped is named as a count or a rate
  ("changes shipped", "shipped a day", "closed Issues"), never by the verb alone. Words that name neither draw none.
- Not built: a tick beside the talk for each turn from the fourth on (no basalt-ui part).

A question is one card (basalt-ui's `QuestionCard`, `components/questions/card.tsx`), docked over the box until it is
answered: who asks, the one matter, the answers with what each leads to, the proposed one marked, his own words, what
happens without an answer, "Not now" (an agent's question only: it rests until tomorrow morning) and "Answer". Several
are stepped through, "1 of 2"; 1 to 4 pick, Enter sends. The chat's own question and those of the agents under it are
the same card. The talk keeps what was asked where it says more than the card. Once it is answered, or he wrote instead, the talk keeps the question with its answers as a read-only list, the tapped one marked.
The same card stands in the matter of Yours and under the head of the change.
An owner gate of a change is such a question in the chat and on the change; in Yours it keeps its buttons.

**Coming back.** Question: where was I, and what came since? A chat left at its end opens at the first new answer, 16 px
under the top, below a line "New since 09:05" (the time is that message's, a day's name once it is not today's). A chat
left further up opens at his line, and the button says "3 new" and leads to the first. A link to a message wins. The line
stays until he leaves the chat, over a reload too; a chat never read draws none.

**The Results tab.** Question: what did this chat ship that I can look at? Answer at rest: the newest picture as wide
as the side, with its title, "Open the real page" (a new tab; the page is never framed) and since when it is live; two
smaller pictures; the ships without a picture as rows; then the documents. A press opens one result in place, with "All
results" back: its title, whether it was tried live, its picture as wide as the pane; under it his marks, open ones with
their crop, answered ones folded to words and state. A number stands on the picture at each mark's place where the picture
is at least 400 px wide, else the marks stand below alone. "Full size" covers talk and rail (Escape goes back). An address
without a picture is a card; a picture or crop that is gone says so in one line. "Look at it" on a plan or Issue card
opens it. In the talk a marks message is the same marks, open first, six at most.

**Points.** Question: where on this picture is it wrong? A tap on the picture sets a numbered point, a drag a box; the
field for the words stands beside the place from 560 px of picture, else below it. On touch an up or
down swipe scrolls, and a box is a drag that starts sideways. Esc takes the last one back. Send sends all of them as one message, whose text is the numbered list; unsent points stay on the device per picture. While
a point is set, the marks rest. Under the picture each message with points on it is one row ("3 points sent 11:18"). In
the talk the message names its result and shows the picture small with its numbers; a press opens it on the Results tab, each point with the part of the answer that names its number (the take asks the agent for one line a point).

## What the agent shows

- Question: what did it make for me to look at? Answer: the thing itself, named, one click away.
- A document: its title, its reading minutes, its first line. A shipped Issue: its picture, title, "Tried live" or
  "Tested, not tried live". A picture of the agent's: the picture, then what it shows; a click opens it large.
- Each stands where its message stands (no bubble), with the time under it, as the drawing's `card` and `pic` kinds
  (the chats Mail and Sites). Title and state are the record's now; one that is gone says so and opens nothing.
- A shipped card whose change is among the chat's results opens in Results. Every other card opens in the peek
  beside the talk, as every link to a document or an Issue does; "Open full page" leads on. A document the chat lists opens
  under Results, and a chat lists what it has shown.
- A picture keeps a fixed shape, so a late load moves no line, and is never wider than the talk.

## States

- A chat with no message yet (one opened by its agent, or Just talk before the first words) says "Nothing said yet" in
  the middle of the talk.

- Before the first words: "Starting an agent", "Reading your message", "Working for 40 s", "Waits for its helpers", and after a
  minute without a sign "Working, last heard 14:36".
- While it works its last three sentences stand under his message; after the answer they fold into the turn's line.
- While a turn or a message can be ended, the line is a band with Stop, with a lit dot while a turn runs. A stopped
  message reads "You stopped this" with Go on; while its helpers still run the line reads "Stopped. Its helpers finish.",
  else it is empty.
- The running state is said once: the message under a turn at work has no state word, and the Plan panel of a chat with
  no plan repeats the line only where the talk is not drawn.
- The server does not answer: "The factory does not answer. What you write is kept and sent."
- A message the agent was not handed says why, in words; a stuck chat offers Try again.
- Sent from the mini itself: refused in words. A missing number: "No chat here".
- No product has chats on: "Chats are off" on `/chats` (no box) and on `/chats/$id`.

## Look

Stop: the states working, stopped and stopped with helpers at the four sizes, dark and light, beside the drawing. The
reviewer's one open P1 (an empty line held its height) is fixed: an empty line has no band.

Round 1: 1800x1200, 1280x800 and 800x1280 by touch, 390, dark and light, over a seeded day.

## Just talk (`/chats/talk`)

Who: the owner. Question: what did we talk about, and what do I want to say next. Answer at rest: the box, open, then
every talk. Surface: a centred column of 720 px: the box, "Find a word" (titles, lines, what was said and notes), then
Pinned (the talk that once was the only one, first), Today, Yesterday, the last 7 days and the months, a row of 32 px
each with sign, title, one line and time. One talk is a column of 720 px with no side (no plan, progress or tabs), a
head like any chat's, and "For" reading "Just talk". Under an answer: "Own chat from here", on hover or long press,
always under the newest, with no dialog. A new day begins with a thin line and its date.

## Shot rounds

- 2026-12-27 points (tk-result-mark), two rounds: round 2 left one visible P1 (the sent row read as a heading of the marks), fixed after it. The states need input, so `metrics.json` holds no point; their frames were judged by eye.
