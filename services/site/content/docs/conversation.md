---
title: Talking to a bot
description: Each bot has one conversation that never ends. This page covers sending messages and files, interrupting, the line that says what a bot is doing, its questions, the media it saves from the web, and what it shows of the web.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

## One conversation

Each bot has one conversation, like texting a person. You never start a new chat with it. Scroll up and MOSS reads the earlier messages back in.

When the conversation grows long, the bot sums up what came before and carries on from the summary. It does this when its context is nearly full, and also, on a long conversation, just before the model's cached copy of it would expire, which is when summing up costs least.

You can change a bot's model, and its effort where the model offers levels, on the **Model** tab of its settings at any time; the next turn uses them.

## Sending

Type in the box that says *Message* and the bot's name, and press Return.

- **Files and pictures.** Press **+** (*Attach files*). A message can carry up to 4 pictures and 10 files.
- **Talking.** With a voice set up, hold the microphone button, or Ctrl+Shift+Space, while you talk. [Voice](/docs/voice/) says more.
- **If it can't send.** Sending needs MOSS's engine reachable on the computer that runs the bot. If it isn't, MOSS says *MOSS couldn't send just now. Your message is still here: press Send again.*

## Your message interrupts

A message from you stops what the bot is doing at once: its answer in progress is cancelled, a tool it was running is stopped and marked as interrupted, and a card waiting for that step is withdrawn. Then it reads your message. Work it has running in the background, such as a dev server or a routine, carries on.

While it works, the **Stop** button stops it without a message.

Messages from your other bots, and results from its routines, never cut it off this way: they join its turn after the tool it is running finishes.

## What it's doing

While a bot works, one line under the conversation says what it is doing, in plain words, and the same words show beside its face in the list of bots:

*Thinking*, *Searching the web*, *Reading a page*, *Reading a file*, *Editing a file*, *Writing a file*, *Running commands*, *Using the browser*, *Making a routine*, *Making a bot*, *Saving to memory*, or *Working*.

Its face shows it too: [Faces and moods](/docs/faces/).

## Its questions

When a bot needs a choice from you, it asks a question in the conversation: the question, a few answers to pick from, each with a line about it, and a box for your own words. Some questions take more than one answer. Once answered, the question says what you chose.

## Pictures, videos and sound from the web

For questions that need several searches and careful reading, a bot can start a deep search and carry on with the conversation. A notification brings a short answer and a link to the Markdown report.

When a bot reads the web, it can also save what it finds there as files, in its scratch folder on the computer that runs it (`~/.moss/scratch/`, a folder per bot), and then work with them like any other file.

- **A direct link.** An address that is itself a picture, a video, a sound file or an HLS stream (a `.m3u8` playlist) is saved as one file. The bot is told its type, its size and, for a video, its length where the file says it.
- **A page.** After a page's text comes a list of the media the page itself declares, in its link-preview tags and its structured data, and those are saved: one video and four pictures at most. The bot can also ask for what the page's main text holds (three videos and ten pictures at most), or for the addresses only, with nothing saved.

Each address passes the same checks as a page before anything is fetched: `https` only, and never a domain on MOSS's list or yours.

**The limits.**

- A picture is saved up to 25 MB, and a video or sound file up to 1,024 MB. To change the second, open the *Web search and fetch* plugin's settings: **Largest video WebFetch saves (MB)** goes up to 2,048.
- One fetch, with everything it saves, stops after 9 minutes.
- Nothing is saved that would leave the disk with less than 2 GB to spare, and a save stops if the disk gets that full while it runs.
- An HLS stream is saved only when it is whole: not a live stream, not encrypted, not cut into byte ranges, and not one that keeps its sound in a separate stream.

**What it doesn't do.** Sites that need an extractor of their own, such as YouTube, TikTok, Instagram and X, give no media yet. DASH streams (`.mpd`) are not saved. A video is saved as a file and never watched: the bot can't tell you what happens in it.

## What it shows of the web

A bot's replies can have bold and italic text, lists, code and links. A link opens in your own browser, and only if it is an ordinary web or email link. A picture in a reply is shown as a link and never loaded, so a reply can't fetch anything on your behalf just by being read.
