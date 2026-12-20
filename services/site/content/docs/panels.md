---
title: Panels
description: Beside a coding session's conversation, MOSS Code has panels for its terminal, its changes, its files and its browser. This page says what each one does.
---

> **Not released yet.** This page describes MOSS Code as it is being built for the first release.

A session's tab in MOSS Code has a row of panels beside its conversation. Each panel works in the session's own folder, on the environment that holds it.

| Panel | What it shows |
| :- | :- |
| **Terminal** | A terminal in the session's folder, on its environment. |
| **Changes** | What the session changed: each file against the version it started from, side by side or in one column. |
| **Files** | The session's folder as a tree you can filter, and the file that's open. |
| **Browser** | The MOSS Browser: tabs, back, forward and reload, an address bar, and the page itself, the same browser your bots use. |

**Pictures, Office documents and PDFs in Files.** Opening a picture, a PDF, or an Office or OpenDocument file (`.docx`, `.xlsx`, `.pptx`, `.doc`, `.xls`, `.ppt`, `.odt`, `.ods`, `.odp`) never reads it as text. The panel hands it to a preview, which a plugin draws by filling the `file.preview` spot for that type. With no such plugin installed, the panel says *No preview for* and the file's type *here.* MOSS Code doesn't ship a preview for these yet. The panels that edit Word, Excel and PowerPoint files are on [Documents, Sheets and Slides](/docs/office/).

Every panel is a plugin that MOSS ships, and a plugin can add a panel of its own. [Plugins](/docs/plugins/) says how plugins are added.
