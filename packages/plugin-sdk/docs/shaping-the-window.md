# Moving around MOSS Code's window from your plugin

A plugin draws its own parts, in its own frames, and calls the plugin API to make the window do things. The app never
draws a plugin's styles for it, and no plugin script runs in the shell's document.

MOSS Code's window shows sessions. It has no bot's tab, so what a bot's plugin once shaped there (the top bar, the
panels' container, a layout, the `chrome.*` parts) is retired; `changing-one-thing.md` lists each with what to use
instead.

## The calls that work

They are `PluginApi.shell`, called from a component, and need `shell.control` in your manifest's `capabilities`.

| Call | What it does |
|---|---|
| `shell.go({ session: id })` | shows that session's tab |
| `shell.go({ page: "start" })` | shows the start page |
| `shell.openPanel(key)` | opens a panel your plugin adds, named by its bare key |
| `shell.closePanel(key)` / `shell.togglePanel(key)` | closes it, or whichever the other |

Each counts only inside the user's own key press or click in the calling frame, one call per gesture; any other is
refused and does nothing. A panel you may name is one of your own `panel` entries: never a stock one (`session`,
`terminal`, `diff`, `files`, `browser`, `agent`), and never another plugin's.

```json
"client": { "entry": "client/index.tsx" },
"capabilities": ["shell.control"],
"contributes": { "ui": [
  { "spot": "panel", "key": "dice", "id": "dice", "component": "DicePanel", "title": "Dice" },
  { "spot": "composer.action", "key": "dice", "id": "dice-button", "component": "DiceButton", "title": "Dice" }
] }
```

```tsx
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";

export function DiceButton() {
  const api = usePluginApi();
  return <button onClick={() => void api.shell?.togglePanel?.("dice")}>Dice</button>;
}
```

## The calls that are refused

The other `shell.*` calls answer only while one of the plugin's own bots shows its tab, and the window has no such tab:
`state`, `watch`, `apps`, `account`, `toggleSidebar`, `setSidebar`, `openBotEditor`, `openSettings`, `dragWindow`,
`provide`, `go` to any other place, and a stock panel. Don't build on them.

For other reads, use the calls made for them, such as `bots.list` and `bots.watch` (`bots.read`).

## Bot materials

Pass the complete `bot.records` face to `BotFace` or `FaceCanvas`, including `face.material`. Omitting it keeps the original Flat look. Use `face={{ ...face, material: "glow" }}` to preview the icon’s inner shading. The canvas ticker’s `mount` also accepts `material`.
