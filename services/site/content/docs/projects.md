---
title: Projects in MOSS Code
description: Give a main agent a job, follow the member sessions it starts and finish the project without losing the conversations.
---

> **Not released yet.** This page describes the apps in development.

On macOS, Windows and Linux, a project brings several coding sessions together under one main agent. This agent leads the work. It assigns tasks, follows up with the same members and reports back to you. A folder is where a session works. You can start a session in a folder without creating a project.

## Start a project

1. In the sidebar, choose **Projects**, then **New project**. On the page that starts a session, **+** has **Make it a project**.
2. Give it a name and, if you like, say what you want to work on. Choose the main agent, its model and the folder it works in. You can add folders for its sessions, also on your other environments.
3. Choose **Create project**. In its conversation, tell the main agent what you want done. For example, *“Have one member fix the export and another check the saved file. Report what changed and what still fails.”*

The form explains how each kind of lead delegates.

- **MOSS Code’s built-in agent** — “MOSS limits built-in tools to coordination and checks. Plugins stay available.”
- **Other main agents** — “This agent keeps its own tools and delegates by instruction.”

The lead is told to delegate the work and never merge changes itself. If you request a merge, it assigns that job to a member.

## Follow the work

Open the project from the sidebar or the **Projects** page. The **Sessions** panel beside its conversation shows the members and their states. Select one to read its conversation or send a message. Choose the project name above the conversation to go back.

Each member reports to the lead after a turn. If a member fails or stops, the lead gets the outcome and is asked to tell you which member needs attention. If the lead tries to message a member on an offline environment, it learns that the message wasn’t delivered. If you see **Approval needed**, open that member and review the card yourself. The lead gets a notice naming the member. Only you can answer the card.

Ask the lead to follow up with a member by name. A stopped member can resume its saved conversation.

## Finish a project

Wait for the lead to finish its turn or stop it first. In the menu beside the project’s name, choose **Finish project**, then confirm. The environment its main agent runs on has to be on. The lead stops coordinating. Members continue independently and you keep all the conversations. Finishing does not merge any files.
