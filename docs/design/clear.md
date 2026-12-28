# The Console made clear (binding design)

The owner, 28 December 2026: "The software factory still feels overhwleming and not so clean ui implemented throughout regarding sapcing and specific component rednering and clarity. We want to offer amazing overview and great desnse overview without bein overwhelming and fully feature complete and rich." And: "clear Layout and seperation and clear flows and amazing navigation and right click and clear behaviour without loosing capibility. Model selector. Great overview in Projects and global."
Only those words are his. Every other choice here is this plan's, from ten readings of the live Console and two challenges of this page and three fresh reviewers of the drawing. Where this page and an older one of docs/design disagree, this page wins.

## Five laws
1. **A fact stands once on a screen,** at the place where it is explained. No figure is repeated by a card, a tile and a head.
2. **One name for one thing.** queued, building, checking, reviewing, landing, going live, proving, shipped; set aside. "Live" is said only where a change was seen live. What he paused or put off is "paused by you", grey, and never counts as waiting for him. Product, chat, plan, step, change, agent, result, document. No other word for any of these on any page.
3. **Nothing is lost.** What leaves a resting screen lives in the thing's menu, its panel or one level below, and the row that removes it says where.
4. **Quiet when quiet.** The same positions with less ink. An empty section is one 13 px line, an empty column gives its width away, an empty side is closed.
5. **The page says what the thing is before how it was made.** Result, then state, then the way.

**The drawings carry the data.** The owner, 29 December 2026: "the console diagram and charting goes into a good direction already but still imrpveoemtns possible of course I like the effective overview of all data to be achieved". Charts and diagrams stay and get better: larger, exact, named on the mark, on shared axes, with a hover that reads every value and a click that opens what was counted. What goes is repetition, prose, boxes and empty space, never a series of data.

**A budget keeps it so:** the Overview shows at most 450 words and 60 controls at 1800 by 1200 (901 and 123 on 28 December 2026), any other page at most half of what it shows that day. Every row that changes a page measures it before and after.

## The frame
**The rail holds places. Views of one thing are tabs. A path on top leads up and sideways. A panel is a glance.**

Rail, 240 px, from the top:
1. Mark and "Factory", fold button. One line: New chat (N) and Find (Cmd K).
2. **Overview**, a row like the others; at its right the lamp and the number of agents at work, or in red "2 broken". No card, chart or legend.
3. **Yours** (count, minutes) · **Work** · **Results** · **Limits** (an amber dot only when an act of his helps) · **Documents** (new).
4. **Products** ("All 18" leads to /products): "Just talk" first, then products with an open chat or a pin, alphabetical, each a row of 32 px with one sign: red broken, else blue new for him, else a green count of agents. Under it stand its chats that are new, at work or pinned, fifteen in the whole rail; the rest is a number that opens. Last "Several products" and "All chats", ended ones too. Rows never move under the pointer.
5. Nothing called "Before": an old page goes in the ship that replaces it, once the table "Homes" below holds for it.

A chat's row: title (one line, bold when new), under it one line made by the server from facts: the open question, else "3 at work, 2 wait", else "6 done, 1 for you". At the right "Asks you" or the time.

**The path** stands in the header of every page: "Argo / Mail in daily use", "Work / Building / Drafts have their own tab", "Limits / Mini". A click on a part goes there; Find goes sideways. The path is also the window's title. At the right of the header: the live status, and "Beside a chat" as an icon (key B). The count of Yours stands in the rail alone; on a phone in the bar.

| Place | Question | Views | Takes in |
|-|-|-|-|
| Overview / | Is all well, what needs me, what came out, what runs, what is stuck | none | |
| Yours /yours | What only I can do | none | Needs you |
| Work /work | What is on its way | List, Flow | Queued, At work, set aside, the old Work with its search, filters and saved views, Flow, the chain, the standing agents |
| Results /results | What came out, was it worth it, how fast | What came out, How fast | Shipped, Look at, Impact, Delivery, targets, changes to the machine |
| Limits /limits | What holds it back | What holds it, Subscriptions | Bottleneck, Machines, Subscriptions (kept whole) |
| Documents /documents | What was written for me | none | Library, Reading ("Agent output" is a filter) |
| Products /products, /products/<key> | How does one product stand | Overview, Plans, Work, Documents, Setup (with health); Work and Documents are the global parts with the product as their filter | the project pages, the runway, the roadmap |

