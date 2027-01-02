---
title: Where cards show
description: A card waits for you where you will see it: in the conversation, behind the bell, or on your phone, and a notification says so when you're in another app. This page says how MOSS decides, and what answering one takes.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Every card, from a bot in MOSS or an agent in MOSS Code, goes through one place in MOSS's engine, which shows it where you are looking. It is answered once, wherever you answer it, and then it clears everywhere.

## Where it goes

- **In the conversation**, when a MOSS or MOSS Code window is in front and showing the bot or session that asked. In MOSS it takes the place of the message box, one card at a time; the bell at the top right has a dot while more wait.
- **Behind the bell**, in MOSS, when its window is in front but showing another bot. The bot's face in the strip of bots also gets an orange dot.
- **In a strip at the top of the window**, in MOSS Code, when its window is in front but showing something else.
- **In the window in front**, for a card that belongs to no bot or session: a plugin's OK from a Plugins page, or an update.
- **In a window that is open**, when neither app is in front: you are working in another app. The card is in the window that shows the bot or session that asked, or else in the one you used last. A notification of your system says that it waits, and a click on it opens the card. Nothing of MOSS's opens over the app you are in.
- **Nowhere yet**, when no window is open. The notification still comes, and the card is there as soon as you open MOSS or MOSS Code.
- **On your [phone](/docs/phones/)**, open the waiting card. When it is longer than it can show at once, scroll to its end before you allow it. An environment without a screen, such as a server, can send its cards there.

## Answering one

A card is answered only by a real press on its button. A bot can't answer its own card, and neither can a plugin or a script: only your own press counts.

If another of MOSS's windows covers the button when you press it, or the button isn't fully showing yet, the press doesn't count: MOSS says so and asks you to press again.

When several of your devices show the same card, the first answer wins and the card clears from the rest.

[Approval cards and levels](/docs/approvals/) says what a card asks and how your approval level decides which actions need one.
