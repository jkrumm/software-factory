# For whom (the product picker)

- Who: the owner, at the desk, on the tablet or the phone, about to say something to a product.
- Question: for whom is this, and is that product at work?
- Answer at rest: the button, "For" and the chosen names ("Not said yet" on a new chat with none); no icon, no figure.

## Surface

A button at the foot of the writing box that reads "For" and the chosen names (at most three, then "and n more"),
basalt-ui's Combobox. It opens a list with a search field on top: "Used last" (at most four), then his sidebar groups in
their order. A row is icon, name, one word of state (3 at work, 12 not started, quiet) and the check; a tap ticks or
unticks, so one or several are chosen the same way (tick boxes are issue_12833, basalt-ui draws check marks). On a phone and an upright
tablet it is a sheet from below, elsewhere a popover; rows are 44 px by touch. A chat's "Move" opens the same
list in its dialog. The drawing is scene 4 of the second prototype.

One part for every place that asks for a product: the filters of the Overview, Documents and Delivery take it when they
are next touched.

## States

- The product comes chosen: from the page he came from, else what the last chat was for. A kept draft keeps its choice.
- Several: checks on the rows; the button names them ("Argo, Factory"), with none "Not said yet" on a new chat.
- A chat's own box takes one product: the pick moves the chat, and under the list stands "Several products".
- A search that names none and can be no new name (see below): "No product by that name"; Enter picks nothing.
- The state is not read: the rows have no word.
- A new product: the last group, "New product". With a name typed that no product or repo has, the row says "New: Garden"
  and Enter takes it; with none typed it says "A new product…", and picked it reads "Type its name in the search". The
  names of open chats stand under "New from you". The chosen one stands alone, with a plus on the button. In the rail and
  the chat's head the name stands as a product with "no repo yet".

## Look

Round: 1800x1200, 1280x800, 800x1280 by touch and 390, dark and light, list open.

Round 1: the sheet is at most 640 px wide and its names are one size larger. The row's "12 waiting" reads "12 not started", the Console's word
for it. Since basalt-ui 3.75 the composer's foot takes an app's control, and "For" stands there.

Round 2 (a new product): 1800x1200, 1280x800, 800x1280 by touch and 390, dark and light, list open, a name typed,
chosen, and the chat of a product without a repo; beside scene 4 of the second drawing.
