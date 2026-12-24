# MOSS on the Mac and the iPad: the approved design

Written part by part as the owner approves it. What is not here is still open. Sizes are in points.

## The Mac's top bar (approved 2026-12-23)

One bar across the window's top, in the bots' strip's own ground, so bar and strip are one piece round the page. Mac only: the iPad has none, and the Windows and Linux windows are not designed yet.

| What | Value |
|---|---|
| Height | 44, the whole width; it drags the window |
| Ground | the strip's, `--list-bg`: `#F6F6F6` light, `#131313` dark; no line under it |
| The window's buttons | the system's own, at x 15, y 15 (`trafficLightPosition`), as far from the left edge as from the top |
| Bell, sidebar button | at the right end: 28 x 28 each, 4 apart, 8 from the top and the right; signs 20; no glass, as nothing passes under them |
| Under the pointer, or open | `--hover` behind the sign, a rounded square of 28 with corner 8, the same as on every sign of both strips; a row with its name is 32 high and wears it whole. The iPad's, for a finger: signs 22, the square 36 with corner 10 |
| The right sidebar's signs | on one line with the sidebar's button: 22 from the window's right side; its strip is 44 wide while a page is open. The page's name and its expand button stand level with the first sign, the expand button under the bell (54 from the side) |
| Closing the right sidebar | it slides out whole in 0.32 s as it was: the rows keep their names, an open page stays and keeps its width; only then is it put back to the rows |
| The bell's list | its top 46 under the window's |
| The page | starts under the bar; radius 16 only where bar and strip meet (top left; top right while the right sidebar is open); a 1 pt rim (8 % black, 16 % white in dark) and a soft shadow (`0 0 20px`) |
| The bot's face and name | stay on the page, not in the bar. A press on the name opens the bot's look (below) |
| Plus | its middle 22 under the bar, level with the right sidebar's first sign |

States: light and dark, the small window (760 x 600) and the right sidebar open were looked at. Full screen (where the system hides its buttons) was not.

Where it is: the end of `src/window/window.css`, and `trafficLightPosition` in `src/main/index.ts`.

## Question cards (MOSS Code's approved 2026-12-23; the bots' as asked for that evening)

Both show one question at a time and say nothing about who asks (a screen reader still hears it). A card wears the rim a coding session's block has: 1 pt, 16 % of the text's colour over the ground.

### A bot's question, in MOSS (Mac, iPad, iPhone alike)

It stands in the conversation, after the bot's words, up to 440 wide, and looks as a choice does: a bubble with a tile for each option.

