---
title: Adding a model provider
description: MOSS has a small model of its own, and works best with yours. This page covers the setup guide that adds one when you first open MOSS, adding or changing providers later, giving one bot its own model, and a provider MOSS doesn't list.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

MOSS has a small model of its own, which it downloads once, by itself, some minutes after it first starts. From then on, where your environment can run it, it answers with no account and no internet. For everything else a bot talks through a model provider you add: an account or API key of your own, a model server running on your own environment, or [MOSS Cloud](#moss-cloud), which needs no key and gives you an amount to use each day. What you write, and what a bot reads to answer you, goes to that provider, with your key or sign-in. [What leaves your environment](/docs/privacy/) has the rest.

## The setup guide

On macOS, Windows and Linux, both desktop apps offer **Already have MOSS somewhere else? Pair it here** on the welcome screen and on each step. If another environment is set up, choose that link and [pair the two environments](/docs/pairing/).

For a fresh setup, choose **I’m new**.

### Step 1. Choose a provider

Choose a suggested provider or open **More providers** and search. Sign in through the browser or enter the provider’s API key in the setup form. For Anthropic, use an API key. A Claude subscription won’t work here.

With no key and no subscription, choose **MOSS Cloud** and sign in with Discord or Google.

If you use a local model server such as Ollama or LM Studio, start it and press **Check again**. If it has no models, add one on the server first.

No provider yet? Press **Skip for now**. Once the small model MOSS brings is downloaded ([below](#the-small-model-moss-brings)), bots answer with it, and the button says **Start without one**.

### Step 2. Choose a model

Open the model row and pick a model. If the model offers effort levels, open **Advanced** to choose how much effort it should use.

### Step 3. Choose a look

- **MOSS** — Give your first bot a name, choose [its look](/docs/faces/) and press **Start chatting**. The bot can help you [finish setup in conversation](/docs/settings/).
- **MOSS Code** — Choose [your shard](/docs/shard/) and press **Use this** to open Home.

## Adding or changing a provider later

In Settings, **Keys and sign-ins** lists the providers and voices you connected, each marked **Key saved** or **Signed in**. **Add a provider** finds another one by name, [MOSS Cloud](#moss-cloud) first.

- **Replace key** puts a new key in place of the old one.
- **Remove key** and **Sign out** take a key or a sign-in away. A card asks you first.
- **Sign in…** signs in to a provider that takes one.

If your default model's provider is signed out (a key removed, a sign-in that lapsed), a line across the top of the window names the model and the provider, with a **Sign in** button that opens the guide where you sign in.

Claude Opus 5.6 needs 30-day data retention. If your Anthropic organisation doesn't allow that, Anthropic refuses the model: a chat that runs on your default model then offers Claude Opus 5.5, which works without it, and one press makes it your default and answers your message. A bot or session with Claude Opus 5.6 as its own model keeps it and says what is wrong.

## MOSS Cloud

MOSS Cloud is one model, Claude Haiku 5.5, that you use with your WaifuCave account, with no key and no subscription. How much you can use is new each day, at midnight UTC, and counts for your account over all your environments; when many people use it, each one's share of a day is smaller. If it is all you have added, it becomes your default model.

- **Turn it on** in the setup guide, or in Settings under **Keys and sign-ins**; each of your environments signs in to your account itself. Your messages then go through a WaifuCave server to Anthropic, which runs the model; [What leaves your environment](/docs/privacy/#moss-cloud-if-you-turn-it-on) says what is kept.
- **How much of today is left** stands beside it under **Keys and sign-ins**, and in MOSS Code with your other plans under **Usage**.
- **When it is used up**, the conversation says until when. Your message waits and is answered by itself then; work that was under way goes on where it stopped. To go on at once, pick another model: the local one, or one of a provider you add.

Claude Haiku is a small, quick model, and like every model it can be wrong: check what matters. For long or difficult work a stronger model of a provider of your own does better. A phone can use it but not turn it on; do that on a computer.

Anthropic's [usage policy](https://www.anthropic.com/legal/aup) holds for what you ask it, and it is there only in [the countries Anthropic serves](https://www.anthropic.com/supported-countries).

## One bot, its own model

Each bot can use a model of its own. Open the bot's settings, and under **Model** pick one from the list, or **Your default model**. Where a model's provider offers faster modes, **Speed** appears below it: **Standard**, or one of the modes. The list marks a model whose provider you haven't signed in to. The change applies from the bot's next turn.

## The small model MOSS brings

MOSS downloads a small model once, by itself, some minutes after it first starts, and runs it itself. It answers when no provider is set up, needs no account, and then works with no connection. What you write to it goes to no provider. It is good for questions, notes and files, not for big jobs. It needs at least 6 GB of memory; where an environment can't run it, Settings says so.

The download is 1.2 GB, serves both apps and needs 3 GB of room on the disk. **Settings**, **Models**, **Local model download** says how far it is, and pauses it, removes the model or downloads it again. Until it is there, a bot with no provider says so and offers other ways.

You can also pick it yourself as a bot's model. **Settings**, **Models**, **Local model** turns it on or off.

**With no internet,** a card asks *“No internet. Use the local model instead?”* **Allow** lets it answer until the connection is back. **Wait** keeps your messages and sends them then. One answer counts for all your chats on that environment, and your own model carries on afterwards. **Settings**, **Models**, **When there is no internet** decides it once: **Ask**, **Always use the local model** or **Never**. Agents of other makers, such as Claude Code and Codex, can't use it. For routines, see [With no internet](/docs/routines/#with-no-internet).

## A provider MOSS doesn't list

A provider with a compatible endpoint, such as one that speaks OpenAI's chat format, can be added as a small plugin with no code:

```sh
moss plugin new model my-provider
```

That writes a folder with three files. In `moss.json`, put the provider's address in `endpoint.baseUrl`, and the format it speaks in `endpoint.protocol`. In `catalog.json`, list its models, one row each; the folder's `README.md` says what every field means. A model needs to take tools (`"toolCalling"` set to `"native"`) for bots to use it. Then [check it, try it and install it](/docs/first-plugin/#check-it) like any other plugin, and the provider appears in the setup guide and in **Keys and sign-ins**, asking for its API key.
