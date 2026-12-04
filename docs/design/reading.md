# Reading

The page plan of the Console's Reading place (basalt-design's order). Reasoned deviations are at the end.

## Question

The owner, opening it at the desk or on the phone: **what is there to read, and what changed since I looked?** He leaves with a
document open, or with the list cleared by a read mark. Nothing here waits for an answer: that is Needs you.

The hero is the list "Changed since you looked", with the change in words; its length is the count.

## Data

- Row: an artifact, a collection or a running endeavour. No measures to add; figures are counts (pages, shipped, open, waiting).
- Dimensions: kind, project, time of the last change. Time step: the period of the change (this week, earlier).
- Reference: the owner's own seen mark per artifact and collection. Relationship: list to document.

## Surface

A split page. Left, one scrolling column of four sections that share the selection: Changed since you looked, Endeavours,
Shelves (pinned collections), All by date. Right, the chosen document (the artifact view) or collection. Kind, project and
"Show all" are the page bar's. Below the wide tier the list shows alone, and a chosen item takes the page.

## Parts

`SplitPage` (panes), `PageBar` with `filterSlot`, `RowList` (Changed, Shelves, All by date), `Card` for the
endeavours' wrapped summaries, `ScrollArea`, `EmptyState`, the Console's `ArtifactView` (unchanged renderer and comments).

## States and copy

Every list takes its phase from its query. A failed artifact or collection list says so above the lists (the Console's
screen note); failed endeavours say so inside their own card. Changed empty: "Nothing changed. New and revised artifacts
show here." A row says the change in words ("Revision 3: …", "New page: …"), never a state word alone.

## Rules of the page

- An item is **new** when the owner has no seen mark and it was filed in the last 7 days; older unmarked ones are in All.
- A Decision is never listed as changed: it waits for an answer, which is Needs you's, and it takes no read mark.
- Opening an artifact or a collection marks it read. An item opened in this visit stays in Changed, marked Read, until he
  leaves Reading, so `j` and `k` keep their place; "Mark read" removes it at once.
- With nothing chosen, the right pane shows the first item without marking it read; a mark or a new revision leaves it
  there, a new kind or project filter shows that list's first.
- `j` and `k` step through the list and render each item.
- An endeavour with no shipped, open or on-hold work shows its title and kind on one line. Others keep their figures and summary.

## Reasoned deviations

- The question stands under the bar, as on every screen of the Console (`apps/console/DESIGN.md`).
- The item shown before one is chosen has no mark on its row: no shipped list part shows "showing" without choosing, and its
  title heads the pane.
- A list card holds at least three rows of height (basalt-ui's rule), so a shelf of one leaves space.
- A row's title and its line of words are cut with an ellipsis (the full title on hover): basalt's list rows never wrap.
- The collection's title is a raw heading with a waiver: the one `PageBar` is the list's.
