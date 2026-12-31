# Yours

Who: the owner, at the desk, on the tablet or on the phone. Question: what can only I do, how long will it take, and can I
do it from here? The answer at rest is the read's sentence (count and minutes), then one flat list: errands, questions of
chats and agents, words he was asked for, and quarantined signals. A row is a blue dot, the act, one line (the quoted words
of a signal, who asks in a chat, else what happens if it is left), the product and the kind, and "takes N min"; an end
within a day is amber with its time. Rows carry no buttons. "Do them now" (the sitting) stands in the head where a matter
needs the MacBook, "Push to MacBook" over the list where a command waits there. Quiet: "Nothing is yours" and what was
settled. A list the factory cannot check, or a read that failed, says since when. The count of the rail, the phone bar,
the Overview and this page is the read's one number. A matter put off stands out of it until its time.

## The matter

One panel (`components/yours/panel.tsx`), 560 px over the right edge, the full screen on a phone; nothing reflows. It opens
from a row (`/yours?item=<id>`) or over any page (`?yours=<id>`), up and down step through the list, Escape and Back close
it, and "..." and the right click give its acts (not now, ask about it, open, copy). In it, in this order: when asked; the
act; minutes, place, what it needs; Why you; If you leave it; the numbered steps with Open and Copy; who looks; what was
said before; one main act with one field. A Decision and a chat's question are the question card (`talk.md`), the latter with
"Show it in the chat", which leads to its message; a quarantined signal its quoted words, "Let it in" and "Turn it away". A field nobody filled is left out;
hashes, paths, flags and check output stand only in the closed "The whole text". On a phone a command reads as the
MacBook's, and after an answer the next matter opens. An answer without a connection is kept on the device and sent once;
unsent words stay on the device.

## Settled without you

Under the list, on the page only: what ended without his answer (`GET /v1/settled`, seven days). Who and why: he is to
trust what he no longer sees. "You may see it differently" comes first (a change he, others or a library's users notice,
or nobody has said), "Technical" (only agents or nobody notice it) behind a closed fold; six lines of each, then "n more".
A line is the thing, under it what was taken (else its proof), its product, its time (on a narrow list under the name, beside the product) and one way back as plain text: Undo
(a Decision's other options open in the row; on a shipped change the row says that this files a new one), Still needed
(his words, then back on his list), Copy command (a pause), Stop or Write back (a chat). The line's name opens the change
in the panel, where the whole proof stands. A week with nothing is one line. Nothing here is new, unread or counted as
his. A pressed line stays and reads what it did. The queue cures of one stretch of one limit are one line, and its Undo
takes back every one still waiting. The matters and these lines stand in one column track (`components/yours/track.ts`).

## Beside the list

At the side from 800 px of page, else under the lists: how many were settled on each of the seven days, who settled them
(the proposed answer, his standing word, an agent, a check, the factory), "What reaches you" (changes of the week against
those that needed a word of his, the owner-load figures of `read needs`), and what he told it to keep to.

## What he told it to keep to

One closed line, "What you told it to keep to, 7". Open: his standing words (his answer with what it covers, or "Not asked again: <matter>"
with his note below it from a turned-back Errand; since when, how often used, Remove, whose toast has Undo), then what he set himself (switches, pauses, settings) with the command that lifts each. Under it the
line of the kept marks. Beside a Decision's options the tick "And from now on", off each time, with the line that says
what it covers; a work project shows none. "Do it yourself" leaves a word by itself and its toast takes it back.

## On the Overview

The block of Yours (`components/yours/block.tsx`), first on the page and beside Look at on a desk. Its head says the count,
"n settled without you" (a link to `/yours#settled`, where the lines and their ways back are; absent at none), "n more" and
"Do them now". Under it at most four rows, one that ends within a day first with its time in amber; none is one sentence. A
name takes two lines before it is cut. A row opens the matter's panel; "Do them now" opens the first row's matter until the sitting
exists (`dk-yours-sitting`). The rail's badge, the block and the page count the one read.

## Shot rounds

- 2026-12-29 the one list, seeded world, 1800, 1280, 800 and 390, light and dark, beside the drawing's #yours scenes. Fixed:
  the row's minutes column did not line up, the question card stood under "The whole text", a held signal's source read
  as a bare word, the phone's reply foot had the page's ground, not the panel's. The design reviewer was not run.

- 2026-12-27 "Settled without you", live data, two rounds and a measured one: no P1 open on the section. The rubric still
  reads "Stop: no" for ten captures of one state whose positional anchor moved. Carried: on the Overview a held read
  fades the sentences to the proof's ink (P2), and a failed read names no cause (P3).
- 2026-12-27 standing words, seeded, frames read by the reviewer: no P1; the two P2 (covering line, quoted word) fixed.

- 2026-12-27 compact layout, seeded and live, three rounds: no P1 of this change open. Carried: the solid accent primary
  button, which is the app-wide theme bridge (Issue 1802).
- 2026-12-30 settled and the side, seeded and live data, 1800, 1280, 800 and 390, light and dark, beside the drawing's
  #yours. Named differences: the figures stand in cards, not flat; "Who settled it" is a ranked list, not a split bar; the
  times read as ages ("2 d ago"); "keep to" is closed at every width; Undo has the shared ghost button's hover ground and
  focus ring, not a frame. 311 words on the live page before, 332 after (the drawing: 426), so not the half.
