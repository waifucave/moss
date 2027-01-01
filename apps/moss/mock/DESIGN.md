# MOSS on the Mac, the iPad and the iPhone: the approved design

The owner, 2026-12-24: "ok we are done with moss bot apps for now. can you get back to the controller to implement it". So all of what follows is approved for building; what is still open is listed first. Written part by part; a later part wins over an earlier one. Sizes are in points.

## For whoever builds it

**What this branch is.** Not drawings: the look is made in the real code. The iPhone and the iPad are the real app on sample data (`MossPhoneKit`, `FakeEngineClient`), the Mac is the real window (`apps/moss/src/window`) with a sample bridge (`apps/moss/mock`). Building it means joining this branch with the integration branch and giving it the engine's side, not writing the look again. Where the code and this page differ, the code on this branch is what the owner looked at.

**To see it.** Nothing of it is left running. From the root of the checkout, sample data only, no installed app and no home of one is touched:

- The Mac's page: `cd apps/moss && ../../scripts/pinned-bun run mock/serve.ts`, then `http://127.0.0.1:4178` (the window alone, for measuring: `/app?look=light` or `dark`). A change in a style sheet or a component shows after a reload; one in `mock/*.ts` or `src/main` needs the server started again, which also brings back answered cards.
- The window with Apple's glass, while that server runs: build the add-on and open it with an Electron 45.2.3 unpacked anywhere (`$E` below; the zip is in Electron's download cache, `~/Library/Caches/electron`):

  ```sh
  cd apps/moss
  G="$(mktemp -d)"
  xcrun clang++ -std=c++17 -fobjc-arc -O2 -arch arm64 -mmacosx-version-min=14.0 -shared -undefined dynamic_lookup -framework AppKit -framework QuartzCore -o "$G/glass.node" mock/glass/glass.mm
  GLASS_ADDON="$G/glass.node" GLASS_DATA="$G/data" "$E/Electron.app/Contents/MacOS/Electron" mock/glass/main.cjs -ApplePersistenceIgnoreState YES --dark
  ```
- The iPhone and the iPad: in `apps/ios`, `../../scripts/heavy xcodebuild -project MOSSPhone.xcodeproj -scheme MOSS -destination "id=<a simulator>" -derivedDataPath <a folder> -skipMacroValidation CODE_SIGNING_ALLOWED=NO TARGETED_DEVICE_FAMILY=1,2 build`, then `xcrun simctl install` and `xcrun simctl launch <a simulator> com.waifucave.moss.ios` with `-screen conversation -open ember` (replies, reactions), `-open luna` (every reply component), `-open alpha -scenario cardKinds` (all permission cards), `-withNotices` (the bell), `-settingsTab more` (the blocks), or `-screen settings`; `-keyboard none` for no attached keyboard. The owner looked at them on an iPhone 18 Pro (dark) and an 11-inch iPad Pro (light), iOS 27.2.

**The order that makes sense**

1. Join with the integration branch. At the hand-over it was far behind it, with clashes in 16 files, most of them the phone's conversation, message box, tabs and Settings, and on the Mac `Conversation.tsx` and `BotPanel.tsx`.
2. The parts that need nothing from the engine: they work once joined.
3. The engine's side, each under "To build" in its part: replies, reactions, corrections and take-backs; the words of permission cards, and the Mac's sealed page (its Details, its pills, a page of its own in the message box and behind the bell, glass behind it); what only the bot is told, stopped at its source, and a started agent's card; pictures of attached and sent files; a file handed from one bot to another, opened and dragged out; a request's short title for the Mac's bell.
4. The tests that look for the old words and places.

**Only in the mockup, not to be shipped:** `apps/moss/mock`, the sample marks (`Message.replyTo`, `reaction`, `edited`, `takenBack` as `world.ts` fills them), `CardKinds.swift` and the scenarios, the Electron test window (`mock/glass`). That window shows how Apple's glass can stand under the message box, the bell and the name; the app itself has no such add-on yet.

**Also changed by it:** MOSS Code on the iPhone and the iPad, which shares the conversation, the message box, file cards, permission cards and Settings. It was not looked at with these changes, except its question card. MOSS Code on the desktop keeps its own look.

**Open, for the owner** (with what this session would do)

- A bot's own settings on the Mac: the same cards as Settings.
- The iPad and the iPhone show nothing of a sent message's pictures and files, and need words to send them: show them, and send without words, as the Mac.
- The iPad's window dots, the right sidebar in a small iPad window, heads of long tables, shortcuts for Routines and Library.
- Windows and Linux: no top bar and no file tabs yet, not designed. Android: has none of this.

**Told as done, not answered by the owner:** the words on the answers (Allow and Deny, else the act itself), and what "Always" keeps in the details.

**Not looked at:** full screen on the Mac; very long threads; sending in a thread on the iPhone; removing a reaction and pasting on the iPhone and the iPad; the small card about an app being answered in the message box; a half-written message kept while a card stands in the box; larger text sizes and a screen reader with any of the new parts. No test suite and no CI ran while the design was open.

## The Mac's top bar (approved 2026-12-23)

One bar across the window's top, in the bots' strip's own ground, so bar and strip are one piece round the page. Mac only: the iPad has none, and the Windows and Linux windows are not designed yet.

| What | Value |
|---|---|
| Height | 44, the whole width; it drags the window |
| Ground | the strip's, `--list-bg`: `#F6F6F6` light, `#131313` dark; no line under it |
| The page's corners | 16 at both ends of the side the strip stands on, the lower one as the upper (the owner, 2026-12-27: "on the bottom left cornenr doesnt have that curve"); with the right sidebar open its two right ones instead. Settings' page the same |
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

MOSS Code's shows one question at a time; neither says anything about who asks (a screen reader still hears it). A card wears the rim a coding session's block has: 1 pt, 16 % of the text's colour over the ground.

### A bot's question, in MOSS

See "A question" below (2026-12-24): it took the place of the card that stood here.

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

## Links in a reply (the owner's word, 2026-12-24)

Each link of a links form is a block of its own and looks as a coding session does: a file card's ground (white on light; on dark a grey a step under the bubble's: 30 beside 38 on the Mac, 26 beside 33 on the iPad and the iPhone), a message's corner and the rim; a map's places too, 4 apart (as sessions), 340 wide on the Mac and as wide as a session on the iPad and the iPhone. A grey globe, the title, one line under it, the arrow at the end. The line is what the bot says of the page; the site's name stands there only when it says nothing (on the Mac a hover names the address too).

## A map in a reply (the owner's word, 2026-12-24)

