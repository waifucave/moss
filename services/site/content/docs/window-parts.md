---
title: Themes and window parts
description: Restyling MOSS Code's window with a theme; restyling, hiding, replacing or adding one part of it with a plugin; and how a part talks to its host half and loads big downloads.
---

> **Not released yet.** This page describes MOSS as it is being built for the first release.

MOSS Code's window is made of parts, and each part fills a named **spot**. A plugin can restyle the whole window with a theme, or change one part: dress it, hide it, put its own in its place, or add one beside the others. You never copy a page to change one thing.

## Themes

A theme is a plugin with a `themes` entry and a theme file. `moss plugin new theme my-theme` writes one:

```json
{
  "theme": 1,
  "name": "My theme",
  "appearance": "both",
  "tokens": {
    "color.canvas": "#F4F6F2",
    "color.surface": "#FFFFFF",
    "color.text": "#1E2420"
  },
  "dark": {
    "tokens": {
      "color.canvas": "#151916",
      "color.surface": "#1C211D",
      "color.text": "#E8ECE7"
    }
  }
}
```

- `tokens` are the window's named values, such as its colours. Name any of them; the rest stay as they are. The full list is the SDK's token catalog, [`catalogs/tokens.ts`](https://github.com/waifucave/moss/blob/main/packages/plugin-sdk/src/catalogs/tokens.ts).
- `appearance` is `light`, `dark` or `both`. For `both`, `dark` holds only the values that differ in the dark appearance.
- `css` names a stylesheet in the folder. MOSS cleans it first: no `@import`, and `url()` only for files inside the folder, so no font or picture comes from another site.
- `fonts` names font files in the folder, each with its `family` and, if you like, its `weight` and `style`.
- `icons` swaps the window's icons for pictures in the folder, by icon name.

Install it, then pick it in MOSS Code's Settings, under **Theme**. Light, dark or following the system is a setting of its own.

## One part of the window

Each change is one entry under `contributes`, `ui`. It names a `spot`, a `key` for one cell of a keyed spot, its own `id`, and exactly one of these:

| Field | What it does |
| :- | :- |
| `style` | Dresses what fills the spot, inside the part only, with a theme file: tokens and cleaned CSS. Several styles apply one after another, and none replaces the part. |
| `hide` | `true` shows nothing there. In a list spot, `target` names the entry it hides: `<plugin-id>#<entry-id>`, or `<plugin-id>` for all of that plugin's entries. |
| `component` | Your own React component, from the plugin's `client` entry, in your plugin's own frame. In a list spot it is added beside the others, placed by `order` (lower first; 500 when left out). |
| `web` | A web page in its place: an address (`url`) or a page in the folder (`entry`), with storage of its own (`partition`). |

`when` limits an entry to some systems (`os`), a setting's value, or kinds of session; a window that floats can open while any one of several switches is on (`anySetting`). `moss plugin new ui my-part` writes a plugin to start from, with a section of its own in Settings.

This restyles the composer:

```json
"contributes": {
  "ui": [
    { "spot": "composer", "id": "rounder", "style": "look/composer.json" }
  ]
}
```

And this hides the composer's model button:

```json
"contributes": {
  "ui": [
    { "spot": "composer.action", "key": "model", "id": "no-model-button", "hide": true }
  ]
}
```

## A part and its host half

A `component` is drawn in your plugin's own frame. Its code in the background, the host half, is the same plugin's `host`. They can talk to each other through the plugin SDK.

### A channel

For small notices, `ui.send` is enough. For a conversation, such as a page that sends a document to be saved or a host half that has to ask an open page something, open a channel. The page calls `openChannel` and the host half calls `acceptChannels`, with the same name:

```ts
// The host half: once for each page that opens "doc"; meta is what the page passed.
import { acceptChannels } from "@waifucave/moss-plugin-sdk";
const pages = acceptChannels(api, "doc", (ch, meta) => {
  ch.on(async (msg, bytes, reply) => {
    if ((msg as { type?: string }).type === "save" && bytes) { await store(bytes); await reply?.({ saved: true }); }
  });
  ch.onClose((why) => forget(ch));
});
await pages.opened; // now tell the pages they may open
```

```tsx
// The page
import { openChannel, usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
const ch = await openChannel(usePluginApi(), "doc", { path });
const { msg } = await ch.request({ type: "save" }, docBytes, { timeoutMs: 20_000 });
```

- Messages arrive whole and in order, and none is lost. Each is a JSON value with optional bytes, up to 128 MiB.
- `send` and `request` resolve once the channel has taken the message, so a side that doesn't read holds the other back instead of filling memory.
- A request waits 30 seconds for its answer unless you set `timeoutMs`. It fails with a code: `timeout`, `failed` (the other side's handler threw), `closed`, `aborted`, `unavailable` (nothing accepts that name), `too_large` or `invalid`.
- Set `ch.on` in the accept callback. What a page sends before it is kept, up to 8 MiB, and then the page waits.
- Each open page has a channel of its own. A page that closes, reloads or goes to sleep closes its channel, and every request still waiting on it fails with why. A reloaded page opens a new one.
- A channel uses two of the plugin's 24 open streams, so a plugin can have twelve open at once.

### Unsaved work

A frame that has been away from the screen for a minute goes to sleep: its page is dropped, and built again when it comes back, so whatever the page kept only in memory is lost. While a part holds unsaved work, call `useHoldAwake(true)` and its frame isn't put to sleep. Pass `false`, or unmount the part, and the usual timer applies again. Closing the part still closes it, so save when the person leaves the document too.

While a part holds, MOSS asks before its panel closes, its tab is left, or the app quits or restarts. Pass `useHoldAwake(true, { survivesQuit: true })` when the work is on disk and comes back by itself the next time the panel opens, without the person doing anything: the frame still stays awake, and nothing is asked. Pass `useHoldAwake(true, { kept: true })` when the work isn't saved but a recent copy of it is, which your part offers or brings back the next time it opens: MOSS still asks, and doesn't say the work is lost when the part stops. When the copy has fallen behind the work, pass `{ kept: "older" }`: MOSS then says that the changes are lost.

### A panel's tab title

Each part a `panel` entry fills is a tab in the panel's row, titled with the entry's `title` until the part says what it shows. Call `useTabTitle("Budget.xlsx")` with the document's name (its working name while it is new), and again after a rename, a Save As or another file opened; `undefined` gives the tab the entry's title back. The title is plain text that MOSS draws itself, never markup, at most 256 characters. The tab's icon stays the entry's `icon`. A long name is cut in the middle, so its ending stays readable.

### Big downloads

Files your pages need that are too big for the plugin's folder, such as a web build or a WebAssembly engine, go in the manifest's `downloads` field ([The manifest](/docs/manifest/)): each with its https `url`, the archive's `sha256` and exact `size` (at most 256 MiB), and how to unpack it (`zip`, `tar.gz` or `none`). At most 8 for each system.

- **Nothing is fetched when the plugin is installed.** It is fetched when your plugin first calls `api.downloads.fetch(name)`, from either half. MOSS checks the size and the hash before it unpacks anything, and a download that doesn't match is refused.
- **Your pages load the files** from the address the call resolves with, `/_x/<plugin id>/<name>/`, on your plugin's own origin, read only: scripts, styles, JSON, pictures, fonts, sound, video and WebAssembly, never HTML. A page's `fetch` waits as long as the download takes.
- **`api.downloads.status(name)`** says where it stands: `absent`, `fetching` (with how many bytes so far), `ready` or `failed` (with why). Poll it for a progress bar.
- **The host half can read one file** of a ready download, such as its `index.html`, with `api.downloads.read(name, path)`: up to 4 MiB, inside the download's folder only. Pages can't read that file, since HTML is never served.
- **The OK card names each download**: *It downloads "the editor" (about 14 MB) from github.com when it first needs it, checked against the hash in its manifest.* Adding a download, or changing any field of one, asks for the OK again.

## The spots

| Spot | What fills it |
| :- | :- |
| `app.root` | The whole window: the shell, which holds every other spot. In a window given to one session (a session dragged out of MOSS Code's tab bar), its `session` prop names that session. |
| `bot.head` | What stands at the top of a bot's chat in MOSS, in a circle in the place of its face, such as a character. `size` names the setting that says how large. |
| `app.surface` | Windows of their own that float, such as the message pill. |
| `app.background` | A part with no place in the window, which runs while MOSS is open. |
| `app.tray` | A line in the menu-bar menu. |
| `sidebar` | The sidebar, the same on every tab. |
| `sidebar.app` | Buttons in the sidebar, each opening a page or a panel. |
| `main` | The main area, keyed by page: `agent`, `settings`, `plugins`, `app` and `start`, the start page. |
| `page.bar` | A page's own line and controls on the window's top bar. |
| `panel` | The panels, keyed `session`, `terminal`, `diff`, `files`, `browser`, `agent`, `tasks`, `members` and `project`, each one replaceable. Another key adds a panel of your own, with its own button. |
| `panel.view` | A place inside each panel, keyed by the panel. |
| `settings.section` | A section of Settings. |
| `status` | The status bar. |
| `conversation` | A session's conversation. |
| `conversation.end` | The end of a session's conversation, under the last message. It needs the `sessions.read` capability. |
| `session.corner` | Small controls in a session tab's top corner. |
| `composer` | Where you write a message. Filling or hiding it needs the `conversation.post` capability. |
| `composer.action` | The composer's buttons, keyed `attach`, `model`, `level`, `send` and `stop`. Another key adds a button of your own. |
| `conversation.message` | One message, keyed by its kind. The `approval` cell can't be hidden. |
| `conversation.message.extra` | Something of your own under every message, each in a frame of its own. For a button, use the next spot. |
| `conversation.message.action` | A small button in a message's row of actions, beside copy and speak: a `title`, an `icon`, and a `call` to a handler of your plugin. |
| `tool.result` | A tool's result, keyed by the tool's name. |
| `conversation.end` | A part below the agent’s activity line in an active conversation. It receives `session` and, when available, the agent’s display name in `agent`. It needs `sessions.read`. Render nothing when there’s no activity to show. Give your element `data-closes-round` to take the activity line into one box with it, the line on top. |
| `file.preview` | A file's preview, keyed by its media type: an exact type such as `application/pdf`, or a prefix such as `image/*`. The Files panel sends pictures, PDFs and Office documents here. |
| `file.open` | A way to open a file in a panel of your own, for the file extensions you name. An entry has a `title`, which is the title of one of your plugin's own panels, and `extensions` (lower case, no dot, such as `ai`). The Files panel offers each matching entry as "Open in" and the title: your component draws the button, opens your panel and hands it the file. A file no preview or text view can show gets these as its only way in. |
| `file.view` | A file shown where it is only looked at, such as beside the library's list, for the `extensions` an entry names (lower case, without the dot). It gets the file's bytes, or with `text` set its text, never its path, and needs the `files` capability. |
| `file.edit` | An editor for a file of the person's own outside a session: the library's New. An entry has a `title`, the `extensions` it opens, and in `makes` the one a new file gets. It needs the `files` capability. |
| `island.tab` | Accepted, and shown nowhere: MOSS has no island any more. |
| `pill.target` | Something the Dispatch pill can send a message to. |
