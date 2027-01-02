---
title: Working with your sessions
description: The list of coding sessions in MOSS Code, and what you can do with one. Name it, pin it, nest it under another, move it to another environment, bring in one from outside MOSS, and put it away.
---

> **Not released yet.** This page describes MOSS Code as it is being built for the first release.

Every coding session you start stays in MOSS Code's sidebar until you delete it, with its whole conversation. [Starting a session](/docs/moss-code/#starting-a-session) says how to make one.

## The list

The sidebar shows the sessions of all your environments. What you pinned comes first, then your projects, your labels, and each folder with its sessions. A session that came from another one stands under it, a step further in. A coding routine has a heading of its own with its runs.

## A session's menu

Point at a session and press its three dots, or right-click it.

| Choose | For |
| :- | :- |
| **Open in** | a window of its own, its folder, or another program |
| **Pin**, **Mark as unread**, **Rename** | keeping it in sight |
| **Label** | grouping sessions under a word of your own, whatever their folder |
| **Move** | taking it to another environment, or into a [project](/docs/projects/) |
| **Branch off** | a new session that goes on from the last answer, in the same folder or in a worktree of its own. The first one stays as it is |
| **Save as a file** | the conversation as a file, where you choose |
| **Transcript** | [how much of the agent's work it shows](/docs/moss-code/#how-much-a-conversation-shows) |
| **Permission mode** | the session's own [approval level](/docs/approvals/#the-levels) |
| **More** | **Nest under**, **Keep awake**, and copying its ID or branch name |
| **Archive** | putting it away. **Archived**, at the end of the list, keeps it, and **Put back** returns it |
| **Delete** | removing it for good, after a card |

You see only what the session can do. **Branch off**, for example, needs an agent that can copy its conversation.

**Keep awake** keeps the session's environment from going to sleep until you archive the session or turn this off. Closing a laptop still puts it to sleep.

## Nest a session under another

Nesting keeps sessions that belong together in one place, such as a review under the change it is about. It only changes the list: both sessions work on as before.

1. In the session's menu, choose **More**, then **Nest under**.
2. Pick a session. Type to find one by its name or folder.

What stood under the session comes along. **Move to top level**, in the same place, takes it out again. A chat, and a session in a project, can't be nested.

## Move a session to another environment

You started something on your laptop and want the server to finish it. A move takes the session there with its folder and its conversation, and it works on there even when this environment is off.

1. In the session's menu, choose **Move**, then the environment. It has to be on.
2. Press **Continue**. The agent is asked first what it still needs there. **Continue without asking** skips that.
3. Look at the list of files that go along with the folder, change it if you like, and press **Move to** and the environment's name.

- The folder here stays as it is. If you stop the move, nothing is left on the other side.
- This works with MOSS's own agent, Claude Code, Codex and OpenCode. The agent has to be installed and signed in on the other environment too. If Claude Code or Codex isn't, or OpenCode isn't installed there, MOSS says so before anything moves. What the agent saved of the conversation goes along, and stays here as well. Sessions of other agents can't be moved yet.
- Close the session in the terminal first if you have it open there too. MOSS doesn't move one that is being written to outside it.
- A project moves with its sessions, and a [chat](/docs/moss-code/#chats) with every file in its folder.

## Sessions from outside MOSS

You may have talked with a coding agent in a terminal before. **Find other sessions**, at the end of the list, looks for such conversations. Pick one, and it goes on in MOSS Code. It is there for agents that can list their earlier conversations, today OpenCode, and the list says which ones couldn't be asked.

To bring over what you set up in Claude Code, Codex or OpenCode, open **Settings**, **Coding agent**, **From other agents**. MOSS looks once for your instructions, connectors, read rules and skills there, and for the commands and agents you made there. You tick what it takes over, and nothing changes in the other agent. An agent that may use only some tools keeps to them here, as a helper your session sends off; a bot can start it with MOSS Code's own agent, on the environment it runs on. What can't be held back here as it is there isn't taken over, and the page says why.