| What | Value |
|---|---|
| Ground, corner | the bot's bubble; 24; 6 round the tiles; the rim |
| The question | over the tiles, in the messages' own size and weight, never bold; it begins where a message's words do (16 from the bubble's edge, 13 from its top), and so does Skip. The question's short name isn't shown |
| Arrows | only with several questions, at the top right, on the question's first line: back, `1/2`, on. One with nowhere to go is faint |
| Options | tiles 6 apart, corner 10 (iPad and iPhone 12), the same as Next, 8 % of the text's colour; under the pointer 12 %, pressed or chosen 18 % with a check at the end |
| Own answer | the last tile, "Something else"; Return in it does what the button does |
| Foot | Skip at the left; at the right a black rounded rectangle (Mac: 32 high, corner 10; iPad: 38, corner 12) with the Return key after its word, in the messages' size and weight, not bold: "Next" while another question has no answer (it goes to that one), else "Done", which sends them all; its word and key are 60 % until this question has an answer. Return presses it from the empty message box and from a marked option |
| Keys of the options | Option (Alt on Windows and Linux) with 1, 2, 3 marks that option, the number after the last one puts the cursor in "Something else"; each tile names its key at its end, in a grey key rim, after the check mark. Not Command: that goes to a bot. Only on the card that has the keys; on the iPad and the iPhone only with a keyboard attached |
| Several cards open (a bot may ask up to four) | one card has the keys, and only its button shows the Return key: the one that came last, until the person presses or writes in another; answered or skipped, they go back to the one before it. The iPad and the iPhone show one open card at a time |
| Pressing an option | marks it; nothing goes on by itself |
| Height | the tallest question's, with Skip at its foot, so the arrows stay where they are |
| Motion | the questions fade over 0.16 s; none with reduced motion |

Where it is: `BotQuestionCard.tsx` and `.ask` in `src/window/parts.css` on the Mac; `BotQuestionView` on the iPad and the iPhone (its answering is `QuestionRun`, which MOSS Code's card shares).

### A coding agent's question, in MOSS Code (iPad, iPhone)

It stands in the message box's place, as wide as the box: the agent waits for it. The desktop's own is `CodeQuestion.tsx`.

| What | Value |
|---|---|
| Ground, corner | the page's in light, one step lighter than the page in dark; 28; the message box's shadow |
| Options | rows of at least 46, corner 18: a letter in a tile of 30 (corner 9), the name, a line under it in the footnote size; "(Recommended)" at a name's end shows as a small grey tag |
| Several may be chosen | a box of 20 to tick in the letter's place, "2 selected" in the foot where it fits, and a black "Next", "Send" or "Send all" |
| Own answer | the last row: chosen while it is written in; the microphone (a picture for now) and a round send button stand in it, with the Return sign when a keyboard is attached |
| Foot | `‹ 1 of 2 ›` at the left, only with several questions; Skip at the right |
| Pressing an option | answers that question and goes on to the next one without an answer; the last one sends them all |
| Attached keyboard | A, B, C choose; Return sends the own answer |

Skipping a coding agent's question: the engine takes it as an empty answer and does not tell the agent it was skipped (`session.answer` in `packages/core/src/bots/rpc.ts` drops `skipped` for a question that isn't a bot's).

Not looked at: a very long question, the card over the keys on the screen, a small iPad window.

## A choice in a reply (the owner's word, 2026-12-24)

The same bubble and rows as a question card: the rim, rows 6 apart and 6 inside it, 42 high on the Mac (words 14 from the row's side) and 46 on the iPad and the iPhone, the same greys at rest, under the pointer, pressed and taken. It is always 260 wide, whatever its rows say; longer words take another line. While the bot still works the rows can't be pressed and look the same.

## Links in a reply (the owner's word, 2026-12-24)

Each link of a links form is a block of its own and looks as a coding session does: the bubble's grey, corner and rim, 4 apart (as sessions), 340 wide on the Mac and as wide as a session on the iPad and the iPhone. A grey globe, the title, one line under it, the arrow at the end. The line is what the bot says of the page; the site's name stands there only when it says nothing (on the Mac a hover names the address too).

## A map in a reply (the owner's word, 2026-12-24)

The map (224 high on the Mac, 236 on the iPad and the iPhone) with a message's corner and the rim, and under it a block for each place, 4 apart and as wide as the map: the same block as a link, 340 on the Mac. In the globe's place the place's number in a circle, in the bot's colour for the one the map stands on. A press on the block brings the map to the place; the arrow opens it in Apple Maps (OpenStreetMap where there is none). There is no "Show all places". On the Mac "Explore in Apple Maps" and "Show streets" are small buttons in the map's lower left corner.

## Photos in a reply (the owner's word, 2026-12-24)

Side by side, 12 apart, each in its own shape at one height (252 on the Mac, 214 on the iPad and the iPhone) with a message's corner and the rim, and no ground beside it. One wider than 88 % of the strip, or narrower than 140, is cut to that. The strip is at most 540 wide.

## Files in the Mac's top bar (the owner's word, 2026-12-24)

A file that is pressed (in a reply, a photo, the right sidebar's Files, the bot's folder) opens as a tab in the top bar and fills the page. Only files stand in the bar, no bot and no chat: they are simple file viewers. The chat is there again when a bot is chosen, on Escape, on a press on the tab in front, or when the last file is closed. The files are the window's: they stay while bots are switched. A file that is open already comes to the front instead of opening twice.

| | |
|---|---|
| A tab | 40 high, from 4 under the window's edge down to the page, its words on the bell's line; 4 apart; always as wide as its name needs, up to 220 (a longer name fades at its end); with more than fit the row scrolls and fades over 20 where more of it is; from the page's round corner to the bell |
| In it | the kind's icon and the cross at the bar's icon size (20; the cross in a square of 28, 4 from the tab's upper and right edge), the name without its ending, in the messages' size (15), between them (the whole name shows under the pointer); the cross is always there |
| The one in front | the page's own ground and one with it, no line between them: upper corners 12, and at its foot it runs out to both sides into the page's edge with a corner of 14, all continuous; the page's rim goes round it |
| The others | grey words on the bar; under the pointer a rounded fill (corner 12, continuous) that ends 4 above the page |
| The page | a picture or the document's first page up to 760 wide, "Open" and "Show in folder" under it; a text file as text |
| Highlights | the grey square under any sign of the bar and the two strips has a corner of 8, continuous. A tab's cross has a stronger one, seen on the page's ground too: 9 % of the text's colour on light, 17 % on dark, 24 % pressed |
| Closing | the cross, the middle button, Command W; the tab before it comes to the front |
| Keys | Control Tab and Control Shift Tab go through the tabs |

Windows and Linux have no such bar yet: there a file still shows in the right sidebar.

## No row of pages on the Mac (the owner's word, 2026-12-24)

The row at the foot (Chat, Routines, Files) is the iPad's and the iPhone's alone. The desktop window has none: the message box stands 16 over the page's foot, and routines and files are in the right sidebar. Its Files shows what the bot sent ("Sent to you") and under it the bot's own folder ("Luna's folder"), which the row's page used to show.

## Message bubbles (the owner's word, 2026-12-24)

| | Mac | iPad and iPhone |
|---|---|---|
| Words | 15, lines 21 apart, a bot's and the person's alike | the system's body size (17) |
| Room round them | 16 at the sides, 10 over and under | 16 and 13 |
| A message of one line | 41 high | 46 high |
| Between two | 4 from the same one, 16 from the other | the same |
| Widest | 571 | 70 % of the page, 568 on an 11-inch iPad |

## Corners and the rim in a conversation (the owner's word, 2026-12-23)

| What | Corner |
|---|---|
| Messages, files, pictures, question cards, tables, code, sessions, the box round a choice | 24, continuous |
| The rows in them (a question's options, a choice's options) and the card's Next and Done | 10 on the Mac, 12 on the iPad and the iPhone, continuous |

Files and pictures wear the same rim as tables, code, sessions and question cards: 1 wide, 16 % of the text's colour on a bubble's grey (`--card-rim`, `BubbleRim`). A message of one line is a pill, and still Apple's: its ends are half circles that run smoothly into the straight sides, 1.53 times half its height along them (the owner's word, 2026-12-24: as the iPad and the iPhone have it; a squarer end was tried and taken back). On the Mac a message without a rim has that very outline, by CSS's `border-shape` (`outline` in `conversation/corners.ts`). For the rest on the Mac the continuous corner is CSS's `corner-shape: superellipse()`: a corner of 24 reaches 36.7 along the edge at 1.7, and less, nearing a round one, where the piece is too low for that, so a message of one line keeps its round ends (`conversation/corners.ts` follows each piece's size). A browser without `corner-shape` draws round corners of 24 and 10.

## Keys on buttons (the owner's word, 2026-12-23)

A filled button that a key presses shows the key after its word, in a thin rounded rim of the button's own ink at 75 % (Mac: 20 high, corner 6; iPad: 22, corner 7): Return on the search's, the look page's (Mac) and the question card's button, "esc" on Stop. On the iPad and the iPhone they, and the message box's "⌘ ↵ for new line", show only while a keyboard is attached.

## A bot's look (the owner's word, 2026-12-23)

The name over the conversation is in the messages' font and size, not bold (Mac 15, iPad and iPhone 17; approved 2026-12-24), and ends in a small chevron to the right (14, grey, 2 after the name); a press opens "Customize", the page with the bot's face, name, shape, colour, material, eyes and temper. Mac: a panel 608 wide, corner 30, on the window's dimmed ground, "Done" at the top right as in the search; every pick is saved at once, the name with Return or Done, Escape leaves a changed name as it was. iPad and iPhone: the system's sheet with the same choices (a tap used to open the routines, which have their own page at the foot; holding the name still opens the bot's settings). The bot's settings no longer hold any of it and start at Model on the Mac, Conversation on the iPad.

## Tables (the owner's word, 2026-12-23)

A table scrolls away whole. Only a long one, nine rows and more, keeps its heads under the bot's name while its rows pass; on the Mac, the iPad and the iPhone.

## The soft edges of the conversation (Mac)

What scrolls under the face or the message box goes soft and pales as under Apple's own soft scroll edge. Its numbers were read from the iPad's (`scrollEdgeEffectStyle(.soft)`, iPadOS 27.2), row by row, over black and white stripes; the Mac's page gives the same within a few steps of 255 for the brightness (white over a white page: 12) and 0.05 of the stripes' contrast.

| What | Value |
|---|---|
| Top | from the page's top to 24 under the name (118) |
| Foot | from the page's foot to 18 over the message box; while the button to the end shows, 43 higher |
| Layers, each fading in from the inner side | blur 1 (all of it at 72), blur 2.2 (from 22, 84 % at 90), blur 16 at 76 % light and 62 % dark (from 8, all of it at 110), then the page's colour at 50 % light and 60 % dark (all of it at 110) |
| With less transparency or more contrast asked for | no blur, the page's plain colour |

Two things to hold on to. No parent may clip to round corners (`overflow` with `border-radius`, or a round `clip-path`): Chromium then drops the fade and a hard line shows (seen in Chromium 156, on a bare page too), so the page doesn't clip while a conversation shows and the edges wear its corners. And no more than three blurs an edge: with six, frames were lost whenever the sidebar opened or the window was resized (on a 120 Hz screen up to every second one).

## The button to the end (Mac, the owner's word, 2026-12-23; its height approved 2026-12-24)

As on the iPad, but as high as a one-line bubble (41; the iPad's is 44): a glass circle in the middle, 10 over the message box, once the reader is more than 24 from the end. An arrow down; three dots while the bot thinks, each rising a little in turn (0.77 s); "Answer" and the arrow once an answer came meanwhile. It grows in and shrinks away (0.9 to 1, 0.18 s), its width follows what it says (0.2 s), a press swells it (1.08) and glides to the end; the keyboard stays in the message box. With reduced motion none of it moves. It was taken out on 2026-12-20 and asked for again.

## Links (the owner's word, 2026-12-23)

A link shows its words alone, underlined, on every surface; no address follows it. On the Mac the address shows under the pointer. The same holds for a card's rows and buttons that open a page. Two things still name the site, as it is their content: a card that is a list of links, and a coding reply's "Source" link.

## Pictures and files the person sends (Mac)

| What | How |
|---|---|
| In the message box | over the words, inside the box: one row, 6 apart, that scrolls when there are more than fit; the box grows by 64 and shrinks again when the last is taken out or sent |
| A picture there | 56 square, corner 14 continuous, the cards' rim; the cross (14) in a dark circle of 20, 4 from its upper right corner |
| A file there | 56 high, up to 280 wide: its sign, name and kind, and a cross of 20 in a square of 28; a longer name fades at its end |
| Sent | over the words, at the right: pictures first, then files, 4 to 5 apart, then the bubble. One picture is 280 wide; several stand side by side, 150 high. Files are the same cards as a bot's. No bubble when there are no words |
| Pressed | a sent picture or file opens as a tab in the top bar |

To build: the app's main process gives no picture of an attached file yet (`Attached.preview`), nor the engine one of a sent file (`images[].preview`, `files[].preview` on `user_message`); without one, a picture shows as a card with its name. iPad and iPhone still have their attachments over the box, not in it. The menu bar's small box keeps its plain chips.

## A file's page (Mac, the owner's word, 2026-12-24)

| What | How |
|---|---|
| The file | runs to the window's foot, no blur and no cut edge; its end scrolls 84 clear of the foot; a picture stands whole in the middle |
| Open, Show in folder | two glass circles of 36 with signs of 20, 8 apart, 14 from the page's upper right corner; their names under the pointer |
| The message box | the chat's own, at the foot at the left: 344 wide, 40 high, 16 from both edges, nearly solid (90 % of the bubble's grey) so it reads over white paper; it writes to the bot the file is from, and that bot is the one marked in the list |
| What is written there | takes the file along with the first message; the words and the bot's answer stand over the box in a panel as wide (corner 21 continuous, at most 360 high, it scrolls); a press on the file puts the panel away; the chat has it all |

## Dragging a file (Mac, the owner's word, 2026-12-24)

From a message, a tab in the bar, the right strip or a bot's folder:

| Let go of over | What happens |
|---|---|
| A bot in the list | its face grows and gets the grey square; its chat opens with the file in the message box |
| The open page | the message box gets a line in the bot's colour, 2 thick and 2 off; the file is attached there |
| A folder or an app outside | it is a file like any other: a copy under its own name; the bot keeps its own |

To build: main gives the file for `handFile` / `onHanded`, `openShown` and the `about` of `send` (the engine has no door for these yet), and starts the system's drag with a copy (`startDrag`; mock/glass/preload.cjs and main.cjs show how, a drag that comes back over the window too).

## A question (all devices, the owner's word, 2026-12-24; takes the place of the card with Skip, Next and own words, and of the choice component)

| What | Mac | iPad, iPhone |
|---|---|---|
| The card | a bot's bubble without a rim, 340 wide, 16 in from its edges, 10 over the words | the same, 16 and 12 |
| An option | from where the question's words begin to where they end; 36 high, 6 apart, corner 12 continuous, words 14 in; the text's colour at 8 % on light, 15 % on dark | 38 high, corner 13 |
| An option's explanation | not shown, its name alone | the same |
| Two questions | two cards, 4 apart; the answers go once both have one | the same |
| A press | answers; the pick is in the bot's colour (a little darker on light, lighter on dark) with a check, the others grey, none can be pressed any more | the same |
| Several may be picked | a press marks, "Done" at the right ends it | the same |
| Writing something else | in the message box: it is the answer, and every option goes grey | the same |
| Keys | ⌥ and a number pick in the first card that waits, shown on its rows; Return in the empty box presses Done | with a keyboard attached |

A pick makes no bubble of the person's: the bot's next message carries it over its first bubble, as a quote.

## A quote (all devices, the owner's word, 2026-12-24)

Over the bubble that goes on from it, outside: an arrow (down, then right) and the words in quotation marks, 13 medium, grey, beginning 2 after where a bubble's words do; 10 over it, 4 under. The same for a quote (`>`) in a bot's reply. It has no bubble and no line at its side.

To build: bots are no longer told of `choices` in a moss-bot block (one in an old message shows as a list); Android.
