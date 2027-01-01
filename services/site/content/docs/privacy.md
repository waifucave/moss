---
title: What leaves your environment
description: What MOSS keeps on your environment, and every connection it makes: to your model provider, to MOSS Cloud if you turn it on, to Exa for web searches, to services you connect, to GitHub for updates, between your devices, for webhook routines, and to wherever a plugin or a download you OK'd goes.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release. MOSS's privacy policy comes with the release; this page says what the code does.

MOSS runs on your environment without an account. It sends no telemetry unless you turn it on. This page lists what can leave your environment.

## Optional telemetry

Reporting is unavailable in this build. When available, **Settings → Telemetry** lets you choose tool counts, failure reports, startup times and how fast models answer separately for each environment. All start off. Only you can turn them on. Your phone changes the selected environment's settings. MOSS works the same with reporting off.

**Show what would be sent** reads the exact pending data. The engine can send a small batch to waifucave every 12 hours. It skips known metered and relay connections and never retries a lost batch. Turning a switch off immediately discards the waiting batch. The service combines counts by UTC day for 30 days. Recovery copies of totals may last another 30 days. There is no individual record to delete.

The service uses the network address briefly for rate limiting and keeps no address or sender ID. Reports contain no conversations, prompts, names of people or environments, sessions, projects, paths, commands, credentials, tool inputs or outputs, error messages or crash dumps. Only built-in tools can be named. Plugins, connectors, unnamed tools and unlisted error codes count as `other`. A provider or model is named only if it is in the catalog MOSS comes with. A model on your own server, a local model, a provider you added and one you gave an address of your own count as `other`. Private chats are excluded. The separate local call and invalid-input totals in `moss doctor` are never uploaded.

### Report fields

Each batch is a JSON array of up to 32 totals. Each has a `count` from 1 to 65535 and one of these sets of fields.
- **Tools** — `kind` = `tools`, `tool` = `Read`, `Write`, `Edit`, `Bash`, `Glob`, `Grep`, `Agent`, `Task`, `WebFetch`, `WebSearch`, `exec`, `exec_command`, `write_stdin`, `apply_patch`, `Sessions`, `Glossary`, `SendMessage`, `ListSessions`, `SettingsGet`, `SettingsSearch`, `SettingsSet`, `other`. `result` = `ok`, `failed`.
- **Failure reports** — `kind` = `failures`, `code` = `ENOENT`, `EACCES`, `EPERM`, `EIO`, `ENOSPC`, `EBUSY`, `ETIMEDOUT`, `ECONNRESET`, `ECONNREFUSED`, `other`. `place` = `engine.parts`, `engine.links`, `sync.signIns`, `sync.keys`, `mount.restore`. `version` = three numeric components of the MOSS release. `system` = `darwin`, `linux`, `win32`, `other`.
- **Startup time** — `kind` = `startup`, `range` = `under 1s`, `1 to under 3s`, `3 to under 10s`, `10s or more`.
- **How fast models answer** — `kind` = `speed`, `provider` = a provider's id in MOSS's own catalog, or `other`. `model` = a model's id in that provider's catalog, or `other`. `tokensPerSecond` = `under 10`, `10 to under 30`, `30 to under 60`, `60 to under 100`, `100 to under 200`, `200 or more`. `firstWord` = `under 1s`, `1 to under 3s`, `3 to under 10s`, `10s or more`.

## What stays on your environment

MOSS counts what your bots and coding sessions use on your environment, for **Settings → Usage** in MOSS Code. That includes how fast each model answers your bots: for each answer it keeps the day, the model, the tokens a second and the wait for the first word, for 4 weeks. It keeps no text, and neither the bot nor the time. Nothing of it is sent unless you turn on **How fast models answer**.

Your bots, their conversations, memory and routines, your coding sessions, your settings and MOSS's logs are files in one folder, `~/.moss`. Most stay until you delete them. MOSS clears old empty terminal sessions as described below. It deletes a [private chat](/docs/moss-code/#private-chats) and its files on close, on engine restart or after a minute without a connection from the phone that opened it. Archiving a bot moves it aside and deletes nothing. Deleting a conversation or a bot removes it from this environment only, not from your other environments ([Deleting](/docs/archiving/#deleting)). **Erase everything** in Settings deletes all of it, as in [Removing MOSS](/docs/uninstall/). The engine's log, `~/.moss/logs/daemon.log`, is rotated at 8 MB with one older copy kept.

