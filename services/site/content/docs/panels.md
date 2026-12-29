---
title: Panels
description: The panels beside a session in MOSS Code. Terminal, changes, files and browser, side chats, outputs and background tasks, another environment's screen, editors, and an iOS Simulator on an Apple silicon Mac.
---

> **Not released yet.** This page describes MOSS Code as it is being built for the first release.

A session's tab in MOSS Code can have panels beside its conversation, each a tab in one row. Press **+** in that row to open one. Panels that show files work in the session's own folder, on the environment that holds it.

| Panel | What it shows |
| :- | :- |
| **Terminal** | A terminal in the session's folder, on its environment. |
| **Changes** | What the session changed: each file against the version it started from, side by side or in one column. |
| **Files** | The session's folder as a tree you can filter, and the file that's open. |
| **Browser** | The MOSS Browser: tabs, back, forward and reload, an address bar, and the page itself, the same browser your bots use. |
| **Side chat** | [A question beside the session](/docs/moss-code/#side-chats), while its agent works on. |
| **Outputs** | The files the session made and showed you. |
| **Background tasks** | Commands and agents that go on while you talk, each with a way to stop it. |
| **Screen** | [Another of your environments' screens](/docs/side-panel/#another-environment-s-screen), to watch or work on. |

**File previews.** Select a file in **Files** to see its preview where available. To edit a Word, Excel or PowerPoint file, see [Documents, Sheets and Slides](/docs/office/). Open several documents to keep each in its own tab, named after the file.

**Editors.** MOSS brings more editors as panels: **MOSS Editor** for code, **Vector**, **PDF**, **Design**, **Photo** and **Photo library** for pictures and documents, **Video** and **Motion** for films, **Mochi Maker** for characters that move, and **3D**. They all come with MOSS. Your agent can work in most of them with you, and you see each change.

**Your agent opens panels too.** It can show you a file or a page, or a terminal with a command in it. A sign on the panel's button says that something new is there.

## Whiteboard and Data page

On the desktop, choose **Whiteboard** or **Data page** under **Make something new** in the Library. To work alongside your agent, open the editor from **+** in a session's panel. Look under **More** if the list is folded.

**Whiteboard** keeps notes, drawings, text and pictures on one surface. Choose **Arrow** and click two shapes to connect them. Move a shape and the arrow follows. Ask your agent to draw a flow, then double-click a step to change its label. **Undo** takes back your edit, then the agent's. Click the zoom percentage to fit the board again. **Save** keeps an editable `.whiteboard` file. Open the menu by its name to export a PNG or SVG.

**Data page** opens a CSV, a JSON table or a standalone SQLite database. You can also paste a table. Ask “How many copies per title?” and pick the columns to group and total. Switch between bars and a line, click a heading to sort, or use **Search** and **Filter**. The figures and chart follow the rows that match.

**Save** keeps the rows and your choices in a separate `.datapage` file. The source stays unchanged. Reopen the page offline to see the saved rows. **Refresh source** reads the file again. If you used the system file picker, choose that file again after reopening. For a live SQLite database, use an exported snapshot.

Your bots in MOSS can also make and change these files without a window. Their tools are under **Whiteboard and data page** in **Plugins**. The editor panels open in MOSS Code.

## Device preview on Mac

On an Apple silicon Mac, the MOSS Code installer includes the simulator helper. You also need Xcode and an iOS Simulator. If the device list is empty, install an iOS runtime in Xcode’s **Settings** → **Components** and add a simulator in **Devices and Simulators**.

1. In a coding session, press **+** in the panel tab row and choose **Device preview**.
2. Choose a simulator under **Device**. If it’s off, press **Start this device**. If the picture stops, press **Show the screen** to reconnect.
3. Click to tap, drag to swipe, or click the screen and type.

Agents can use a simulator too, with the panel open or closed: they read its screen as text, tap things by name, type, swipe, press Home, turn it and install the app you are building. Just ask, for example "open the app in a simulator and check that the sign-in works". The panel marks where an agent taps.

If the helper is missing, choose **Get the tool**. If the download fails, choose **Try again**. Device preview is unavailable on Windows and Linux.

## A small window above other apps

While a panel shows a page in **Browser** or another environment in **Screen**, press **Show in a small window above other apps** at the end of the panel's tab row. The live picture gets a small window of its own that stays above your other apps while you work in them.

- Drag it anywhere. Drag its bottom right corner to make it larger.
- Press the picture to go back to that tab in MOSS Code. Press the cross to close it.
- An amber dot means the session waits for you. Press it to go there and answer.

There is one small window at a time, and it closes by itself when the page or screen ends. You only watch in it: it takes no clicks or typing for the page. On Linux it needs an X11 desktop, since Wayland keeps no window above the others.

Every panel is a plugin that MOSS ships, and a plugin can add a panel of its own. [Plugins](/docs/plugins/) says how plugins are added.