**The change of the frame is one ship:** at first the places hold today's pages as their views (Work: Queued, At work, Flow; Results: Shipped, Delivery, Impact; Limits: Bottleneck, Machines, Subscriptions), then one place at a time is joined inside. An old address redirects, with its filters, when its successor holds everything it held. No name enters the rail before its page works.

Phone and upright tablet: Overview, Yours, the middle act (microphone or new chat), Chats, Find. The other places are a grid at the top of an empty Find and of Chats. Under 840 the bar, from 840 an icon rail, from 1200 the open rail.

**Homes** (nothing is lost; this table is the check)
| Today | Home |
|-|-|
| The page's own acts and recent things in the palette | Find: "Open again", then the acts of the thing in view |
| The drawer of Yours (G Y) | G Y opens Yours, a matter opens in the panel |
| Who uses a limit, what speaks against a cure, other cures, tried before | the panel of a limit |
| A machine: 24 hours of load, what runs now, waits, why work stayed, the MacBook's mode, who calls GitHub | the lane in Limits and the machine's panel |
| Changes dropped in the last day | Results, a filter |
| The schedule of dated changes | Work, Cannot yet, "A date", sorted by time |
| Changes to the factory with verdict and Undo | Results, How fast |
| Loops, team shifts, what a helper moved | the panel of a standing agent in Flow |
| Paused plans | Work, "Paused by you", and the product's Plans |
| A chat that looks by itself, its Stop | the line over its box |
| Agents' documents, a document's versions and text size | Documents, the filter "By agents"; the document's menu |
| An agent's screen, diff, helpers, the agents before it | the agent's page; "How it was built" |
| Judges, finders, seats, CPU hours, memory by class, the capacity loop, team budget, processes | the command line (`factory read ...`): agents use them, he does not |
| Yours: "What you told it to keep to", Take back | Yours, last fold |
| Needs you: push to the MacBook, promote or dismiss a held signal, asks between agents | Yours |
| Impact: worth an act, not useful, what came of decisions, work by week | Results, What came out |
| Impact: done twice; Figures: targets, friction, agents' yield; Changes | Results, How fast |
| Bottleneck and Machines: a repo's places, lending, the MacBook's mode | Limits, beside the cure |
| Day, 7 days, 30 days | the head of the clock |
| Marks on running pages, checks | the product, Setup |
| Pulse: activity, runway, plans | Results, Products, a product's Plans |
| Queue curve, set aside, chain | Work |

## The grammar
1. **Grid.** 12 columns, gap 32, page padding 24. A page is either full width or 8 to 4. Under 1200 the side goes below.
2. **Head.** The path, then the answer as a sentence: 24/32 semibold, its top at the same height on every page, never cut (at most two lines); under it one line of facts in 13. Every page has it. The acts of the page stand at the head's right end. The first section starts at 144, with a tool row at 192. One tool row: tabs left; search, filters, period right. The side column is 480 wide, on every page at the same place.
3. **One change is one mark, the same everywhere:** belt, Flow, a plan's bar, Order, a chat's card, a row. Shipped solid grey, at work solid ink, can start a full outline, cannot yet a dotted outline, stuck amber. Hovering it in one place lights it in every other on the page and names it; a click opens its panel; when it moves to the next station it glides there.
3. **Six sizes:** 24 the answer, 20 a figure (at most three on a screen), 15 section title and chat text, 13 rows, 12 quiet, 11 axes. Weights 400 and 600.
4. **Four gaps:** 4 inside a row, 8 title to body, 16 between blocks, 32 between sections. A hairline separates sections that stand under each other.
5. **Three surfaces that differ to the eye:** the frame (rail and header), the page, one well for a chart or a station (at least 1.08 to 1 against the page). A raised card only for what is picked up or opened as a whole: a document, a plan, the writing box, a question. Never a box in a box.
6. **Three rows:** 32 for one line, 48 for two, 72 with a picture. One row design for a change everywhere: sign 28, name, one grey live sentence or cause, product 112, seat 104, meter 72, time 56. The group head carries the state and the count, so no row repeats them. Text is cut at the row's edge only, whole in the panel.
7. **Charts fill** their column. The past takes at least three quarters; the future is drawn only up to a named date in it. Heights 120, 200, 320. At most three grid lines. Names stand on the marks or in one line under the chart. Bars that are compared share one scale, and none is cut without saying so. Hover is the same on every time chart: the column, the figures on the marks, one line in the head. Axes say 06, 12, 18, midnight as the date, now as 13:00.
8. **Tables fill.** The name column takes what is left; the last column ends at the right edge.
9. **Colour:** grey is normal. Blue is his or new for him; amber: an act of his helps; red: broken, for him or others; green: only the lamp of something at work in the rail and the lists of chats, and the verdict "it worked". The limits' colours exist only in the band of hours and are the same in light, dark and every place. A mark that stands on more than a third of the rows goes.
10. **Loading** keeps path and head with the last known sentence and its time, and draws rows at their height. Never a grey slab.

