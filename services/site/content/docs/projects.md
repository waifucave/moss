---
title: Projects in MOSS Code
description: Give a main agent a job, follow the member sessions it starts and finish the project without losing the conversations.
---

> **Not released yet.** This page describes the apps in development.

A project is for work with many parts. You talk to one main agent. It gives each part to a coding session of its own, called a member, follows up with it and reports back to you. For one task in one folder you don't need a project: [start a session](/docs/moss-code/#starting-a-session). Projects work on macOS, Windows and Linux, and you can create and follow them in MOSS Code on iPhone and Android.

## Start a project

1. In the sidebar, choose **Projects**, then **New project**. On the page that starts a session, **+** has **Make it a project**.
2. Give it a name and, if you like, say what you want to work on. Choose the main agent, its model and the folder it works in. Under **Context** you can add folders for its sessions, including folders on other environments.
3. Choose **Create project**. To give the main agent standing instructions, open the menu beside the project name, choose **Edit project**, fill in **Instructions** and press **Save**.
4. In the conversation, tell the main agent what you want done. For example, *“Have one member fix the export and another check the saved file. Report what changed and what still fails.”*

MOSS Code’s built-in agent uses its built-in tools to assign work and check results. It can still use plugins. Other main agents keep their own tools and receive instructions to delegate.

The lead is told to delegate the work and never merge changes itself. If you request a merge, it assigns that job to a member.

## Follow the work

Open the project from the sidebar or the **Projects** page. The **Sessions** panel beside its conversation shows the members and their states. Select one to read its conversation or send a message. Choose the project name above the conversation to go back.

Each member reports to the lead after a turn. If a member fails or stops, the lead gets the outcome and is asked to tell you which member needs attention. If the lead tries to message a member on an offline environment, it learns that the message wasn’t delivered. If you see **Approval needed**, open that member and review the card yourself. The lead gets a notice naming the member. Only you can answer the card.

Ask the lead to follow up with a member by name. A stopped member can resume its saved conversation. **Tell every session**, the megaphone at the end of the bar above the conversation, sends all of them one message from you.

A session you already have can join: in its menu in the sidebar, choose **Move**, then the project under **Into a project**.

## Finish a project

Wait for the lead to finish its turn or stop it first. In the menu beside the project’s name, choose **Finish project**, then confirm. The environment its main agent runs on has to be on. The lead stops coordinating. Members continue independently and you keep all the conversations. Finishing does not merge any files.
