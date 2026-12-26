# Yours

Who: the owner, at the desk, on the tablet or on the phone. Question: does anything need me, how long will it take, and can
I do it from here? The answer at rest is the read's sentence (count and minutes), then the matters in three groups: Here, At
the MacBook (with its minutes), With your hands. A row is the act, what happens if it is left (at most two lines), the minutes.
Quiet: "Nothing is yours." and nothing else. A list the factory cannot check, or a read that failed, says since when.

**Compact (below 840 px: phone and upright tablet).** The sentence counts only what can be settled there, then Here, With
your hands, and one closed row "At the MacBook, 8 min". A Decision with two short options is answered in its row. A
matter is a page of its own with "Back to the list" (back to the same place): the reply stands at the foot and above the
keyboard, a command reads as the MacBook's, and after an answer the next one that can be settled opens; after the last,
the list says "Nothing more here." An answer without a connection is kept on the device and sent once. Unsent words stay
on the device at every width.

The open matter stands beside the list, in one column in this order: product and when asked; the
act; minutes, place, what it needs; Why you; If you leave it, with the time where one ends; the numbered steps with Open
and Copy; who looks; what was said before; the reply (a Decision's or gate's answers, the field, It is done, Do it
yourself, Not now). A field nobody filled is left out. Hashes, paths, flags and check output stand only in the closed
"The whole text".

## Over any page

The key `y` opens the same list and matter in a drawer at the right (basalt's `Dock`) over whatever page is open, so an
answer does not cost him the page: its scroll, selection and half-written comment stay. `?yours=all` holds the list,
`?yours=<id>` an open matter, so a link and a reload open it. The matter replaces the list in the panel, with "Back to
Yours" above it. `y` closes it; Escape is one step out (the matter, then the drawer) and takes the topmost layer only. No
key acts while he types in a field. On a phone and on `/yours` there is no drawer: the address leads to the page.

## On the Overview

The block in the right column (`components/yours/block.tsx`): the sentence, at most four rows (one that ends within a day
first, with its time in amber), "n more" and "Do them now". A row opens the drawer; "Do them now" opens the first row's
matter until the sitting exists (`dk-yours-sitting`). The rail's badge, the block and the page count the one read.

## Shot rounds

- 2026-12-27 compact layout, seeded and live, three rounds: no P1 of this change open. Carried: the solid accent primary
  button, which is the app-wide theme bridge (Issue 1802).
