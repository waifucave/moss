---
title: Connecting your apps
description: Let your bots and coding agents work with Notion, Linear, Google, Slack, GitHub, your Mac's Calendar and Mail, and many more. This page says how to connect one, which there are, and what they may do with it.
---

> **Not released yet.** This page describes the apps in development. The connections are new: MOSS's own checks go as far as each service's sign-in page.

A connector lets your bots and coding agents work with a service you use: look up a page in Notion, add a task in Todoist, find a time in your calendar. It's a [plugin](/docs/plugins/), and it counts for all your bots and sessions.

## Connect one

- **Ask your bot.** Say *“Connect Notion”*, or just ask for something that needs it. A small card asks *“Connect Notion?”* Press **Connect**, then sign in on the service's own page in your browser. The bot goes on with what you asked.
- **In MOSS Code**, press **Plugins** in the sidebar. **Popular plugins** lists them, with **Connect** beside each. **Show all popular plugins** brings the rest.

A service that isn't in the list can be added by its address: in MOSS Code, **Plugins**, **Add**, **An MCP server**.

## Which there are

**You sign in, and that's all:**

- **Notes and tasks**: Notion, Todoist, TickTick, Any.do, Evernote, Granola, Readwise, Raindrop, Trello, ClickUp, monday.com, Airtable
- **Mail and calendar**: Fastmail, Cal.com
- **Building software**: Linear, Atlassian, GitLab, Sentry, PostHog, Vercel, Netlify, Cloudflare, Railway, AWS, Supabase, Neon, Expo, Replit, Lovable, Base44, Webflow, Hugging Face, Runpod
- **Running a business**: Stripe, RevenueCat, Intercom, Resend
- **Pictures, sound and 3D**: Higgsfield, ElevenLabs, Tripo

Microsoft Learn and Context7, two libraries of documentation, need no sign-in. Some services cost money or want a paid plan of their own; the card says so.

**On a Mac**, your own apps: Apple Calendar, Apple Mail, iMessage, iMessage history, Apple Reminders, Apple Contacts, Apple Notes and Apple Music. macOS asks you once for each. They hold the accounts you added to your Mac, so this is also the short way to Gmail and Google Calendar.

**Set up once**: Google, Slack, GitHub, Canva, Google Cloud, Meta and Render. These let only registered apps in, or want a key, so you make one of your own on their page. That takes a few minutes. The steps are in MOSS under **Settings**, **Plugins**, and in MOSS Code on the **Plugins** page. What you paste there is kept with [your other keys](/docs/privacy/#what-stays-on-your-environment).

**In your browser instead**: WhatsApp, Telegram, Discord, Spotify and Replicate have no connector MOSS could use. A bot can work with those [in your own browser](/docs/approvals/#using-your-apps), if you let it.

## What a bot may do with it

A connector's tools stand in two groups, and you set each group or each tool on its own:

- **Read only** starts at **Always allow**.
- **Can change things** starts at **Ask**: a card each time, unless your [approval level](/docs/approvals/) is **Fully automatic**.

Find them on MOSS's **Plugins** page or in **Settings**, **Tools**, in both apps. To disconnect one, turn it off under **Settings**, **Plugins**, or remove it on MOSS Code's **Plugins** page.

A connector or plugin whose tools run on your devices also has **Runs on**, on the **Plugins** pages and on your phone: **The device in use** follows a bot or session to the device it works on, **The bot’s or session’s own device** keeps it at home, with its memory and accounts.

What a bot looks up or writes goes to that service, under your account there. What it reads goes to [your model provider](/docs/privacy/#your-model-provider) too, like everything else a bot reads.
