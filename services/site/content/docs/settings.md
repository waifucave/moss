---
title: Change settings in conversation
description: Ask MOSS, your first bot, to find a setting, change it or help with setup. A coding agent can change some settings too.
---

> **Not released yet.** This page describes the apps in development.

In MOSS on macOS, Windows and Linux, open the conversation with your first bot. Its starting name is **MOSS**. It can help you finish setup one choice at a time. It starts by offering to pair a phone or another environment. You can also discuss approval levels, tools and a first routine. You can also send these requests from MOSS on a paired iPhone or Android phone.

## Ask MOSS

1. Name the environment and what you want to check. Try *“Which model is Juniper using on Studio? What else can I choose?”*
2. Choose a value from the answer. Try *“Use the default model for Juniper.”* MOSS can change ordinary settings directly.
3. Ask it to read the setting back if you want to check the result.

MOSS can also do things you’d otherwise open Settings for. Ask it to list installed plugins, start a provider sign-in, rename a device or pause a routine. If a change needs a key, use the [private entry card](/docs/secrets/).

## When a card appears

Review the [approval card](/docs/approvals/) when a bot asks to raise an approval level, change what a tool may do, loosen a read rule, pair a device, delete data or remove a key. For pairing, compare all four words before you approve. A plugin may also require its own card.

## Among your bots, only MOSS does this

Your other bots can’t change settings or use saved secrets. When MOSS wants to change something in a turn you didn’t start, such as a routine or a message from another bot, a card first says what would change and who wanted it.

## Coding agents

The agent of a coding session you started in MOSS Code can find, read and change ordinary settings too, on any of your environments, when you ask it to. What a connector's or a plugin's tools may do it changes only after your yes on a card, and so does every change in a turn you didn't start.

It can't raise an approval level, enter a key, or change your accounts and devices: you do that in Settings yourself. In a session set to **Read only** it changes nothing. Agents your bots started, and [chats](/docs/moss-code/#chats), can't change settings.
