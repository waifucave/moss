---
title: The canvas
description: MOSS Code's start page is a canvas of all your sessions, each a block, joined by lines to the sessions they start and talk to. This page covers what a block says, starting a session from it, and writing to one without leaving it.
---

> **Not released yet.** This page describes MOSS Code as it is being built for the first release.

MOSS Code's start page is a canvas of your sessions. Each session is a block, and lines join a session to the ones it started and the ones it talks to.

{{picture moss-code-canvas "MOSS Code's start page: every session a block with its title, its model and what it is doing. The running ones are lit, and the bot MOSS is joined by a line to the session it started. On a wide screen one more waits on a background job and one needs an answer." "Sessions on MOSS's own coding agent, and the bot that started one of them."}}

A [project](/docs/projects/) links its main agent to the member sessions it starts. Open the project tab to see each member’s state.

## A block

Each block shows the agent's mark, the session's title, its model and effort, and one line saying where it stands, followed by its environment:

| Line | Means |
| :- | :- |
| **Running** | working now: the block is lit |
| **Starting** | the agent is starting up |
| **Waiting** | its turn is over, but background jobs it started still run; the block's edge is dashed |
| **Needs you** | a card or a question is waiting for you |
| **Idle** | done, waiting for your next message |
| **Idle · the last turn failed** | its last turn ended in an error |
| **Stopped**, **Failed** | the session was stopped, or an error ended it |
| **Needs sign-in**, **Crashed**, **Stalled** | why its agent stopped working |

A helper an agent started (a subagent) hangs from its block by a line. A block also counts the sessions it started.

When a bot in MOSS starts a coding session, the bot gets a block of its own, with its face and what it is doing, joined to each session it started. Pressing it offers **Open in MOSS**.

The bar at the top counts your sessions and leads to your [projects](/docs/projects/). Ended ones are off the canvas; the bar says how many there are, and a press shows them. **Drag** a block to put it where you like: it stays there.

## Starting a session

Press **+** at the right end of the bar. Pick the **Agent**, its **Model and effort** and the **Folder** it works in, each already set to what you used last, then press **Create session**. An agent that isn't installed on this environment is marked *not installed*.

**New session** in the sidebar opens a page where you write the first message right away: [Starting a session](/docs/moss-code/#starting-a-session).

## Writing to a session from the canvas

Press a block to write to it without leaving the canvas: type in *Message this session…* and press **Send**. **Open tab** opens the session in its own tab. The first tab at the top, **Start page**, brings you back, with that session in the middle.

[MOSS Code and coding agents](/docs/moss-code/) has more on agents, sessions and how sessions message each other.
