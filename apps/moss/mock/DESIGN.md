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
| The bell's list | its top 46 under the window's |
| The page | starts under the bar; radius 16 only where bar and strip meet (top left; top right while the right sidebar is open); a 1 pt rim (8 % black, 16 % white in dark) and a soft shadow (`0 0 20px`) |
| The bot's face and name | stay on the page, not in the bar |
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
| Options | tiles 6 apart, corner 18, 8 % of the text's colour; under the pointer 12 %, pressed or chosen 18 % with a check at the end |
| Own answer | the last tile, "Something else"; Return in it does what the button does |
| Foot | Skip at the left; at the right a black pill: "Next" while another question has no answer (it goes to that one), else "Done", which sends them all; grey until this question has an answer |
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

## Tables (the owner's word, 2026-12-23)

A table scrolls away whole. Only a long one, nine rows and more, keeps its heads under the bot's name while its rows pass; on the Mac, the iPad and the iPhone.

## The soft edges of the conversation (Mac)

What scrolls under the face or the message box goes soft and pales: 118 high at the top, the foot's own height and 24 more below. Three blurs lie over one another, of 0.5, 1.2 and 2.4, each beginning 14 further in, and the page's colour over them. No more than three: with six, frames were lost whenever the sidebar opened or the window was resized (on a 120 Hz screen up to every second one).

## The button to the end (Mac, the owner's word, 2026-12-23)

As on the iPad: a glass circle of 44 in the middle, 10 over the message box, once the reader is more than 24 from the end. An arrow down; three dots while the bot thinks, each rising a little in turn (0.77 s); "Answer" and the arrow once an answer came meanwhile. It grows in and shrinks away (0.9 to 1, 0.18 s), its width follows what it says (0.2 s), a press swells it (1.08) and glides to the end; the keyboard stays in the message box. With reduced motion none of it moves. It was taken out on 2026-12-20 and asked for again.

## Links (the owner's word, 2026-12-23)

A link shows its words alone, underlined, on every surface; no address follows it. On the Mac the address shows under the pointer. The same holds for a card's rows and buttons that open a page. Two things still name the site, as it is their content: a card that is a list of links, and a coding reply's "Source" link.