## The acts
- **One list of acts per kind of thing** (lib/acts.ts, basalt-ui's Action): chat, message, plan, step, change, agent, standing agent, product, document, machine, account, matter, figure. The same list, same words and order, is the right click and long press, the "..." shown on hover and focus (always on touch), the panel's foot and the palette's first group once he types (an empty Find starts with "Open again"). An act that cannot be done now stays, grey, with its reason. Changes, chats and products come first, another kind when its page is joined.
- A list has at most seven lines; it ends with Open, Copy link and "More", which holds the rest (Open in new tab, Open beside a chat, Copy command).
- **Rows carry no buttons at rest,** except Undo in what was settled without him and on a cure the factory took. The panel shows one main act as a button.
- **A click** on a change, agent, machine, account or matter opens the panel; on a chat, product, plan or document its page. The panel's title leads to the page.
- **Panel, page, dialog, menu.** Panel: a look at one thing beside the list, 560 px, over the right edge, nothing reflows; one slot, up and down step through the list it came from, Back returns, full screen on a phone. Page: what he stays in. Dialog: only a new thing with more than one field. Choosing one of a list is a submenu with search. Whole window: a picture and the sitting.
- **An act is a write with Undo, or a sentence to a chat,** and shows which. What starts, drops, files or reorders work goes as a written sentence to the thing's chat: "Said to Argo's chat", with Open, and Undo while it is unread. After an act the row, the counts and the panel change at once.
- **"Build it next"** is the main button only where the order alone holds the change; where a date, a gate or another change holds it, it stands grey with that reason.
- **A link carries its filter,** shown as a chip with an x.
- **Focus** returns to where a menu, panel or dialog was opened; a list and the rail are one stop with arrow keys inside. On touch every target is 44 px.
- **Undo instead of a question,** on every act that can be taken back, in the toast and in the menu. It stands only where a way back exists; what is live already says "Do it differently", which goes to its chat.
- Stop on a chat ends its turn; the toast says "8 agents go on" with "Stop them too".
- Words: Undo, Stop and Go on (work), End (a chat), Not now (a matter), Look (a result), Open (a place), Ask (about anything), Build it next.
- Keys: those of today stay, G and a letter for the new places; no others. Rows are not marked.
- **A form:** title, fields under each other with the label above, one line that says what will happen, one main button named by its verb. Focus in the first field, Cmd Enter sends, errors under their field, the draft stays.

## A chat is a captain
It plans, orders work, watches it, wakes when it ends and reports. It is drawn so.
- **Head:** title, the same line made from facts as in the rail, at most three counts. State: Asks you, Working, Waits (for what), Came back, Quiet.
- **The talk** holds two voices: his words at the right, the agent's prose without a bubble. What the factory tells the agent is one thin line with a fold. In a turn: his words, the answer, one line of work ("Worked 4 min"), cards.
- **The side** has Work, Results, Notes, each only when it holds something; with none the talk stands alone, centred, 720 wide. It opens on what matters: a question, then a result, then work.
  - **Work:** plan steps and single changes alike, grouped Asks you, At work, Waits (with cause), Done (folded). Head: counts and the model the agents run on. A row opens the agent or the change in the panel. "Order" shows the graph of open steps only.
  - **Results:** pictures large, documents, shipped lines without a picture, "Open the real page".
- **A question** is one card, the same in the chat, in Yours and on the change: who asks, one matter, two to four answers or his own words, the proposed answer, and what happens without an answer. What can be undone is not asked, it is done and told. In the chat the card stands docked over the box until it is answered, "1 of 2" when there are several; a thin trace stays in the talk. A question of an agent under a chat arrives there as this card and the answer goes straight to that agent.
- **While it waits:** a line over the box, "Waits for 2 builds, 14 min".
- **The box:** one row at its foot: "+", For, **the model** ("Opus, medium"), Send. While it works Send adds to the running turn, and the box says so.
- **Model:** a menu with the tiers by name (Haiku, Sonnet, Opus; Fable once it is a tier), each with one line what it is good for, and the effort beside; the factory's own choice is marked. It holds from his next message; where a fresh agent has to take over, the menu says "a fresh agent goes on with the notes". For a change not yet started the choice goes as a message to its chat.
- Later, when he misses it: "@" in the box, words held for after the turn, moving work between chats.
- **The start:** "What should happen?", the box with For and the model, and under it the three chats that go on.

## The texts
| Field | Written by | Rule |
|-|-|-|
| name | who files it | at most 60 characters: a thing or an effect; no path, list, version spelled out, or repo prefix |
| why | stored today, now shown | its first sentence |
| result | the agent when it ships | one sentence: what there is now |
| cause | the server, as fields | kind, the thing it waits for, until when, ended by him or by the machine |
| full title and facts | as today | behind "The whole order" |
Never a refusal: a missing name is made by code from the title, with a notice. Times leave the server as instants; the page writes them in his zone. Equal version bumps over many products are one row.

## The pages
**Overview, 1800 by 1200, without scrolling on a normal day.** The answer, made once on the server for all pages, the first that fits: broken, back after two hours or more, what holds it back, quiet; under it one line of facts, where a clock that runs out keeps its button; "The week" shows after three days away · faults, only while open · Yours (left, with one line "38 settled without you") beside Look at (up to five pictures) · the belt: queued with why it cannot start, the stations with one square per agent, shipped with "59 you or others can see, 77 not seen live"; under it one line for what is stuck and at its right four small meters: mini, MacBook, VPS, GitHub · the clock at full width (200 px: shipped, the band with words, at work, marks of changes; Day, 7, 30 days in its head), and under it the products on the same hours (seven and a rest) · the writing box at the foot, 48 px, growing on focus. A fault may push products below the fold, never Yours. Hovering an hour draws one rule through clock and products; a click opens that hour in Results; dragging marks a stretch.
**Work, List:** groups Stuck, Asks you, Building to Going live, Can start, Cannot yet (by cause), Set aside. **Flow:** the picture he asked for: sources, queue, stations, live and what came back, each dot an agent, the standing agents as one line each with their last act.
**Results, What came out:** one split bar who can see it, pictures first, then the rows by day. **How fast:** filed to live by product, worked and waited, then the targets and what the machine's changes brought.
**Limits:** the sentence, the cure with Undo, one time axis: a lane per cause, a lane per place with its limit; the three accounts. **Subscriptions** stays as it is.
**Products:** one row a product, 32 px: its 24 hours, live, at work, queued, lasts, plans, health, yours. **One product:** state sentence, what came out with pictures, open plans with bars, its 24 hours; side: chats, documents, its parts. Views as tabs. A product with a report open carries a sign before its name; the table is sorted: yours, stuck, at work, then the quiet ones.
**A plan** has the address /products/<key>/plans/<plan>, opened from a chat's Work, its product and Find: outcome, progress, date; the groups of Work, Cannot yet by chapter, Shipped by day; "Order" draws open steps only, names whole.
**A change:** path, name, the result or else the why, state; picture or, while it runs, the agent's step and last sentences; side: why, decided for you with Undo, its plan and chat; folds: How it was built, Checked, History, The whole order. The panel is this page's top.
**Yours** is the one list of what waits for him: errands, questions of chats and agents, words he was asked for, held signals. Its number, every blue sign and "Asks you" count this list. A matter: why, what if not, steps, one main act, one field, the rest in "...". Settled: what he may see differently first, the technical rest folded.

## The ground
One read for the frame; one read per product by its key; a chat's read carries its work and its model; one find over chats, changes, documents, plans and products. The page trusts the stream and polls only while the stream lags. One definition per word in one place (NOW_WORDS), used by page, CLI and skills. Old reads go when their last page has gone.

## The order
**First:** (1) the Overview says each fact once, its clock at full width, one verdict; (2) bumps fold, names and causes are short, everywhere; (3) one head, one row, one empty line and one loading state in all rooms, in one ship. **Then:** (4) the chat: its work, no empty side, the question, the model; (5) the rail and the path in one ship over today's pages; (6) one menu for changes, chats and products. **Then** one place after another is joined inside, each replaced whole: Work, a change, a product and its plans, Limits, Results, Yours, Documents. The old reads go last.
A ship changes one thing everywhere or one place wholly. He never lives in half of each.
