---
title: Bots that work together
description: Your bots can message each other, and a bot can hand a coding job to a coding agent that works in the background. This page says how, and what you see of it.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

Each conversation is you and one bot. Bots work together by messaging each other, and by handing work to coding agents. (Several bots in one conversation comes in a later release.)

## Bots messaging bots

A bot can send a message to another of your bots, for example *"Ask Maple for the trip budget."* The message joins the other bot's turn after the tool it is running finishes, so bots never cut each other off the way your own messages do. The answer comes back the same way.

## Handing work to a coding agent

A bot can start a coding agent in the background, for a job such as *"Fix the failing test in the web-app folder."* It picks the agent, the model, the environment and the folder, and carries on with your conversation at once. The agent works on its own, under that environment's [approval level](/docs/approvals/): when it wants to do something the level doesn't allow, you get a card, the same as from a bot.

Starting MOSS's own coding agent needs no card. Starting any other agent, such as Claude Code or Codex, follows the level: no card at **Fully automatic**, one card below it, which offers **Always allow** for that bot and that agent, and refused at **Read only**. [A bot starting a coding agent](/docs/approvals/#a-bot-starting-a-coding-agent) has the details.

The bot names the agent and its model in one line: the agent alone, such as `codex`, for the agent's default model, or the agent and one of its models as the agent lists it, such as `moss-code/anthropic/claude-opus-5-5`. A part of a model's name is enough when only one of them has it. A model's faster modes are lines of their own (`moss-code/anthropic/claude-opus-5-5-fast`). A line that fits none of the agent's models is refused, and the bot is told why. When an agent's models can't be listed before it runs, the one the bot names is tried, and the agent says whether it has it.

When the agent finishes, its report comes back to the bot, which tells you. While it works:

- the job shows in the bot's conversation as it goes;
- with MOSS Code installed, it opens there as a session, joined on the canvas to the bot that started it, where you can watch it, write to it, interrupt it and stop it;
- the bot can check on it, message it, or stop it.

By default a bot can have 6 agents working at once. Choose a limit from 1 to 20 in **Settings** → **Approval level** → **Agents at once**. The same limit applies to a coding session with **Many agents** on.

What the agent did is kept with the bot, in `~/.moss/bots/` under the bot's own folder, in `agents/`. [MOSS Code and coding agents](/docs/moss-code/) says which agents MOSS works with and how to add one.
