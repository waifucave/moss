---
title: Reading web pages
description: Give a bot one or more addresses, ask a question about the pages or save a picture or video.
---

> **Not released yet.** This page describes the apps in development.

Paste the addresses into your conversation. The **Web search and fetch** plugin runs on your environment. Its `WebFetch` tool saves each page as a separate Markdown file for the bot to read. If one address fails, the others can still work.

## Ask about a page

- **One page.** Paste the address and ask *“What is the deadline for applications?”*
- **Several pages, one question.** Paste both addresses and ask *“Which of these venues allows cancellations on the day?”* The reader gets one question across the pages that loaded.
- **Different questions.** Paste several addresses together and give each its own question. Try *“For the first page, find the booking deadline. For the second, check the refund policy.”* You can also add a shared question about all the pages.

The question is optional. Ask *“Save these pages and attach them”* if you just want the [files](/docs/reply-files/). If the reader model is unavailable, the bot can still read the saved documents.

## Pictures and video

Pictures in a page stay as links. To save one, give the bot the picture’s own address. For a supported video page, ask for the video file or for the document alone. Saving a video does not analyse what happens in it.

For a public X post, the saved document can include the addresses of its pictures. Ask the bot to fetch those addresses to save the images. For a WeChat Channels post, MOSS can save the available post text alongside the video. The site may require a sign-in.

For details about site sign-ins and what goes to a model, see [What leaves your environment](/docs/privacy/).
