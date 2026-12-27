---
title: Plugins
description: What a plugin is, the card that asks for your OK before one runs, adding one in either app or from a terminal, the two settings every tool has, and turning a plugin off, updating it and removing it.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

A plugin is a folder of files with a `moss.json` that says what it brings. Model providers, tools, voices, coding agents, routine triggers and MCP servers all come as plugins, and so does most of MOSS Code's window, down to its canvas and its panels. Many come with MOSS; you can add more. To let your bots work with Notion, Google, Slack or your Mac's Calendar, see [Connecting your apps](/docs/connectors/).

The two apps take a plugin differently. In MOSS, a plugin's tools, models and voices work right away, and parts that draw on your screen run in the background with no window of their own. MOSS's own window doesn't change. In MOSS Code, plugins can also restyle the window and add parts to it.

## Nothing runs before your OK

When a plugin arrives, by any of the ways below, a card says what it is and what it may do, and nothing of it runs until you answer. A plugin with code says so plainly: its card says it runs code on your environments, and which hosts its code may reach. On Windows and Linux the card also says that this code could read MOSS's logins and approve its own cards, because there a plugin's code runs as you. A new version that changes a plugin's code asks again.

Plugins are trusted code: install the ones you trust, and read the card before you say OK. On a Mac, MOSS fences each plugin's processes to its own folder and data.

## Adding a plugin

**In MOSS**, press the person button (**You**) at the foot of the strip of bots, then **Plugins**. Under **Add a plugin**, paste a link (`https://…`, or `npm:` and a package's name) and press **Add**, or press **From a folder…** or **From a file…**. Then look for its card.

{{picture moss-plugins "MOSS's Plugins page: a field to add a plugin from a link, a folder or a file, which runs only after you OK its card; what the two settings of a tool mean; then the MOSS Browser plugin's tools, Click, Fill, Open and Read, each with two settings: whether bots get it (Off, On demand, Always on) and what happens when a bot uses it (Always allow, Ask, Always block)." "MOSS's Plugins page, with the browser's tools."}}

**In MOSS Code**, press **Plugins** in the sidebar. Your plugins stand first, and **Popular plugins** has services to [connect](/docs/connectors/) with one press. For anything else press **Add** and pick where it comes from:

- **From a folder**: a MOSS plugin, a Claude Code plugin, a skill folder or an agent file. MOSS copies the folder into its plugins folder and leaves the original as it is. Unzip a `.zip` first.
- **From npm**: a package's name, and a version if you want one. Its files are checked against npm's own record.
- **An MCP server**: paste a configuration (an `.mcp.json`, or its `mcpServers`) or a server's address. Each server becomes a plugin of its own, and keys in the configuration go into your system's secret store.
- **From an index**: search the plugin indexes you added (**…**, then **Indexes**).
- **Make one**: the folder of a plugin you are writing. MOSS loads it again each time you save.

**From a terminal**, with MOSS running:

```sh
moss plugin install ./hello-tool
moss plugin list
```

`install` takes a folder, `npm:` and a package's name, or a plugin's id from one of your indexes. The plugin still waits for your OK on its card in the app.

Installed plugins live in `~/.moss/plugins/`, one folder each. To write one of your own, see [Write your first plugin](/docs/first-plugin/).

## Each tool, two settings

Every tool a plugin gives your bots has two settings of its own: on MOSS's Plugins page, and in **Settings**, **Tools** in both apps. They cover coding agents too.

| Setting | Choices |
| :- | :- |
| **Bots get it** | **Off** hides the tool. **On demand** lets a bot look it up when it needs it. **Always on** puts it in every turn. The plugin's own choice is marked *default*. |
| **When a bot uses it** | **Always allow** runs it. **Ask** follows your [approval level](/docs/approvals/). **Always block** refuses every use while the tool stays in sight. |

For a [connected service](/docs/connectors/#what-a-bot-may-do-with-it), a tool that only reads starts at **Always allow**, and one that can change things at **Ask**, which there means a card each time below **Fully automatic**.

*On demand* keeps a plugin with many tools from filling a bot's context: the bot finds the tool when a job calls for it.

## Tool type

With the first choice, the default, the bot or agent calls each tool directly. With **Script tool** it can combine several calls in a few lines of JavaScript.

On macOS, Windows and Linux, choose **Tool type** in the place that matches the work.

- **One bot** — In MOSS, open that bot’s settings and choose **Model**.
- **Coding sessions** — In MOSS Code, open **Settings** → **Tool type**.

The choice takes effect on the next turn. You can change one bot without changing the others or your coding sessions.

## A plugin on another of your environments

A bot's tools come from the plugins installed on the environment it runs on, and they stay the same when it [attaches](/docs/computers/) to another environment: those plugins keep answering from this environment. A plugin installed only on another environment is reached differently. After the bot has attached to that environment once, the tool search finds its tools, with their description and input, and the bot runs one with `run_tool`. This works for a plugin this environment has never installed: nothing of it is installed, loaded or run here. The tool runs on that environment, and its settings there apply: **Always block** on that environment refuses it, **Always allow** runs it there with no card, and **Ask** follows that environment's approval level. Only an environment you paired, that still is, and that runs MOSS lists its plugins this way; a phone never does. Cards, the conversation and plugins' hooks show the tool itself, not `run_tool`. A picture the tool returns, such as a screenshot, reaches the bot as a picture. The environments a bot has attached to are remembered with the conversation, so this keeps working after MOSS restarts.

## Turning one off, updating, removing

In MOSS Code, press a plugin on the **Plugins** page to see what it may do, the tools it gives your bots, its settings, its sign-ins and its log, with these buttons:

- **Turn off** and **Turn on**. In both apps, **Settings**, **Plugins** has the same switch beside each plugin. From a terminal it goes by the plugin's id: `moss plugin disable moss/web`, for example, turns off web search and fetch.
- **Restart**, while it runs.
- **Remove…**, or **Remove and delete its data…**. Both ask you on a card first.

**Updates.** A plugin from npm or from an index may have a newer version. MOSS Code's **Plugins** page offers it under **…**, then **Updates**, and never applies one on its own: **Check now** looks, **Apply** takes one, and **Hold back** keeps a plugin at its version until you let it update.
