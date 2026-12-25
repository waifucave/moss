---
title: Where cards show
description: A card waits for you wherever you are looking: in the conversation, behind the bell, on the island at the top of your screen, or on your phone. This page says how MOSS decides, and what answering one takes.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Every card, from a bot in MOSS or an agent in MOSS Code, goes through one place in MOSS's engine, which shows it where you are looking. It is answered once, wherever you answer it, and then it clears everywhere.

## Where it goes

- **In the conversation**, when a MOSS or MOSS Code window is in front and showing the bot or session that asked. In MOSS it takes the place of the message box, one card at a time; the bell at the top right has a dot while more wait.
- **Behind the bell**, in MOSS on a Mac, when its window is in front but showing another bot. The bot's face in the strip of bots also gets an orange dot.
- **In a strip at the top of the window**, in MOSS Code, and in MOSS on Windows and Linux, when that window is in front but showing something else.
- **In the window that asked for it**, for a card that belongs to no bot or session: a plugin's OK from a Plugins page, or an update.
- **On the island**, a small bar at the top of your screen, when neither app is in front: you are working in another app. A MOSS window that is open but not in front, on a second screen say, doesn't move a card off the island.
- **On your [phone](/docs/phones/)**, open a waiting card and scroll to the end before answering. An environment without a screen, such as a server, can send its cards there.

On Linux with Wayland, the island is an ordinary window, since Wayland doesn't let a window stay on top of the others. [Install](/docs/install/#linux) says more.

## Answering one

A card is answered only by a real press on its button. A bot can't answer its own card, and neither can a plugin or a script: only your own press counts.

If something covers the button when you press it, or the button isn't fully showing yet, the press doesn't count: MOSS says what is in the way and asks you to press again.

When several of your devices show the same card, the first answer wins and the card clears from the rest.

[Approval cards and levels](/docs/approvals/) says what a card asks and how your approval level decides which actions need one.
