---
title: Your first bot
description: Meet MOSS, the bot you start with, make a bot of your own, talk to it, give it a routine, and see what it is doing.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

## Meet MOSS

After the [setup guide](/docs/setup/), you’re in a conversation with your first bot. Its default name is MOSS. It can [help with settings](/docs/settings/) and [use a saved secret by name](/docs/secrets/).

She writes first and starts on something useful by herself. Answer her, or give her a job straight away.

## Make a bot of your own

1. Press **+** at the top of the strip of bots.
2. Type a name.
3. Under **What should it do?**, say what the bot is for. You can leave it empty and change it later in the bot's settings, on **Instructions**.
4. Pick the model it should use, from the ones you have set up.
5. Choose a material. The options are **Flat**, **Glow**, **Clay**, **Glass** and **Fold**.
6. Press **Make**.

The name gives the bot its first face. You can [change its look](/docs/faces/) later, including from your phone.

If no model is set up yet, open **Settings**, **Account**, **Setup guide** and [add a provider](/docs/setup/) first.

## Talk to it

Type in the box at the bottom, which says *Message* and the bot's name, and press Return. Press **+** in the box to attach files.

Each bot has one conversation, which goes on for as long as the bot does, like texting a person. You never start a new chat with it: when the conversation gets long, the bot sums up what came before and carries on.

**Your message interrupts.** If the bot is in the middle of something when you write, it stops that step at once and reads what you said. Work it has running in the background, such as a routine or a coding agent it started, carries on.

**One line says what it's doing.** While the bot works, a bubble under the conversation writes out what it's doing right now, such as *Searching the web* or *Reading notes.txt*, and gives way to the answer.

## Your bots at a glance

The strip on the left has a face for each bot. Rest the pointer on one to read its name, what it is doing and the last thing it said. An orange dot means the bot needs you.

- **Search**, at the foot of the strip, lists every bot. Type a name, or a word from anything that was said. Its tabs show messages, images, files or links alone.
- **A right click** on a face opens the bot's menu: **Customize** for its look and name, its settings, its conversation, and **Pin**, which keeps it at the top.
- **Drag a face** to change the order.
- **In the menu bar**, one bot can be at hand while you work in other apps. Turn it on in **Settings**, **Menu bar**, where you also choose its shortcut.

## When it needs you

Before a bot does something its level doesn't let it do alone, such as deleting something for good or pressing *Book* on a website, it asks on a card. The card takes the place of its message box until you answer, one at a time. If you're looking at another bot, the bell at the top right has a dot and lists it, and the bot's face gets an orange dot.

When it only has a question, the choices stand in the conversation. Press one, or write your own answer in the message box. If you're in another app, a notification says that it asked.

[Approval cards and levels](/docs/approvals/) explains the cards and how much a bot may do on its own.

## Give it a routine

Ask *“Every weekday at 9, sort my Downloads folder. Tell me what you moved. If nothing moved, don’t reply.”* The [routine](/docs/routines/) runs in its own thread. The bot reads the report and can write a summary or stay quiet.

A routine can also start when a web page changes. Starting one with a webhook waits for WaifuCave's forwarder, which isn't running yet. A routine has its bot’s approval level, which is the environment’s. A lower level in a routine’s file is kept; a higher one is ignored.

## What it does on its own

A new bot begins by itself: it says hello and does a first small thing for you. After that it wakes for your messages, for what it started, and for its [routines](/docs/routines/#ones-your-bot-makes-by-itself), which it sets itself for what is worth watching or doing again. MOSS doesn't wake it at any other time. When a routine finds nothing, it says nothing.

Its routines are in the strip on the right, where you can pause, change or remove each. To have it set none by itself, turn off **Sets routines by itself** in its settings. They use the model provider you set up and count towards your usage there.

## The strip on the right

The button at the top right of the conversation opens a strip with what belongs to the bot.

Use [the strip](/docs/side-panel/) to watch the browser, take over an available tab, check routines and coding agents, browse the bot’s files or open documents from replies.

## Its memory

Each bot keeps notes for itself in a memory folder of its own: an index file, `MEMORY.md`, that links to the rest. It reads and writes them like any other files; there is no special memory tool. Its memory goes with it to your other environments; its background agents' transcripts stay on the environment that ran them.

You can read everything a bot keeps in its settings, on the **Memory** tab. To change what it remembers, tell it.

## Its settings

Press the bot's name at the top of its conversation to change its [look](/docs/faces/) and its name.

Open its settings from **Settings** at the foot of the strip on the right, or with a right click on its face in the strip on the left. They are laid out as MOSS's Settings: a list of tabs on the left, the open tab's settings on the right. Each open starts on **Model**. MOSS's own tabs are **Model**, **Visual answers**, **Routines**, **Local network**, **Instructions**, **Memory**, and **Archive and delete**. Below a thin line, each plugin that has settings for a bot adds a tab of its own, named after the plugin; with no such plugin there is no line. Changes apply from the bot's next turn.

On **Model**, choose [Tool type](/docs/plugins/#tool-type) for this bot. Only your first bot can [manage settings and use saved secrets](/docs/settings/); no other bot can be given that.

**Speed and effort.** On the **Model** tab, below the model, **Speed** shows when the model has faster modes, and **Effort** when the model the bot runs on (its own, or your default model) offers effort levels. **Default** is the effort of your default model, or for a model of the bot's own the one that model starts with, and names the level that means. When you switch to a model that doesn't offer the effort you picked, the effort goes back to the model's default.

When you're done with a bot, **Archive** puts it away. Nothing is deleted: its conversation, memory and routines come back with it when you bring it back from Settings.

To delete instead, open the bot's settings, on the **Archive and delete** tab: under **Delete**, **Delete the conversation with** and its name empties its conversation, and **Delete** and its name deletes the bot. A card says what goes and what stays before anything is deleted, and it can't be undone. Deleting removes it from this environment only: your other environments keep their copies until you delete it there too. [Archiving and deleting](/docs/archiving/#deleting) has more.

## Talking out loud

Hold the microphone button in the message box while you talk, or hold Ctrl+Shift+Space, and let go to send. On a Mac this works right away; on Windows and Linux, first pick who writes it down in **Settings**, **Voice**, and add your key there. With a voice picked in its settings, the bot says its replies too, unless you turn **Speak replies** off in **Settings**, **Voice**. [Voice](/docs/voice/) has the rest.

Where nobody can write down what you say, the button is dimmed. Press it to read why. Everything works in text.
