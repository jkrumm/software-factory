# For whom (the product picker)

- Who: the owner, at the desk, on the tablet or the phone, about to say something to a product.
- Question: for whom is this, and is that product at work?
- Answer at rest: the button, with the chosen product's icon and name; no figure.

## Surface

A button beside "For" on the New chat box, basalt-ui's Combobox. It opens a list with a search field on top: "Used
last" (at most four), then his sidebar groups in their order, and under the scrolling list one button, "Choose several".
A row is icon, name, one word of state (3 at work, 12 not started, quiet) and the check. It is a popover at every width,
with rows of 44 px by touch: Combobox's sheet for a phone does not scroll (issue_12379). A chat's "Move" opens the same
list in its dialog. The drawing is scene 4 of the second prototype.

One part for every place that asks for a product: the filters of the Overview, Documents and Delivery take it when they
are next touched.

## States

- The product comes chosen: from the page he came from, else what the last chat was for. A kept draft keeps its choice.
- Several: checks on the rows; the button says "Argo and 2 more", with none "Several products".
- A search that names none and can be no new name (see below): "No product by that name"; Enter picks nothing.
- The state is not read: the rows have no word.
- A new product: the last group, "New product". With a name typed that no product or repo has, the row says "New: Garden"
  and Enter takes it; with none typed it says "A new product…", and picked it reads "Type its name in the search". The
  names of open chats stand under "New from you". The chosen one stands alone, with a plus on the button. In the rail and
  the chat's head the name stands as a product with "no repo yet".

## Look

Round: 1800x1200, 1280x800, 800x1280 by touch and 390, dark and light, list open.

Round 1 found the list looking complete while "Several products" lay below it: the toggle now stands under the scrolling
list (pinned in the sheet's footer; the popover's list takes the height the window leaves), the sheet is at most 640 px wide and its names are one size larger. The row's "12 waiting" reads "12 not started", the Console's word
for it. "For" stays above the box: the composer's footer
takes no control of an app.

Round 2 (a new product): 1800x1200, 1280x800, 800x1280 by touch and 390, dark and light, list open, a name typed,
chosen, and the chat of a product without a repo; beside scene 4 of the second drawing.
