# Changing one thing

You don't copy a page to change one part of it. Each change below is one entry in your plugin's `moss.json` under
`contributes`. Spots and their shapes are in the SDK's catalog (`catalogs/spots.ts`); an entry's `spot` names one, and
`key` names one cell of a keyed spot.

All of this is MOSS Code's window, which shows sessions. MOSS draws its bots in a window of its own that no plugin
changes, so there is no bot's tab to dress: the spots and layouts it had are retired (the end of this page says what
took their place).

## Restyle one part

A `style` entry dresses whatever fills that spot (or that key), inside the part only. The file is a theme file: tokens
and CSS, cleaned like any theme's.

```json
"ui": [
  { "spot": "composer", "id": "rounder", "style": "look/composer.json" }
]
```

`look/composer.json` is `{ "theme": 1, "name": "Rounder composer", "tokens": {}, "css": "look/composer.css" }`. Add
`"key"` to dress one cell of a keyed spot (`"spot": "composer.action", "key": "send"`). A style never replaces the part
and never competes with other entries; several apply one after another.

## Remove one part

A `hide` entry shows nothing where it wins: a single spot, or one key of a keyed spot.

```json
"ui": [
  { "spot": "composer.action", "key": "model", "id": "no-model-button", "hide": true }
]
```

In a list spot (`status`, `sidebar.app`…), a `hide` names the one entry it takes out with
`target`: `<plugin-id>#<entry-id>`, or `<plugin-id>` for every entry that plugin has there.

```json
"ui": [
  { "spot": "status", "id": "no-clock", "hide": true, "target": "acme-tools#clock" }
]
```

The user's own choices win.
Limits:

* A list-spot `hide` without `target` hides nothing (the validator warns).
* A key its spot keeps can't be hidden (`conversation.message` `approval`).
* A spot that needs a capability needs it for a `hide` too: hiding the `composer` takes `conversation.post`, as filling it
  does. The app leaves out an entry whose plugin lacks it.

## Add one button

A `component` on a key of your own in `composer.action` adds a button among the composer's. `order` places it among the
buttons plugins add (lower first; 500 when left out).

```json
"client": { "entry": "client/index.tsx" },
"contributes": { "ui": [
  { "spot": "composer.action", "key": "dice", "id": "dice", "component": "DiceButton", "title": "Roll a die", "order": 100 }
] }
```

Your component runs in your plugin's own frame and gets the spot's props (here, the session).

A small button under messages is a `conversation.message.action` data entry, not a `conversation.message.extra`
component (which costs a frame per message for a plugin MOSS doesn't ship). The conversation draws it in the reply's
icon row; a press calls a handler in your host's `ui` table with `{ session, seq }`, which answers `{ ok: true }` or
`{ note }`.

```json
"host": { "entry": "host/index.ts" },
"contributes": { "ui": [
  { "spot": "conversation.message.action", "id": "save", "title": "Save to notes", "icon": "assets/save.svg", "call": "saveMessage", "on": "assistant" }
] }
```

`on` is `assistant`, `user` or `both`; `when` and `order` work as for any entry.

## Replace one button

A `component` on one key of a keyed spot takes that cell; the rest stay as they are.

```json
"client": { "entry": "client/index.tsx" },
"contributes": { "ui": [
  { "spot": "composer.action", "key": "attach", "id": "my-attach", "component": "MyAttach" }
] }
```

The composer's keys are `attach`, `model`, `level`, `voice`, `send` and `stop`. When two plugins fill the same key,
the usual rules pick one and Settings shows the choice.

## Where a figure shows

MOSS has no avatar of its own, and a bot's manifest names none (`bot.avatar` is retired: ignored with a warning). The
bundled avatar plugin (`moss/character`) shows one figure in a panel of MOSS Code's window beside a session, and one at a
time on the screen: a bot's own character, which the person gives it on the bot's look page in MOSS, or else the plugin's
figure, when he turned that on. A figure is an entry in its point `moss.character.packs`, which any
plugin may fill:

```json
"contributes": {
  "moss.character.packs": [{ "id": "luna", "name": "Luna", "file": "assets/luna.model3.json", "format": "live2d", "states": { "done": { "expression": "warm-smile", "motions": ["nod"] } } }]
}
```

On the screen a figure stands on the lower edge, where a drawing that ends at the waist or the legs ends as it should. One
that is whole, down to the feet, says `"stands": "anywhere"` and may be put anywhere. In a circle (a bot's list, the top of its chat) its face and a little
more is shown, found by the model's eyes; a pack may say where the face is instead: `"face": { "x": 0.5, "y": 0.3, "width": 0.14 }`,
its middle from the drawing's left and top, and its width, as shares of the drawing.

The model's files beside `file` come along, by the kinds the point declares. MOSS draws `vrm` and `live2d`; a renderer
plugin adds a format (an entry in `moss.character.formats`, and a `ui` entry in the avatar plugin's spot
`moss.character.renderer` keyed by it; see `examples/example-pngtuber`). The person picks MOSS Code's figure in the avatar
plugin's own Settings section.

## What is retired

A manifest that still asks for one of these is told so by `moss plugin validate`, with what to use instead
(`catalogs/retired.ts`). The entry is refused; the rest of the plugin runs.

| Gone | Use |
|---|---|
| `bot.header.action` | `composer.action` with a key of your own, or a panel of your own |
| `bot.header`, `bot.side`, `bot.controls` | a panel of your own (`panel` with a key of your own) |
| `bot.tab`, and any `layout` (a bot's `tab/layout.json`, or a patch to one) | the session's spots: `conversation`, `composer`, `composer.action`, `conversation.message.*`, `tool.result` |
| `bar`, `chrome.*` | nothing: the shell draws the window's title bar |
| `bot.editor.section` | `settings.section` |
