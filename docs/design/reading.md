# A document (`/artifacts/<id>`)

The page plan of one document and of a collection's page. The list of documents is `library.md`; there is no second one.
A collection's page is its own, with "Documents" as the way back; opening it marks it read, and it is pinned there.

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