On macOS the Keychain holds your keys and sign-ins. On Windows and Linux they are in `~/.moss/secrets.enc`. On Linux the key to open it can be in the same folder. See [what to back up](/docs/home-folder/#backing-it-up).

## Your model provider

Everything a bot or MOSS's own coding agent works with goes to the model provider you chose for it, with your key or sign-in:

- what you write, and the files and pictures you attach;
- the bot's instructions, its memory and MOSS's own instructions to it;
- what its tools return: a file it read, a command's output, a web page.

A few background jobs use the same provider, without a message from you:

- **Titles** for your sessions, and up to three **suggested messages** after an answer in MOSS Code ([where to turn them off](/docs/moss-code/#suggested-messages)).
- **First ideas for a new [project](/docs/projects/)**: its name and goal, the names of up to 80 files and folders in its folder, and the start of its readme. Hidden files, and what your read rules cover, are left out.
- **The safety check**: at **Ask if risky**, a command a bot runs that isn't plainly harmless, or a tool from a plugin that isn't MOSS's own, can go to the provider for a review before it runs.
- **Clearing old empty sessions**: this is about the sessions in `~/.moss/sessions/`, which you start in a terminal with the options `-p`, `--auto` or `--plan`. One idle for a day or more is read, up to 4,000 characters of it, and deleted if the model judges there is nothing in it worth keeping. Each pass judges at most 10. One with nothing in it at all is deleted after a while without asking the model. Your bots' conversations, also when you talk with them in the terminal, and the sessions and chats in MOSS Code are not part of this.
- **Notes from a dispatch session**: neither app starts one today. If an older one still lies in `~/.moss/sessions/`, MOSS reads what is new in it at most every two hours, up to 200,000 characters at a time, and keeps notes from it.

The [small model MOSS brings](/docs/setup/#the-small-model-moss-brings) runs on your environment. What you write to it goes to no provider.

With Anthropic's own API, MOSS uses Anthropic's message threads (a beta) so each turn sends only what is new; Anthropic holds that conversation in memory, encrypted, for at most an hour after its last use, never on disk, and threads are not covered by zero data retention.

With OpenAI's and xAI's own APIs, MOSS keeps one connection per conversation and sends only what is new; nothing is stored at the provider: storing stays off.

Coding agents you install, such as Claude Code or Codex, talk to their own company under your account with them, by their own terms. MOSS starts them; it doesn't sit between them and their company.

## MOSS Cloud, if you turn it on

MOSS Cloud isn't open yet, so today nothing goes there. This is what it is built to do.

MOSS Cloud is a model you can use with no key and no subscription, up to an amount that is new each day. It is off until you turn it on, in the setup guide or in Settings, and it needs a WaifuCave account. Being signed in to that account alone turns nothing on.

While it is on, whatever runs on its model goes to a WaifuCave server, `cloud.waifucave.com`, and from there to Anthropic, the company that runs the model: the same things a bot sends to a provider of your own, listed above, and the background jobs with them.

- **The server keeps none of it.** It passes each request on to Anthropic, whose model it is, and the answer back, and writes neither down, also not in a log or with an error.
- **It keeps what you used**: for each day, how much, as an amount and a number of requests, under a number made from your account. That goes after 60 days, and at once when you delete your account. It also keeps how large the last 50 answers of everybody together were, with no account.
- **It sees** your account's id and your environment's IP address, as every request brings them. Neither goes on to Anthropic: it gets the messages and the tools, and a random-looking number for each account, with no name and no address, so that misuse by one account can be told apart from everybody else's use.
- **What Anthropic does with a request** is for its own [commercial terms](https://www.anthropic.com/legal/commercial-terms) to say; they hold between Anthropic and WaifuCave, not with you.

Your environment asks the server how much of your day is used, at most once a minute while something shows it and every half hour otherwise. Turn MOSS Cloud off in Settings under **Keys and sign-ins**, and nothing goes there any more.

## Your voice provider

With a voice set up, the replies a bot speaks go to its voice provider as text, with your own key: Fish Audio, ElevenLabs, Google or xAI, whichever you chose. What you say while you hold the talk button or dictate goes as sound to who writes it down, such as Fish Audio. With **This Mac**, what macOS itself offers, nothing goes: your Mac writes it down and speaks on its own. You can pick OpenAI, Google, xAI or OpenRouter to write down what you say to your coding sessions, and to bots whose own voice doesn't listen: then it goes to that one, from OpenRouter on to OpenAI. Until you pick one, none of them gets anything. If you turn on [talking with a session](/docs/voice/#talking-with-a-session), what you say goes to the one you pick there, with what it needs to answer you.

## Web searches go to Exa

When a bot searches the web, the words searched for (and how many results it wants) go to Exa, a search company, from your environment's IP address. This is on from the start and needs no account or key: MOSS uses Exa's public service, and you have no account or terms of your own with Exa.

To stop it, turn off the *Web search and fetch* plugin, in **Settings**, **Plugins** of either app or from a terminal:

```sh
moss plugin disable moss/web
```

That also turns off [WebFetch](/docs/web-fetch/). Your environment contacts the site directly to fetch pages, pictures and videos. If a site requires a sign-in, MOSS can retry with that site’s cookies from your browser. A question about a page sends the question and page content to a reader model.

## Services you connect

A [service you connect](/docs/connectors/) gets what your bots and agents look up or write there, under your account with it. MOSS's servers are not in between.

Bots search MOSS’s connector list on your environment. If nothing fits, they suggest nothing.

## Watched web pages

When a bot [watches a web page](/docs/routines/#when-a-web-page-changes), your environment asks the site for the page, usually every 15 minutes. The site sees your IP address. MOSS keeps the last text it read in your MOSS home.

If the text needs scripts, MOSS opens the page in a temporary tab in the built-in browser, at most every 30 minutes and only on external power. The page can load scripts and data from other public sites, which also see your IP address. MOSS skips images, fonts and media. The tab starts without your cookies or sign-ins and closes after each check. Turn off the *Page trigger* plugin to stop all page watches.

## Watched messages

While a routine [waits for a message](/docs/routines/#when-a-message-comes), your environment asks Google or Slack for new ones with your own sign-in, every 2 minutes for Slack and every 15 for Gmail unless the routine says otherwise. If you added Slack's key for being told at once, one of your environments instead keeps a connection open to Slack while such a routine waits, and Slack sends it each new message you can read. MOSS keeps those in memory only, to know where to look. Your environments tell each other what their routines wait for, and where a message came, never what it says. Nothing goes through WaifuCave. MOSS keeps the time and the ids of what it saw, not the messages. A new message goes to your bot, so also to the company whose model it runs on. Pause or remove the routine to stop it.

While a routine [waits for an appointment](/docs/routines/#before-an-appointment), MOSS reads your calendars on your Mac by itself, and keeps only times and ids. An appointment goes to your bot when its time comes, so also to the company whose model it runs on.

## Updates come from GitHub

Both apps check MOSS releases on GitHub when they start and every 4 hours, download a new version on their own, and install it when MOSS has nothing running. There is no setting to turn this off. GitHub sees your IP address, and from the files asked for, the version you have.

The small model MOSS runs on your environment comes from MOSS's releases on GitHub too: 1.2 GB, downloaded once, by itself, some minutes after MOSS first starts. GitHub sees your IP address then. You can pause the download or remove the model in Settings, under **Models**.

## Paired devices

When you pair your environments and phones:

- **A WaifuCave service** helps them find each other, with or without an account. When you pair by code it holds a sealed pairing slot for up to 10 minutes. For each pair it keeps the devices' public keys and sealed address records, and holds sealed messages for a device that is briefly away, for up to two minutes. Sealed means only your devices can open it.
- **Public STUN servers** at Cloudflare and Google tell each device its own network address, and see its IP address.
- **n0's address lookup** helps devices without an account find each other.
- **A relay** carries the traffic of two devices that can't connect directly: n0's public relays unless you choose a relay server of your own, or none, in **Settings**, **Devices** ([Relays](/docs/relays/)). What your devices say to each other is encrypted end to end, so a relay can't read it. It does see their IP addresses, which of them are online, which talk to each other, and how much they send.
- **Public time servers** at Cloudflare and Google keep your devices' clocks in step while they are linked.
- The [phone apps](/docs/phones/) connect to your environments to get your conversations and files.

**Phone notifications**, once you set them up, go from your environment through a WaifuCave service to Apple or Google, and on to your phone. They need a WaifuCave account on that environment. The text is encrypted for your phone, so none of the three can read it. The service sees your account, which app, your phone's push address and when something was sent. [Phone notifications](/docs/phone-notifications/) has the rest.

If you signed in to an account at WaifuCave, **Delete account** in Settings, or `moss account delete` in a terminal, deletes it for good: your sign-in, your devices' list with their names and keys and a mark of the sign-in each one used, your phones' push addresses, your environments' webhook keys and the webhooks waiting for them, and what MOSS Cloud counted for you. Your other environments and phones sign out the next time they reach WaifuCave. Your conversations, bots, memory, settings and files, and your providers' keys, stay on your environment.

## Maps

A bot can answer with a map. It has no streets until you press **Show streets**: then the map's pieces come from OpenStreetMap, which sees your IP address and which area you look at.

## Webhook routines

> WaifuCave's forwarder, which brings these calls to you, isn't running yet.

A routine that starts when a service calls its webhook gets that call through a WaifuCave forwarder by default. The forwarder receives the call over an encrypted connection, seals it at once so only your environments can open it, and holds it until one of them takes it, for at most 7 days. While it seals the call, the forwarder sees it.

## Downloads you OK

Some things are downloaded only after you say yes on a card, and come from where the card says: the adapters Claude Code and Codex need, from npm, checked against fingerprints their plugins name; a plugin from npm or from an address you gave. The editors for documents, slides and films come with MOSS and are not downloaded.

## Plugins

A plugin's card says which hosts its code may reach, and a tool that can reach any public website says so on its card. What a plugin sends there is up to the plugin: install the ones you trust. [Plugins](/docs/plugins/) has more.

MOSS Editor (the VS Code panel) fetches the Open VSX gallery and Open VSX's list of blocked extensions; it sends no telemetry.

If you see MOSS connect anywhere this page doesn't name, please tell us through the [security policy](https://github.com/waifucave/moss/blob/main/SECURITY.md).