The map (224 high on the Mac, 236 on the iPad and the iPhone) with a message's corner and the rim, and under it a block for each place, 4 apart and as wide as the map: the same block as a link, 340 on the Mac. In the globe's place the place's number in a circle, in the bot's colour for the one the map stands on. A press on the block brings the map to the place; the arrow opens it in Apple Maps (OpenStreetMap where there is none). There is no "Show all places". On the Mac "Explore in Apple Maps" and "Show streets" are small buttons in the map's lower left corner.

## Photos in a reply (all devices, the owner's word, 2026-12-24)

Two pictures or more of one message are this row by themselves, however the bot sent them and however many there are, in old conversations too; one stands alone (2026-12-27, the owner: "why didnt the model use photo carrousel"). The message's other files stand under it. A picture needs no words, and a row without any keeps no room for them. A row to swipe, 8 apart; no arrows, no count (a mouse pulls it). Each photo is a card on a message's ground with a message's corner and the cards' rim around it, over the photo too: the photo at the top, edge to edge, in its own shape at one height (252 on the Mac, 214 on the iPad and the iPhone), and glued under it its title in the messages' size and its caption, small and grey, 16 in, 10 over, 13 under. The cards are of one height. One wider than 88 % of the conversation's column, or narrower than 140, is cut to that. The row begins where the bubbles do and runs on to both edges of the page, so a card is only cut where the page ends; it comes to rest with a card at the bubbles' edge. A press opens the photo.

## Files in the Mac's top bar (the owner's word, 2026-12-24)

