# Documents (the Library, `/documents`)

The page plan of the Console's Documents place (basalt-design's order). The look is the owner's drawing of 2026-12-25; this
file holds what the page answers and where it departs.

## Question

The owner, looking for a document at the desk or on the sofa: **where is the one I mean, and what waits on me beside it?**
He leaves with a document open, in two clicks or one search.

The answer is the order itself: what he had open last (four cards), then the current documents under the plan they belong to.

## Data

- Row: a document (`GET /v1/library`): a Report that was written to be read, a Concept, or a collection's lead page.
- Measures: minutes to read, steps of its plan built and total; neither adds across rows.
- Dimensions: product (the choice above), plan, month (past only).
- Reference: his own last look (new, changed) and the plan's step number when the text was written (written for N steps).

## Surface

One page. The bar holds the search over text and comments; under it the products (`?product=`, the words in `?q=`). Where the
page is wide, Asks you, Your comments and Measured for you stand at the right; else they follow Open again. At most ten
plans stand open; plans that only measure and the documents beyond the first eight without a plan fold into one line each;
past documents unfold by month. A search of three letters or more replaces the shelves with what it found.

## Marks

One a row, the first that holds: comments of his that are sent and not answered, new, changed, written for another number
of steps (amber: a new text would help).

## Not here

The palette's search (dk-lib-find), the end of the old list, Reading (dk-end-reading; the second view of Documents), a
product's documents on its page (ov-product-page).
