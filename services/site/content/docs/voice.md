---
title: Voice
description: With a voice set up, your bots speak their replies and hear you while you hold the talk button. This page covers MOSS Voice, its providers, each bot's voice and what is sent where.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Voice comes as a plugin that MOSS ships, **MOSS Voice**. It speaks your bots' replies aloud, each bot in its own voice, and hears you with push-to-talk. Without it, or without a provider set up, everything works in text.

## Setting it up

MOSS Voice speaks and listens through voice providers. A plugin can add others; MOSS comes with these:

- **Fish Audio** needs a Fish Audio key of your own: add it in Settings, under **Keys and sign-ins**. It speaks and writes down.
- **ElevenLabs** speaks, with an ElevenLabs key of your own, added in the same place.
- **This Mac**, on a Mac, needs nothing: it is what macOS itself offers, offline. It writes down what you say until you pick another, and it speaks. Windows and Linux have nothing like it in MOSS yet.
- **OpenAI**, **Google**, **xAI** and **OpenRouter** write down what you say; Google and xAI speak too. They use the API key their models use. To have one write down what you say, press it in **Settings**, **Voice** to add the key there; signing in with a ChatGPT or Grok account isn't enough. One you set to an address of your own can't be picked: its key goes to that address alone.

To have a bot speak, pick its **Voice provider** in the bot's settings, on the [MOSS Voice](#each-bot-s-voice) tab. Until then it answers in text.

## Talking to a bot

Hold the microphone button in the message box while you talk, or hold **Ctrl+Shift+Space**, and let go when you're done. What you said is written down by the provider and sent to the bot as your message straight away, without being shown to you first.

A bot whose own voice listens, as Fish Audio's does, writes it down with that. Any other bot, one without a voice too, uses who you picked in Settings, under **Voice**: your Mac's own until you pick another. When it can't be written down, MOSS says why above the message box.

macOS asks once whether MOSS may use the microphone.

## In MOSS Code

The microphone stands beside the send arrow, in a coding session and on the page where you start one.

- **Click it to dictate.** What you say appears in the box where your cursor is, a phrase at a time. Read it, change it, and send it yourself. Click again or press Escape to stop.
- **Hold it to talk to the session.** Let go and your words are sent; the session's answer is said aloud while it is written. Code and tables are only named: "a table with 4 rows". Click to stop the voice.

macOS asks once whether MOSS Code may use the microphone. The first time you dictate in a language, macOS may fetch its model from Apple. **Settings**, **Voice** has your language, who writes down what you say, and the voice that answers. Who writes it down is one choice for your bots and your coding sessions, in MOSS and in MOSS Code. Each says what it costs beside its name, and where your words go behind its question mark; one other than your Mac's own is used only once you pick it. Where nobody can write it down the microphone stands dimmed: press it to read why, and to go to that page.

## Talking with a session

In MOSS Code you can also talk back and forth with a session. This is off until you turn on **Talk with your agents** in **Settings**, **Voice**, and pick who you talk through: Fish Audio, Google, OpenAI or xAI, with your own key there. Each says what it costs. Some speak your agent's own words; others talk by themselves and hand the work to your agent.

Then press the wave beside the microphone and speak. The answer is said aloud, and another press ends the talk. While it runs, what you say goes to the one you picked.

## Hearing it

With **Speak replies** on, each bot that has a voice says its replies aloud. It is on by default; turn it off in Settings, under **Voice**.

- **While it is written.** You hear the first sentences while the rest is still being written. Code, tables, links and file paths are named, not read out. A question is said with its choices, and when something waits for your OK you hear that; you answer both on the screen.
- **One at a time.** Only one voice talks at once on an environment: a bot's new reply takes over from its last one, and replies from different bots wait their turn. Holding the talk button stops whatever is playing, and what was still to be said of that reply.
- **Where.** A reply is spoken on the environment that runs the bot.

## Each bot's voice

In a bot's settings, MOSS Voice adds a tab of its own, **MOSS Voice**, with a few settings for that bot: its **Voice provider**, its **Voice** and **Voice model** at that provider, and **No voice**. You pick the **Voice** from those the provider lists, and can type another where it has more than it lists. Without a **Voice**, the bot speaks in the provider's own. Each **Voice model** says what it costs, and which languages it lacks where that matters. **No voice** keeps that one bot silent whatever the rest do.

## What is sent where

When a bot speaks, the text of its reply goes to its voice provider, a few sentences at a time. When you hold the talk button or dictate, the recording goes to the provider to be written down. With Fish Audio both use your own key; OpenAI, Google, xAI and OpenRouter get your recordings once you picked them, with yours too: those for coding sessions, and those for bots whose own voice doesn't listen. With **This Mac** neither leaves your Mac. [What leaves your environment](/docs/privacy/#your-voice-provider) has the rest.