A file that is pressed (in a reply, a photo, the right sidebar's Library) opens as a tab in the top bar and fills the page. Only files stand in the bar, no bot and no chat: they are simple file viewers. The chat is there again when a bot is chosen, on Escape, on a press on the tab in front, or when the last file is closed. The files are the window's: they stay while bots are switched. A file that is open already comes to the front instead of opening twice.

| | |
|---|---|
| A tab | 40 high, from 4 under the window's edge down to the page, its words on the bell's line; 4 apart; always as wide as its name needs, up to 220 (a longer name fades at its end); with more than fit the row scrolls and fades over 20 where more of it is; from the page's round corner to the bell |
| In it | the kind's icon and the cross at the bar's icon size (20; the cross in a square of 28, 4 from the tab's upper and right edge), the name without its ending, in the messages' size (15), between them (the whole name shows under the pointer); the cross is always there |
| The one in front | the page's own ground and one with it, no line between them: upper corners 12, and at its foot it runs out to both sides into the page's edge with a corner of 14, all continuous; the page's rim goes round it |
| The others | grey words on the bar; under the pointer a rounded fill (corner 12, continuous) that ends 4 above the page |
| The page | a picture or the document's first page up to 760 wide; a text file as text (more in "A file's page") |
| Highlights | the grey square under any sign of the bar and the two strips has a corner of 8, continuous. A tab's cross has a stronger one, seen on the page's ground too: 9 % of the text's colour on light, 17 % on dark, 24 % pressed |
| Closing | the cross, the middle button, Command W; the tab before it comes to the front |
| Keys | Control Tab and Control Shift Tab go through the tabs |

Windows and Linux have no such bar yet: there a file still shows in the right sidebar.

## No row of pages on the Mac (the owner's word, 2026-12-24)

The row at the foot (Chat, Routines, Files) is the iPad's and the iPhone's alone. The desktop window has none: the message box stands 16 over the page's foot, and routines and files are in the right sidebar. Its Library: "The Library" below.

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
| The rows in them (a question's options, a choice's options) | 10 on the Mac, 12 on the iPad and the iPhone, continuous |

Files and pictures wear the same rim as tables, code, sessions and question cards: 1 wide, 16 % of the text's colour on a bubble's grey (`--card-rim`, `BubbleRim`). A message of one line is a pill, and still Apple's: its ends are half circles that run smoothly into the straight sides, 1.53 times half its height along them (the owner's word, 2026-12-24: as the iPad and the iPhone have it; a squarer end was tried and taken back). On the Mac a message without a rim has that very outline, by CSS's `border-shape` (`outline` in `conversation/corners.ts`). For the rest on the Mac the continuous corner is CSS's `corner-shape: superellipse()`: a corner of 24 reaches 36.7 along the edge at 1.7, and less, nearing a round one, where the piece is too low for that, so a message of one line keeps its round ends (`conversation/corners.ts` follows each piece's size). A browser without `corner-shape` draws round corners of 24 and 10.

The bot's name on the phones stands on glass (Android: a pill) that lies over the foot of its face, and the face shines through. In the dark the letters are white and a face can be white too, so the glow is held back there: on the iPhone and the iPad a shade of 36 % black over the whole glass (a message of the person's own lies under it too, and wears the bot's colour), on Android the face at 30 % instead of 42 %. Every colour, material and shape then reads at 4.5 to 1 or better, measured against the worst spot behind the letters (`NameContrastUITests`, `NameContrastTest`). The face itself and the light look are as they were.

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
| The last 6 at the foot | the page's colour rises to all of it, under the blurs: the narrow one fades out there |
| Layers, each fading in from the inner side | blur 1.8 (48 % at 10, all of it at 72), blur 16 at 76 % light and 62 % dark (from 8, all of it at 110), then the page's colour at 50 % light and 60 % dark (all of it at 110) |
| With less transparency or more contrast asked for | no blur, the page's plain colour |

Two things to hold on to. No parent may clip to round corners (`overflow` with `border-radius`, or a round `clip-path`): Chromium then drops the fade and a hard line shows (seen in Chromium 156, on a bare page too), so the page doesn't clip while a conversation shows and the edges wear its corners. And no more than two blurs an edge: the bot's face moves over them, and each of its pictures has every one drawn again (three cost a third more, and beside the two nobody sees them); with six, frames were lost whenever the sidebar opened or the window was resized (on a 120 Hz screen up to every second one).

## The button to the end (Mac, the owner's word, 2026-12-23; its height approved 2026-12-24)

As on the iPad, but as high as a one-line bubble (41; the iPad's is 44): a glass circle in the middle, 10 over the message box, once the reader is more than 24 from the end. An arrow down; three dots while the bot thinks, each rising a little in turn (0.77 s); "Answer" and the arrow once an answer came meanwhile. It grows in and shrinks away (0.9 to 1, 0.18 s), its width follows what it says (0.2 s), a press swells it (1.08) and glides to the end; the keyboard stays in the message box. With reduced motion none of it moves. It was taken out on 2026-12-20 and asked for again.

## Links (the owner's word, 2026-12-23)

A link shows its words alone, underlined, on every surface; no address follows it. On the Mac the address shows under the pointer. The same holds for a card's rows and buttons that open a page. Two things still name the site, as it is their content: a card that is a list of links, and a coding reply's "Source" link.

## Sites everybody knows (all devices, the owner's word, 2026-12-24)

A bare web address of a known site shows as the site's sign and a short name in its place, both in the line: YouTube's sign and "YouTube"; for GitHub its sign and the repository's own name ("coast-walks"), with the number for an issue or a pull request ("coast-walks #42") and the first seven letters for a commit ("coast-walks 4f1c9a2"), the owner's name for a profile. The sign is as high as the words, the name underlined as every link. YouTube's is red on a bot's grey; in the person's own bubble both wear the words' colour. A link with words of its own keeps them. The address stays the link's: under the pointer, and what is copied. A link's block (a links form) wears the sign in the globe's place. The others (his pick, 2026-12-25): X by the account ("@name"), Reddit by the community or the person ("r/name", "u/name"), Wikipedia by the article's title, Spotify and WeChat (mp.weixin.qq.com too) by their own names; Reddit's, Spotify's and WeChat's signs wear their colour on a bot's grey, X's and Wikipedia's the words' colour. Every other address stays as it is written.

New with it: web addresses in the person's own bubble open now too, on all three. The rules are twice: `knownSites.ts` and `KnownSite.swift`; another site is one line in each and a sign. Only MOSS's chats: MOSS Code's stay as they were. Android has none of it.

A page's bar over the tab row (the Library's search, the message box) never stands higher than the row and its room (68): it kept the old height when the iPad was turned while another tab was open. `PhoneBar` is MOSS Code's too on the phones.

## Routines (all devices, the owner's word, 2026-12-25)

Every bot's, a card for each bot in the order they stand beside the chat, as Agents: the bot's small face and name, then its routines, each a clock, its name and in grey when it runs; a paused one says so and has the pause sign in the clock's place; it isn't greyed. One that runs once and didn't run keeps the clock and says why in its line, with no "Paused": nobody paused it, and it has nothing to resume. A bot without any has a card with its name alone, for its plus (on the page under All alone). The edit sign at a row's end (the owner, 2026-12-25; it was three dots with a menu) opens the routine, as a press on the row does (the Mac: under the row; the iPad and the iPhone: a sheet). "Run now" and "Pause" (or "Resume") stand in there, under the fields, and wait while a change isn't saved. The page on the iPhone and the iPad's bottom tab have "All, Active, Paused, Completed" over the cards, All first and picked (the owner, 2026-12-25), and stand in the reading column on a wide iPad, fading into the page behind the tab row (Agents too); the sidebars show all. A long name stands on one line. New for the engine: nothing, the list is asked for bot by bot.

## Pictures and files the person sends (the owner's word, 2026-12-24)

What the person attaches is always a square: a picture, or for any other file its kind's sign alone, red on pale red. Its name shows under the pointer (Mac) and is read by a screen reader.

| What | How |
|---|---|
| In the message box (Mac, iPad, iPhone) | over the words, inside the box: one row, 6 apart, 8 from the box's top and side, that scrolls when there are more than fit; the box grows by 64 and shrinks again when the last is taken out or sent |
| While a card has the box (Mac) | one line over it on glass, 34 high, 8 over the box: "Quarterly report.pdf goes with your next message", or "3 files go with your next message". A file let go of on the card, or pasted, counts too. The card doesn't move, and once it is answered the squares lie in the box |
| A square there | 56, corner 14 continuous (iPad and iPhone 15), the cards' rim; the cross (14) in a dark circle of 20, 4 from its upper right corner; a file's sign (26) stands a little down and to the left, beside the cross |
| Pressed there | Mac: it opens as a tab in the top bar, and a message written there doesn't attach it twice. iPad and iPhone: the system's own preview, from the copy that was picked |
| Sent (Mac) | over the words, at the right: squares of 120 in one row that wraps, 4 apart, with a message's corner; a file's sign is 40. No bubble when there are no words. Pressed, it opens as a tab |

To build: the app's main process gives no picture of an attached file yet (`Attached.preview`), nor the engine one of a sent file (`images[].preview`, `files[].preview` on `user_message`); without one a picture shows as a file's sign. iPad and iPhone show nothing of a sent message's pictures and files yet, and need words to send them. MOSS Code's message box on the iPad and the iPhone still has its attachments over the box. The menu bar's small box keeps its plain chips.

## The bell (all devices, the owner's word, 2026-12-24)

A dot when something waits or is new, never a number. It stands at the bell's upper right, a little over a third of the bell wide (Mac 7, iPad and iPhone 8), in the orange of a bot that waits; the bell is cut out round it, so the ground shows as its rim. A screen reader still hears how many. On the Mac the number on the person's sign at the foot of the sidebar is gone too: the bell says it.

## A file's page (Mac, the owner's word, 2026-12-24)

| What | How |
|---|---|
| The file | runs to the window's foot, no blur and no cut edge; its end scrolls 84 clear of the foot; a picture stands whole in the middle |
| Open, Show in folder | two glass circles of 36 with signs of 20, 8 apart, 14 from the page's upper right corner; their names under the pointer. A page (HTML) has a third before them, Source: pressed, it is a step darker and the page's source stands in its place; pressed again, the page |
| The message box | the chat's own, at the foot at the left: 344 wide, 40 high, 16 from both edges, nearly solid (90 % of the bubble's grey) so it reads over white paper; it writes to the bot the file is from, and that bot is the one marked in the list |
| What is written there | takes the file along with the first message; the words and the bot's answer stand over the box in a panel as wide (corner 21 continuous, at most 360 high, it scrolls); a press on the file puts the panel away; the chat has it all |

## Dragging a file (Mac, the owner's word, 2026-12-24)

From a message, a tab in the bar, or the right strip:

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
| Several may be picked | a press marks, "Done" at the right ends it: plain words, no ground (the owner, 2026-12-24), grey until something is marked | the same |
| Writing something else | in the message box: it is the answer, and every option goes grey | the same |
| Keys | ⌥ and a number pick in the first card that waits, shown on its rows; Return in the empty box presses Done | with a keyboard attached |

A pick makes no bubble of the person's: the bot's next message carries it over its first bubble, as a quote.

## A reply, and its thread (all devices, the owner's word, 2026-12-24)

A message can answer an older one, the person's or the bot's. It says which in a line over its bubble; the lines all belong to replies now, and a quote (`>`) in a bot's words is drawn inside its bubble as before.

| What | How |
|---|---|
| The line | over the bubble, on its side: an arrow (down, then right) and the older message's first line, 13 medium, grey, on one line that fades at its end; 10 over it, 2 to 4 under. A picked option's follow-up names the question it was picked in |
| A press on it | opens the thread over the chat: every message that hangs on the same first one, in order, back to back, just over the message box; the chat behind goes soft and pales. The bots stay as they are |
| How it comes | as in the system's Messages: they are the chat's own messages, not copies. Each starts where it stands in the chat and moves to its place over the message box; one that is too high comes down, one out of sight comes in from beyond the edge it is behind; the lines over them go. Their places in the chat stay, empty. iPad and iPhone: a spring of 0.5 s, bounce 0.12; Mac: 0.48 s on (0.32, 0.72, 0, 1). A held message goes on from where it was lifted to |
| How it goes | each back to where it stands in the chat then, 0.38 s, the chat clear again; the lines fade in meanwhile (0.26 s, from 0.12 on), as they faded out in 0.18 when it came. Reduced motion: it is there and gone at once |
| The message box | stays, says "Reply", and answers the thread's last message (or the one that was held). What is sent joins the thread and the chat; the thread stays open, and the next message replies again |
| The bot in it | its step stands under the person's message, and its replies come in there; the others move up |
| Closed by | a press beside the messages, Escape (before it stops the bot), or a message of the bot's that isn't a reply in it: the chat goes on, with that message at its end |
| Begun by | iPad and iPhone: Reply in the menu of a held message, or a pull to the left: the thread opens with that message and the keyboard comes. Mac: Reply in the menu of the right button, with the cursor in the message box |

| Also | How |
|---|---|
| Corrected | "Edited" under the bubble, 11, grey, where its words begin |
| Taken back | in the bubble's place its outline alone with "Ember took this message back", grey; it can't be held or answered |
| A bot's reaction | on the lower outer corner of the person's bubble, as the person's own on a bot's |

The Mac's is approved (the owner: "mac is good", 2026-12-24).

The sample is Ember's chat on all three: its bot answers twice in a thread, then once beside it. To build: the engine's own replies, reactions, corrections and take-backs (lane/ctl-bot-thread) in the place of the mockup's marks (`Message.replyTo`, `reaction`, `edited`, `takenBack`; the same names in `ChatMessage`); `send` with the message it answers; a thread whose first messages aren't loaded; bots are no longer told of `choices` in a moss-bot block (one in an old message shows as a list); tests of quotes and picks; Android.

## A file's card (all devices, the owner's word, 2026-12-24)

Its kind's sign in red on a pale red square (Mac: 20 in 36, corner 12; iPad and iPhone: 22 in 40, corner 13), beside it the name, semibold in the messages' size, and under it the type, small and grey ("PDF", "Image"). As wide as the name needs, 220 at least; the ground and rim above ("Links in a reply"). No arrow at its end. One too big to be sent to a phone (over 64 MB) is the same card in grey, "Too large for this device" under its name, and a press does nothing.

## Behind the bell (all devices, the owner's word, 2026-12-24)

One list, "Notifications": first what waits for the person (a bot's request), in the order it came, then what MOSS has to say. Each is a line: the bot's face (MOSS's own: a sign in a grey circle), its title on one line that fades at its end, an arrow down. Nothing else.

Its ground is the sidebar's colour on all devices (`--list-bg`, `Theme.drawer`; the owner's word, 2026-12-24).

| What | How |
|---|---|
| A press | opens the line in place: the whole title, then the details and the answers (a notice: where, when, Dismiss); the arrow turns. One is open at a time |
| A line | Mac: 48 high, face 28, corner 18 continuous, 4 apart. iPad and iPhone: 56, face 30, a message's corner, 6 apart. The card's ground and the rim |
| Answers | round-ended, 36 high: approvals filled in the bot's colour; the refusal grey |
| Where | iPad: a sheet; iPhone: a sheet; Mac: under the bell, 400 wide, its corner 26 |

On the Mac another bot's request no longer stands as a strip over the conversation: it is behind the bell, and its bot wears the orange dot.

The notifications panel on the iPhone and the iPad closes with a cross at its left, as Settings does, no "Done".

To build: the Mac's window doesn't know a request's words (they live in the sealed page). Its line needs a short title from the main process (`CardRow.title`), or says "Alpha needs you"; and the sealed page needs a form without its title and ground. MOSS Code's list on the iPad and iPhone stays as it was.

## Holding a message (all devices, the owner's word and picture, 2026-12-24)

iPad and iPhone: a long press (0.35 s); Mac: the right button. On a bubble, a file's card, a list of links or sessions, or a map it lifts that one piece alone; the rest of the screen, the bars too, darkens (light 28 %, dark 48 %).

| What | How |
|---|---|
| The piece | stays where it stood, moved only as far as the bar and the menu need room; one taller than the screen gets smaller. It springs in over 0.36 s |
| Reactions | 10 over it, a glass capsule of 308 by 50, on the bubble's own side: ❤️ 👍 👎 😂 ‼️ ✅ at 27 in 42, and a smile that brings the system's emoji keys (the piece then stands alone over them) |
| Menu | 10 under it, glass, 230 wide, corner 26, two rows of 44: Reply (opens its thread), Copy. "Select Text" is gone |
| Chosen | the emoji in a small capsule of 30 by 26 on the bubble's lower outer corner, cut out of it; the same emoji again, or a press on it, takes it away. One for each piece |

On the Mac it is a little smaller: the bar 278 by 46 with emojis at 23 in 38, 8 from the piece, and the smile opens more of them in the bar itself; the menu 208 wide with rows of 34 in 15, a corner of 18, the arrow keys and Escape; Copy takes only the words that were selected before, if some were; a file has "Show in folder" as a third row. A press on one's own reaction takes it away.

A link in the words, held (Mac: under the right button), is about the link, not the message (the owner, 2026-12-24): the bubble is lifted the same way, without the reactions, and the menu (264 wide, 248 on the Mac) says the address in grey on one line, then "Open in browser" and "Copy link". Held anywhere else in the bubble it is the message's menu as before. Letting go of a held link opens nothing; a plain tap still opens it. A link's block (a links form) keeps the message's menu.

On the iPad and the iPhone a pull to the left still replies; its arrow stands at the middle of the bubble, whatever line, word or reaction the message has. Photos and questions can't be held. To build: nothing keeps a reaction yet (the engine has no such record), the engine is being built for it. What the bot learns of it (the controlling session's choice, told to the owner, 2026-12-24): one on its latest message reaches it after a few seconds, and it may act on it or not; one on an older message comes with the person's next message; none answers a permission card. Android doesn't have this.

## Search on the iPhone (the owner's word, 2026-12-24)

The field stands at the foot, just over the keyboard, where the message box stands in a chat, with the cross that closes the search beside it: the system's own place for it (`searchable`, automatic). The tabs (All, Chats, Images, Files, Links) stay at the top, and what is found lies between them, soft under both. Without the keyboard the field rests at the screen's foot. No line over the first row. The iPad and the Mac keep their panel with the field under the tabs.

## The blocks behind the grid (iPhone, the owner's word and pictures, 2026-12-24)

The iPhone's bar ends in our grid sign (filled while it is chosen). Its page holds what stands beside the chat, as blocks: Plugins, Routines, Computer (was "Another computer"), Agents, Library (was "Files"), Screen.

| What | How |
|---|---|
| A block | two in a row (one, on the iPhone, at the accessibility letter sizes: a name is never broken inside a word), 15 apart, 22 from the sides; 110 high, corner 26, continuous, the bots' bubble grey; its name 17 medium at the top, our sign 26 in the text's colour at the foot. Screen's alone wears the bot's colour: it is the bot's own, the others belong to all of MOSS (the owner, 2026-12-24) |
| A press | opens its page in the tab, with the arrow back |
| A hold | Apple's own menu: Reorder, Pin to tab bar (or Unpin). The bar holds the chat, up to three pinned ones and the grid; Routines and Library are pinned to begin with. In Reorder the blocks are dragged and the check at the top ends it |
| MOSS Code | the owner, 2026-12-27: "here add an option for moss code that opens it". Under the bot's blocks, as wide as two, the `code` sign and a small grey arrow out of the app at its top right. It opens the MOSS Code app with a link that carries nothing (`mosscode://open`; the MOSS Code app takes it and does nothing but come to the front, so its pairing never hears it). Where MOSS Code isn't installed a note says so: "MOSS Code isn’t on this phone", "Install it to work with your coding agents from here." It is not moved and not pinned. Android has the same block; there it starts the app as a press on its icon does, with no link. The iPad has it too (the owner, 2026-12-27), where its other places stand: a row of the right sidebar under Plugins, 44 high as they are, the `code` sign, the name, the small grey arrow at the row's end; beside an open page its sign alone. The same press; the note says "this iPad". The Mac: none |
| The top | the bots' button left, the gear right: Settings |
| The foot | the search over all bots, a glass pill where the message box stands on the chat's page |

The Library holds files alone: the row "Screen" it had on the phones is gone, Computer opens a computer's screen.

iPad and Mac have no such page: the right sidebar has all six, no sign in a bot's colour, Plugins new, Computer and Library under their new names (signs: laptop, books). A plugin pressed there opens in Settings.

Memory is no block and no entry of the sidebar any more (the owner, 2026-12-24: "remove the memory from there also, it will have its tab in settings"). It is a tab of the bot's own settings: the Mac had it there already, the iPhone and the iPad have it third, after Conversation and Instructions.

Routines are cards (corner 24, the rim): a clock, the name, when it runs, the edit sign; over them All, Active, Paused, Completed; the plus goes to the chat, where the bot is asked for one.

A search stands at the foot, as the Library's and on every device (the owner, 2026-12-25): "Search routines", by a routine's name, when it runs or its bot (a bot's name shows all of its own); with the tabs, among what the picked one shows. "Nothing found." where nothing is.

A plus at the end of each bot's name makes a routine by hand (the owner, 2026-12-25). The iPad and the iPhone: a sheet, "New routine", "New for Juniper", with Cancel and Create; the Mac: the same form in the card, under the name. Its fields: the name, when (at a time on picked days, every so often, once on a day at a time, or, for what these can't say, the engine's own line; begins at every day, 9:00), what it does, and where it runs: "In the chat", "On the side, knows the chat", "On the side, starts fresh", each with a line of what that means (the owner, 2026-12-27; no choice for no internet any more). Create wakes once there are a name, a time and what it does. The plus at the page's top that led to the chat is gone. The Mac's edit form has the same "When" instead of the bare line (`panel/when.ts`, as `RoutineSchedule.swift`).

`routine.create { bot, name, schedule, instructions, thread? }` answers `{ routine }`, for the person's window and their paired phone only, as `routine.edit`.

## Agents (all devices, the owner's word, 2026-12-24)

"agents will show all agents spawned by each bot": the page is no longer the open bot's. Each bot that started coding agents has its face (28; Mac 26) and its name, semibold, and under them its agents, each a block of its own, the very one its session has in the conversation (the owner, 2026-12-25): the agent's mark, the title, under it the environment and what it does now ("Studio · Running"), the arrow at its end. The bot whose agent moved last stands first.

| The blocks | |
|---|---|
| In a line | two beside each other from 520 of width (the Mac and the iPad with the page wide), one in the narrow sidebar and on the iPhone, where two would cut the titles |
| Apart | 10 across, 10 down (8 in the sidebar); a bot from the next 28 (Mac 26) |
| Order | what runs or waits first, then the newest. Two full rows stand there (three blocks where one stands alone; the Mac four), and all that still go on; "Show 2 more" brings the others |
| Colour | none for the state: the word says it, as in the conversation |

With none: "When a bot hands work to a coding agent, you can follow it here." No sign of the right sidebar has a colour, Screen's neither (the owner: "in the sidebar nothing gets color").

Built with the engine's session list as it is: `botAgents` without a bot gives everyone's, each with its `bot`. To build: tests of the old page; agents whose bot was archived are not shown.

## The Library (all devices, the owner's word, 2026-12-24)

**On the Mac, Windows and Linux this part no longer holds (the owner, 2026-12-26): "The library on moss bot app should be the same library moss code has like Claude's with all the files from every session/agent whatever".** There it is MOSS Code's own page (`plugins/moss/plugins/panel/client/library`), shared, in MOSS's colours and corners. The iPhone, the iPad and Android keep what follows, with everybody's files, whose and the order to choose.

Every file that was sent, by any bot, no longer the open bot's alone ("library at the top should be like a grid", "should have a search bar on bottom", "maybe filter for file types or bots").

| What | How |
|---|---|
| Top | the newest as a grid of two full rows, as many in a row as fit (the owner, 2026-12-25): three on the iPhone and in a sidebar, about six on an iPad and in the Mac's full window; squares (corner 20; in the sidebar 16), a picture whole over the square, any other file its kind's sign in red on pale red; under each its name without its type and the bot, grey |
| "Earlier" | the others, each a block of its own (the owner, 2026-12-25; no longer rows of one card): two in a line on the iPad and the Mac, one on the iPhone and in the iPad's narrow sidebar (two there leave seven letters of a name). In it a square of 40 (Mac 36), the name, and "Juniper, PDF, 310 kB, 22 Nov" with dots between; in the Mac's sidebar only the bot and the day. Corner 20 (Mac 26 at superellipse 1.65), 10 apart |
| Tabs | over the files, as Routines has them (the owner, 2026-12-25; they took the filter button's place): All, Pictures, Documents, Tables, Other, of these the kinds there are. All is the grid and the blocks, Pictures a grid of all of them, the others blocks. Where they don't fit in a line (the iPhone) they move sideways |
| Foot | the search, a glass pill ("Search files": names and bots), among what the picked tab shows. One bot's files alone: its name in the search |
| Narrowed | blocks alone, so that names can be read; Pictures alone all as a grid; "Nothing found." |
| A press | iPhone and iPad: the system's preview (in the iPad's sidebar, there); Mac: a tab in the top bar, written to the bot that sent it |

What the Library is (the owner's earlier words, by the controlling session's notes): one on the main environment, only what is sent, by a bot, a session or the person; kept until deleted; the other devices download on demand. To build: that library (today the page reads the bots' conversations, their files alone); what the person sent; its space and deleting, which have no place here yet; very large files. **Taken out, the owner's word of 2026-12-26 ("No just library"):** the bot's own folder ("Luna's folder", with its notes and working files). The app shows it nowhere, on any device: not in the Library, its filter or the side panel.

## Pictures and films open out of their place (iPhone and iPad, the owner's word, 2026-12-26)

"apples photo view that opens and closes from the picture ... use it for images and videos here". A press on a picture or a film fills the screen with the system's own zoom, out of its place, and it goes back into it by the cross, a drag down or a pinch (`FileZoom.swift`: `zoomsFiles` on the page, `zoomSource` on each place). In the conversation (single files and the photo row), the Library (its page and the iPad's sidebar) and the message box. Other files open as before.

- Its small picture is shown at once; the file itself takes its place when it is here.
- The cross at the upper left, Share at the upper right (glass circles of 44). A press on the picture leaves it alone on black. Two fingers or a double press make a picture up to 5 times bigger.
- A film plays at once; at its foot a glass bar: play or pause, the system's slider, the time gone and the time left. The system's whole player was tried: it brings a second cross.
- A film with a still stands in the conversation and the Library as that picture with a play sign (52, 36 in the grid); without one it is a file card and grows out of the card.
- The iPad no longer opens pictures and films in the right sidebar. The Mac keeps its tabs in the top bar. MOSS Code on the phones shares the conversation, so it opens them this way as well.
- The engine makes the still where the system can (a card else); Android does the same in its own manner (`ui/FileZoom.kt`). Not made: moving GIFs, AirPlay.
- A swipe goes on to the next one (the owner, 2026-12-27: "Like in Apple Photos: swipe through all photos and videos of the chat or the Library"): from a conversation its pictures and films in their order, the earlier ones read as they are reached; from the Library those of the list as it is filtered and sorted now, on past what is loaded; from the message box the attached ones. 20 between two. The page behind goes to the place of the one that is shown, so that it goes back there. A bigger picture is moved about first and goes on at its edge. A film stops when it is swiped away, and one that is swiped to waits for a press (play sign 68). Only the one that is shown is got; what comes over mobile data and is large is asked about as ever, and after a no its small picture stands with "Get it". Next and previous for the screen reader, a keyboard's arrows on the iPad.

## Settings (all devices, the owner's word, 2026-12-26)

Full screen: MOSS's own and a bot's. iPhone and iPad: over the whole screen instead of a sheet, closed by the cross (a bot's: Done); on a page wider than the reading column the cards stand in it. Mac: MOSS's own filled the window already; a bot's does now as well, the same frame, with "Back to app", and the bot's face and name over the list. A bot's look and name, and MOSS Code's Settings on the phones, stay as they were.

MOSS's search ("Find a setting") stands at the foot on every device, the Library's pill: on the iPhone and the iPad under the cards, on the Mac under the list of sections. In MOSS Code it stays where it was.

## Memory and Screen (iPhone and iPad, 2026-12-24)

Memory in the bot's settings: its files as rows of a card, each opens to its text in place, read only. Screen: the picture of the bot's page with the rim, under it the page's title, "Live" with a green dot, and the address. With the window filled (iPad, Mac; the owner, 2026-12-25) the picture runs from the window's edge to the signs, without corners or rim, down to its foot, and scrolls where it is taller; on the iPad its title, address and "Live" then stand in the head beside "Screen", on the Mac "Live" stays on the picture and where it comes from under it. To build: neither is served to a phone yet (`memory`, `screenNow` in `EngineClient`).

To see something in every tab: `-scenario everything` on the iPhone and the iPad; the Mac's mockup has it always.

## Settings on iPhone and iPad (the owner's word and pictures, 2026-12-24)

Cards on black (white on light): corner 25, the rim, 19 from the sides, rows of 54 with a thin line between them that begins where the words do; our sign 24, the name 17, a short grey value where one says something, an arrow. No line of explanation under a name any more; words about a card stand under it in 13. A cross left, "i" right (version and build), the search at the foot (on the iPad at the top, where the system puts it). The cards: this phone or iPad (and the environment); account, keys, devices; appearance, notifications; plugins, tools, OpenSky; private files, approval level; what plugins add. MOSS Code's Settings on the phones are the same page, so they change with it.

The Mac (the owner, 2026-12-24: "moss code is to look just like claudes app. moss bot apps yes"): MOSS's Settings stand in the same cards, corner 25, rows of at least 54, the thin line from where the words begin, what a row opens inside its card a step in; the title 20, a card's heading grey over it. The page lies on the sidebar's grey with the conversation's ground and corner. It is MOSS's own sheet over the shared page (`pages.css`, `[data-app-settings]`), so MOSS Code's Settings on the desktop keep their lines and their own reference pictures; Windows and Linux get the cards with MOSS. A bot's own settings are not in cards yet, not decided.

To build: tests that look for "Files", "Another computer", "Done" and the old rows; the engine's card for removing a plugin over the Plugins page; Android.

## Pages with nothing on them (all devices, the owner's word, 2026-12-24)

One line in the messages' size (17; 15 on the Mac), grey, centred: what will be there or what to do ("Ask Ember to make one."). No sign and no title that says it is empty. In the middle of a page; in the right sidebar 40 under its top.

## What only the bot is told (all devices, the owner's word, 2026-12-24)

An agent's end ("Codex finished", "crashed", "needs sign-in"), its messages while it works, and another bot's, session's or plugin's words are for the bot. Its chat doesn't show them; the bot says what matters itself. What the person sees of an agent is its session's card, when it is started. That card, a link's and a map's place are 340 wide on the Mac and the iPad and 280 on the iPhone, as wide as a bubble of plain words gets there (the owner's word), 60 high; a long name fades at its end. A routine's raw result is never shown.

A started session's card comes by itself, once, at its start; where the bot shows the same session in that moment (up to two minutes round it, and no word of the person's between) it isn't drawn a second time. Shown later, or after the person wrote, it is drawn again (the owner, 2026-12-26).

The engine's own notes to the bot are the same (the owner, 2026-12-26, on "App access: The person lets you use BlueStacks. Go on with what you needed it for."): an app it may use now, a tab given back, a message that didn't arrive, a background task's end. A bot's chat shows none of them, and the line about an app shows in MOSS Code neither. A plugin's own note, that a plugin stopped and "Earlier on <computer>" are left out too (the owner, 2026-12-27).

A command the person answered leaves no line either, and neither does a routine that was paused (the owner, 2026-12-27, on "Paused the routine …" and "The command you allowed finished.": "this paused message shouldnt exist", "those the command is allowed blabla bla shouldnt exist also jsut the aproval cards"). The card is all; the bot says in its own words what matters. The engine leaves them out for every app at once (`botAlone` in `packages/core/src/sessions/wire.ts`), so they count for no unread mark, last line or notification.

To build: the card must come from the start itself, whether or not the bot writes one (today only a bot's own session block draws it); the engine's messages stop reaching the chat at their source (`messageOf`, `CoreBinding.item`; in the mockup the windows leave them out: `isShown`, `ChatMessage.forBot`), and count for no unread mark and no notification; "Codex wasn't started: …" is hidden too, the bot says it (the owner, 2026-12-24); their tests.

## Warnings (bots' chats, all devices, the owner's word, 2026-12-27)

"no internet make it an orage warnning similar to the red we made earlier, moss cloud free allowance is used make an orange warnning also, discontinued uses red warnning, usage almost used up orange also". What was a small grey line is a failed turn's card, in orange:

| What | Card |
|---|---|
| No internet, the message waits (`waiting_for_internet`) | orange |
| No internet, the local model answered (`local_model`) | orange |
| MOSS Cloud's allowance is used up (`waiting_for_allowance`) | orange |
| The plan is nearly used up (the engine's note "Paused by itself", without that label) | orange |
| The model has ended (`model_ended`) | red |

- As a failed turn's: whatever the person or the bot says next takes it away ("these warnnings should vanish when a message is sent by either the bot or the user"); of each kind only the newest. While it still holds, a new message that has to wait brings it again. Rules: `ChatMessage.settled`, `settled`, `standingCards`.
- They stand behind the bell too ("they should also be in the notifications"), after the requests and before what MOSS has to say otherwise: a line in the card's colours with its sign, a few words ("No internet", "MOSS Cloud is used up for today", "95 % of your Claude plan is used", "The local model answers", "Claude Opus 5 has ended"); open, the sentence in the messages' size, when, and Dismiss. One line for each kind, however many bots it stops. The line goes by itself once it is over (the connection is back, the allowance or the plan is new), a model's that has ended when it is dismissed; a dismissed one doesn't come back while the same thing lasts. `packages/core/src/bots/warnings.ts`, `EngineNotice.warning`, `said`; `CardTint`, `Warning.tint()`, `.notification[data-tint]`.
- Dark: words #FFC88A, rim rgb(255 159 10 / 55%), ground the same at 12%. Light: words #8F4A00, rim rgb(217 122 0 / 55%), ground rgb(230 130 0 / 9%). `--warning-text`, `--warning-rim`, `--warning-bg`; `Theme.warningInk`, `warningRim`, `warningGround`. Sign, width and corners are the red card's; cards under one another stand 4 apart.
- Gone from a bot's chat: "Plugin stopped" ("plugin yes remove bot tells you") and "Earlier on Studio" ("the last warnning is stupidity": a bot always runs on its main computer, and who changes it knows). MOSS Code keeps its lines.
## The card a bot asks for a secret with (all devices, 2026-12-29)

The owner: "fix this card"; "also the saved card, make it look liek our actual cards"; "no the form should be a chat card not a composer card"; "no need the goes to your keychain text, maybe a litle question mark when clicked shows it"; "dont need the saved in your keychain text..."; "make the typing place in the shape of the question card option rows".

- `PrivateEntryCard` (`-scenario privateEntry -open alpha`), `SecretEntry.tsx` (Marlow's chat on the Mac). It stands at the end of the chat, not in the message box: a question card's ground, the message's corners (24, continuous), the rim; as wide as the chat on the iPhone, 420 on the iPad and the Mac.
- Title "Save OPENAI_API_KEY?" or "Replace OPENAI_API_KEY?", under it the bot's one sentence in the messages' size (what the bot is told to write: it begins with who asks, "Marlow wants to use your OpenAI key to make pictures."). No "Private request from", no small print: a question mark at the top right opens "Kept in your keychain, not in the chat."
- The field is a question's option row: its height, corners and ground, with "Paste or type it here". Save is in the bot's bright colour once something stands in it, grey before; "Not now" grey; both the permission cards' pills. Return saves; on the Mac Escape is "Not now".
- "Not now" ends the request, as on the Mac: the bot is told and the card goes (this session's choice, told to the owner; the phones only put it aside until now, behind "Enter privately", which is gone).
- Saved, the card becomes a block like a link's, one line: a key, the name, a check. It stays where the secret was given; what comes later stands under it. It was a line that went after five seconds.

To build: `secretRefuse` in the phones' real client and native core (`secret.submit` with no value; today the phone only hides the card, the bot isn't told); a record of a given secret in the conversation (the block is kept by the app that saved it, for as long as it runs); Android; the bot's sentence in the tool's description.

- Samples: the scene `warnings` on the Mac; `-scenario warnings` on the phone.

## Photos in the keyboard's place (iPhone, MOSS and MOSS Code, 2027-01-01)

"Is this attach photo way easy to do, it's at the same height as the keyboard. I want our way to attach photo be like this", "Keep our composer looks and etc tho" (the owner, with a picture of another app).

- "Photos" in the plus menu opens Apple's own picker (`PHPickerViewController`, no permission asked) as a card where the keyboard stands and as high as it was last, over the bottom bar: "It should cover the bottom bar like the keyboard". From the keyboard nothing moves: the keys slide off the photos, and over them again when the field is pressed. From rest the card comes up with the message box. The box itself is as before. `PhotoKeys.swift`.
- Corners: at the top a message's (24, continuous; "make top same as the chat bubbles corners"), at the foot the phone's own less the gap of 7, so both curves run side by side ("bottom make it use the device corner radius").
- Three photos in a row. A press puts one in the message box at once, another takes it out; the picked ones have a number in the bot's colour (a coding session: blue). The cross on a picture in the box takes it out of the picker too, and one picked before is still picked when they are opened again. One that has to come from iCloud stands in the box as on its way, as a file does, and is said when it can't be had. Eight pictures a message, as on the Mac (`USER_SEND_PICTURES_MAX`), with what the message already carries; one more is refused in words, as a file too many is.
- On the card: a handle at the top (pulled up: as high as the message box leaves room; down: smaller, then gone), a cross, at the foot the camera and the search, whose field stands over the keys and searches Apple's picker as it is written.
- It goes with the cross, a press on the chat, a pull down, or when the message is sent. A photo still on its way is waited for before the message goes.
- iPad: still the system's own sheet. Mac and Android: nothing changed.
- A press on the handle does what pulling it does. While the photos come up or are set three in a row again (Apple's picker shows one, three or five by its own rule, and doesn't say which), the card shows the system's loading sign. At the largest text sizes the photos give way, never the message box: in MOSS Code the open box shows the model's name in full there, on a row of its own over two lines, and while the keys or the photos are up on an iPhone the session's title leaves its second line (the environment and the project) away. While a photo is looked for at those sizes, the box is its words and its buttons only. On a narrow phone (the smallest iPhone) with the largest letters Apple's picker gets large ones instead, which only its own words have: else it goes back to five in a row. The very first time there, while it says who sees the photos, it keeps the person's letters, and its numbers can have the app's own colour.
- Apple's own, not ours to change: its note about private access the first time (in dark its "OK" is white on white, from the app's accent colour), and its "Photos" mark at the top left for a few seconds, which the cross covers.
- To look at it: `-screen conversation -open ember -scenario quiet -controls photos`, MOSS Code with `-screen session -open c2`.

## Permission cards (all devices, the owner's word, 2026-12-24)

Every permission card takes the message box's place: the box itself grows into the card (0.35 s) and folds back to the message box once it is answered. Blocking or not makes no difference. No card stands in the chat any more; the chat moves up with the box and stays at its end. As wide as the box on every device (the owner tried 420 in the middle and took it back), its sides and corners (23), 16 inside; one ground, the box's own glass on every device (the owner's word). More than 62 % of the page high, it scrolls inside. Several waiting: one at a time, the oldest first. What was being written is kept and is there again; the cursor comes back with it where it was.

The sentence of what is asked ("Pip wants to send the moved invitation.") is in the messages' size and the full text colour, not a small grey line; behind the bell too. A bot's command doesn't hold it up and never expires, so its card names no time.

Questions stay in the chat. In MOSS Code on the iPhone and the iPad (the same screen) a session's card does this too, and stands before a question. Not changed: MOSS Code on the Mac, the small panel in the menu bar, and the card that compares a new device.

To build: on the Mac the card is the engine's sealed page, whose press check reads what lies round it (`press.ts`): a frame under a filter reads as hidden there, so the glass must lie behind the frame and not on what holds it (Apple's own glass, as in the test window, does), and only the frame's height moves; the card's page says its own title in the box (in the mockup it asks where it stands). A card can stand in the box and behind the bell at once: two pages, each with its own height (`cardFrame(id, "box")`, `onCardHeight(…, "box")` in `view.ts`; the engine and the main process know one). Moving between bots with a card waiting grows the box again. While a card that holds nobody up waits, nothing can be written to that bot until it is answered: meant so (the owner: "command cards are meant to be answered"). No X and no way to put it aside: who doesn't want it presses Deny. Tests that look for a card in the chat.

What a card shows (the owner, 2026-12-24): its question, the sentence, and a "Details" pill (a soft grey capsule with an arrow, 30 high, 28 on the Mac) that opens the rest in place: whom to, the subject, the risk, the environment, how long it stands. The same behind the bell. Two things stay out of it: the command to run and the one file or folder to change (without them the sentence says too little to answer), and a plugin's checkboxes, which are part of the answer. A card with something cut short, which has to be read before Allow, opens with its details shown. The small card about an app has none. The kinds, one after the other: the iPhone's `-scenario cardKinds` (`-kind N` one alone): the engine's own cards with the words below. To build: the Mac's sealed page; the words, below.

The words of every card (the owner: "the title line is something short, the next line in text size says what will it do"): a title of two to five words that ends with a question mark, and one sentence that begins with who asks, says what will happen and names the thing. No path, no fine print and no "the one named below" in either. What "Always" would keep, warnings and the long explanations stand in the details; on the small card about an app, with its other answers. The answers: Allow, Always allow, Deny for a permission; for anything else the act itself (Send, Delete, Remove, Change, Make, Turn on) and its refusal (Keep, Don't). Not said by the owner in so many words, told as done: the answers, and "Always" in the details.

| Card | Title | Sentence |
|---|---|---|
| a command | Run a command? | Alpha wants to delete the old build folder. |
| one outside the sandbox | Run a command outside the sandbox? | Alpha wants to update what Homebrew installed on Studio. |
| a file | Change a file? | Alpha wants to write your packing list. |
| a folder for its commands | Change a folder? | Alpha wants its commands to write in your Documents folder. |
| a website | Use a website? | Alpha wants to click and type on example.com. |
| a plugin's tool | Use Notes? | Alpha wants to add a note called Pasta. |
| a coding agent | Start OpenCode? | Alpha wants it to write a short poem about cooking pasta. |
| an app | Use TextEdit? | Alpha wants to use this app on Studio. |
| the mouse and keyboard | Use your mouse and keyboard? | Alpha wants to move the pointer and type on Studio. |
| a secret | Send a saved secret? | Alpha wants to send your secret mail to this address. |
| a plugin | Turn on a plugin? | Alpha wants to turn on Notes, which adds notes and keeps them. |
| a bot | Make a new bot? / Delete a bot? | Alpha wants to make Scout, a bot that finds things. / Alpha wants to delete Fern for good. It can't be undone. |
| a setting | Change a setting? | Alpha wants to change Appearance to Dark. |
| a device | Remove a device? | Studio wants to remove Old phone from your devices. |
| no internet | Use the local model? | There's no internet. LFM3-VL 2B answers until it's back. |

To build: `approvals/card-words.ts` and each card's own maker (70 in `test/approvals/engine-cards.json`). What a command, a file change or a tool call is for comes from the bot itself (its call's own description): the card has to show that it is the bot's word, and the command, the file or the address stands under it as it is, whatever the sentence says; with no description the engine's own sentence ("Alpha wants to run this command on Studio.").

Every answer that approves (Allow, Always allow, Just this file, Send, Delete, Turn on) is filled in the bot's bright colour, one like the other (the owner: "make all the allow/always allow buttons the bright bot color", 2026-12-24): the face's own colour in that theme (`--bot-*`, `CardPalette.reply`), the words in black, or white where that reads better. The refusal stays grey. While a card can't be answered yet its approvals are grey, with grey words. To build: the engine's sealed page, and `isSecondaryApprove` in `packages/protocol/src/card-order.ts`, which makes one of two approvals the quieter one.

Every pill on a permission card (the answers, Details) is Apple's continuous one: the system's own on the iPhone and the iPad (measured), the outline of a one-line message on the Mac (`outline` in `conversation/corners.ts`). To build: the engine's sealed page needs that outline too.

## A file's name (all devices, the owner's word, 2026-12-24)

Where a file's type stands under its name (the cards in the chat, the Library) the name goes without it: "Release notes" over "PDF". Its whole name stays where the type isn't said: too large, not found, the message box with its size, the file's own page in the sidebar. Tests that look for "Release notes.pdf" on a card.
