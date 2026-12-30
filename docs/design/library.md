# Documents (`/documents`)

The page plan of the Console's Documents place (basalt-design's order). The look is scene #documents of the owner's
`clear` drawing; this file holds what the page answers and where it departs.

## Question

Who: the owner, at the desk or on the sofa.
Question: **what is new to me, where did I stop, and where is the one I mean?**
Figures: documents new to him and the minutes they take; documents kept; his comments and what became of them; per plan,
steps shipped of steps.

## Data

- Row: a document (`GET /v1/library`): a Report written to be read, a Concept, or a collection's lead page.
- Measures: minutes to read, steps of its plan shipped and total; neither adds across rows.
- Dimensions: product (the filter), plan, month (past only), kind (the tab: all, plans, pictures, by agents).
- Reference: his own last look (new, changed) and the plan's step count when the text was written.

## Surface

The head (a sentence and one line of facts), then the tool row: the tabs All, Plans, Pictures, By agents, the search over
text and comments (`?q=`) and the product (`?product=`). "Open again" holds three cards, each with where he stopped: the
heading, "6 of 16 min" or "read", kept in the browser. "New to you" is up to eight rows. "By plan" holds a plan's name and
progress beside its documents, the rest and the past behind one "N more". "Your comments" stands at the side on a wide page
and after the list on a narrow one. The writing box stands at the foot. A search of three letters or more replaces all of it
with what was found. "By agents" is one list, newest first: what agents wrote for their own work.

A product's Documents tab is the same page held to that product, without the foot box of its own.

## Marks

One a row, the first that holds: comments of his that are sent and not answered, new, changed, written for another number
of steps.

## Reasoned deviations

- "New to you" is a list of its own, where the drawing marks new rows inside their plan with a dot: the plan row asks for
  "New to him" before "by plan".
- Rows carry no "..." (`acts.md`): right click, long press and Shift F10 open a document's acts.
- The search and the product filter stand after the tabs, where basalt-ui's `PageBar` puts them.
- A collection's page has no list beside it, and no list names collections: Find (Cmd K) and its address lead to it.
