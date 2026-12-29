---
title: MCP servers, skills and Claude Code plugins
description: Bring the MCP servers, skills, agent files and Claude Code plugins you already have. MOSS wraps each in a small plugin for you. This page says what it does with each, and what it leaves unused.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

In MOSS, everything that adds to your bots and agents comes as a plugin. You don't have to make one by hand for something you already have: add it, and MOSS writes a small plugin around it in its plugins folder. From then on it is a plugin like any other. It asks for your OK before it runs, and you can open the plugin it made and edit it.

## What you can bring

| Bring | How |
| :- | :- |
| **An MCP server's configuration**: an `.mcp.json`, or its `mcpServers` | Paste it in MOSS Code's Plugins page, under **Add**, **An MCP server**. Each server becomes a plugin of its own. |
| **An MCP server's address** | The same place: paste its address. |
| **A skill folder**, a folder with a `SKILL.md` | MOSS Code's Plugins page, **Add**, **From a folder**, as *A skill folder*. |
| **An agent file** | The same, as *An agent file*. |
| **A Claude Code plugin**, a folder with `.claude-plugin/plugin.json` | The same, as *A Claude Code plugin*. |

From a terminal, with MOSS running:

```sh
moss plugin wrap mcp-config ./.mcp.json
moss plugin wrap mcp-url https://mcp.example.com/mcp
moss plugin wrap skill-folder ./my-skill
```

The kinds `agent-file` and `claude-plugin` work the same way, with the file or the folder. Each waits for your OK on its card in the app.

## Signing in to a server

Some servers ask you to sign in. MOSS finds out when it first reaches the server, after your OK, and shows **Sign in** right there; you also find it in Settings, under your keys and sign-ins, and in a session's connectors. The server's own page opens in your browser, and its tools are there once you're done. The sign-in is kept in your system's secret store and renewed for you. When it ends for good, MOSS asks you to sign in again.

A server that gives out a key instead works as before: paste its configuration with the key in its header.

## Work that takes long

A server that speaks the current MCP protocol may take a while over something and say so. The bot or session goes on meanwhile, the work stands in its background tasks with what the server says of it, and you can stop it there. When it ends, the bot or session hears what came of it, also after MOSS was closed in between. If the server needs to know something, its question appears in that conversation.

## Keys stay out of the folder

When MOSS wraps an MCP configuration, it moves every value under `env` and `headers` into your system's secret store and leaves a reference to it in the plugin instead, so the plugin's folder can be shared without its keys.

## What a wrapped server may reach

A wrapped MCP server, or a Claude Code plugin's hook, that runs on your environment may reach any host on the network, and its card says so before you OK it. On a Mac it is fenced away from MOSS's own files, like every plugin. On Windows and Linux it runs as you.

## A Claude Code plugin

MOSS turns a Claude Code plugin's skills and commands into skills, its agents into agent definitions, its MCP servers into MOSS's, its hooks into hooks and its settings into the plugin's settings. Parts MOSS has no place for yet, such as output styles, language servers and mods, stay in the folder unused, and the card that asks for your OK names them.

## Servers and skills in a folder

MOSS leaves a folder’s `.mcp.json` and local skills in place, and its bots and its own coding agent don’t load them. To use one, add it as a plugin, as above.
