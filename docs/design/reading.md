# Reading

The page plan of the Console's Reading place (basalt-design's order). Reasoned deviations are at the end.

## Question

The owner, opening it at the desk or on the phone: **what is there to read, and what changed since I looked?** He leaves with a
document open, or with every bold row read. Nothing here waits for an answer: that is Needs you.

The hero is the table of For you: unread rows are bold with a dot, and the count beside the filter's word is the length of the list.

## Data

- Row: an artifact or a collection. The figures are counts: pages, revisions, open comments.
- Dimensions: tab (addressed to the owner or not), kind, project, time of the last change.
- Reference: the owner's own seen mark per artifact and collection (`readAt`, `readRevision`, `changedSinceSeen`).
  Relationship: table to document.

## Surface

The table has the page: two tabs in the bar (For you, Agent output, each with its count), a search over titles, and kind,
project and "Show all" as the bar's filters. A document is a page of its own, without the table beside it, with "Documents"
as the way back. A collection still opens in a split: the same table, drawn as cards, beside it.

## Parts

`DataTable` over `useDataTable` (client mode, kind columns; the title and revision cells are own cells), `PageBar` with
`tabs`, `search` and `filters`, `SplitPage`, `ScrollArea`, `Badge`, the Console's `ArtifactView` (unchanged renderer and
comments).

## A document

The question while reading: **what does it say, and where do I say something about it?** Contents stand at the left (from
1100 px of the page; below that in the menu), the title is the answer, one line of facts under it (kind, project, written,
minutes to read, the version, the chat) and then the plan line. Comments stand in the right margin beside their words.
Selecting words shows one Comment button at them (above on touch, C on a keyboard); the box opens on it. Beside the title
stand the verdict, where one is asked, and one menu: the thing's acts, a comment on the whole document, versions and what to
compare with, text size, its chat, plan and Issue, and About this page. Right click on a link to a document gives the same
acts. Where he stopped is kept per browser.

An HTML document that is a page of its own has "Fill the window": the frame takes the whole window, Esc brings the page
back, and the choice is kept per document.

## The line above a document

The question above a document: **how does its plan stand today, and is this still the page to read?** One line per plan
(dot, name, the factory's sentence, the step count the page was written for where it differs, Open plan), and a newer
document of the same kind as a link. It is the factory's word and stands in its own surface above the text, which it never
changes. The dot is green at work, amber where the plan waits for him, grey else. A document of no plan says its product.
Its id, writer, session and how its plan was found are in "About this page", closed in the menu.

## What is new since his last look

A document that changed since he had it open paints the new words green (no number: a comment has one) under "1 of 8
changes" with arrows (N and P), and opens at the top. Removed words stand struck through before the new ones in a plain
paragraph of Markdown, else as "Before: …" at the step. More than half new: no marks, "Rewritten since …", the headings
that are new or gone, and his comments. A newer revision while it is open is a line with Show; the text never changes by
itself. "Show it plain" hides the marks. Compare with stands in the menu. The comparison is the server's
(`GET /v1/artifacts/:id/changes`).

## Columns

Title (an unread dot, bold while unread) · Project · Kind (with pages, Pinned, author, why Show all brought it back) ·
Revision (a chip, tinted when a revision exists his last look did not include) · Changed · You read it (Never, or when and
which revision) · Comments (the owner's open ones) · the row's menu. Priority 1: title and changed. Priority 2: kind and
revision. Priority 3: project, when he read it and comments, which leave first. On a phone a row is two lines: the title and
its age, then project and kind.

## States and copy

Every table takes its phase from its queries. A failed artifact or collection list says so above the table (the Console's
screen note). For you empty: "Nothing is addressed to you. A Report a lead hands over for you shows here." Agent output empty:
"No agent has filed an artifact yet." With a filter or a search on: "Nothing here passes the filters." with a reset.

## Rules of the page

- For you holds what is addressed to the owner (`forOwner` of the contract): a Report no Issue owns that asks for comments or has one of his, or a
  collection with one among its pages. Agent output holds the rest, a lead's evidence included. A Spec or Concept that waits for his verdict is in
  Needs you.
- A row is unread while the server says something changed since the owner looked (a new item, a revision, a reply): the dot,
  the bold title. Older items he never opened are unread too: the table shows what he has not read, whatever its age.
- "Show all" brings back the Specs and Decisions of closed Issues and the older copy of a title; lead evidence is in Agent
  output either way.
- Opening an artifact or a collection marks it read. The row stays where it is with its dot gone; "Mark read" in the row's
  menu does the same without opening.
- Pinned collections lead the table, then the newest change first.
- `j` and `k` move through the rows of the table, Enter opens the row.

## Reasoned deviations

- The question stands under the bar, as on every screen of the Console (`apps/console/DESIGN.md`).
- The title and revision cells are own cells (basalt's `cell` seam): no kind column draws a bold-while-unread title with a
  dot and a link, or a tinted chip beside a number.
- The unread dot carries a waiver for its color: it has no word of its own for a `Status` to hold, the bold title and a
  screen-reader "Unread" are its words.
- Basalt's column tiers hide priority 3 below the width the visible columns sum to, so the project, the read column and the
  comments leave at 1180 and below, not at one chosen width.
- The collection's title is a raw heading with a waiver: the one `PageBar` is the list's.
