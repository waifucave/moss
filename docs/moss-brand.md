# MOSS Code's logo

The logo is the Shards mark: a disc cut into four pieces and joined again, the gaps showing one colour, the seam. It comes from the Shards icon kit. The mark SVGs live in `assets/brand/moss-code/mark/`; the app-icon SVGs live beside them in `app-icon/`, and MOSS's own masters in `assets/brand/moss/`.

| Colour | Hex |
| --- | --- |
| Accent, the seam | `#E5A72E` |
| Night | `#161A33` |
| Paper | `#F6F4EE` |
| Ink | `#1B1D2B` |

The mark is recut for small sizes (the gaps widen, and below 32 px it drops to three pieces). `mark/small/shards-mark-<16|24|40|64>-*.svg` are those cuts; `scripts/brand-icons.ts` picks the cut by the pixel width it draws.

## The app icons

An app-icon master may use gradients: the shaded icons of 2026-12-19 won over the plain-shapes rule, which keeps holding for the marks (tray templates, tinted layers, the in-app mark). MOSS Code's icon is the faceted gold gem on its dark tile (`assets/brand/moss-code/app-icon/app-icon.svg`; paper and rounded copies beside it). MOSS's icon is the gold ball with two upright eyes and one diagonal cut on its paper tile (`assets/brand/moss/app-icon.svg`): white eyes in the light appearance, ink eyes on the dark tile (`app-icon-dark.svg`); `app-icon-small.svg` is the light drawing with larger eyes, for 32 px and below. The tray and menu-bar templates are the Shards mark, not the app icon, and are unchanged.

## Where each file goes

| Use | Source | Output |
| --- | --- | --- |
| App icons, desktop and phone, both apps | `assets/brand/moss/app-icon*.svg`, `assets/brand/moss-code/app-icon/*.svg` | `apps/moss/build/` and `apps/desktop/build/` (`.icns`, `.ico`, the Linux PNG set), `apps/desktop/resources/icons/dev-*.png`, `apps/moss/build/dev-*.png`, the iPhone appiconsets (light, dark, tinted), the Android adaptive icons, and `services/web/src/icons/` (the web companion's set), all by `scripts/make-app-icons.py` |
| Menu bar, macOS | `mark/small/*-black.svg` | `trayTemplate.png` (18 pt) and `tray16Template.png` (16 pt), each with its `@2x`: template images, which macOS tints for the bar |
| Tray, Windows and Linux | `mark/small/*-white.svg` on a dark taskbar, `*-black.svg` on a light one | `tray-on-dark.png`, `tray-on-light.png`, each with its `@2x`; swapped when the theme changes |
| In-app brand mark (sidebar, conversation, plugin index) | `mark/shards-mark-white.svg` (the single-colour cut) | the shared `MossBrandMark` component draws its path in `currentColor`. It wears `plugin.moss.mark`: Night on light themes, Paper on dark ones |
| OpenSky's logo: MOSS Screen's icon on a Mac, the plugin's picture, a bot's Screen page on the phones, OpenSky for Chrome and Edge | `assets/brand/opensky/drawing.mjs`, OpenSky's own file kept byte for byte | `assets/brand/opensky/helper.icns`, `plugins/moss/plugins/opensky*/assets/icon.png`, the phones' `opensky.png` (AgentMarks.xcassets, `drawable-nodpi`), `extensions/winter-for-chrome/assets/icons/` and `store/logo-300.png`, all by `scripts/opensky-logo.ts` (`--check` and `scripts/opensky-logo.test.ts` hold them to it). A tool's line, a menu and a tab keep the plain `computer-use` sign |
| Web companion header | `mark/shards-mark-on-light.svg`, `shards-mark-on-dark.svg` | `mark-light.svg` on a light page, `mark-dark.svg` on a dark one |

## Rebuilding

Never edit an output by hand. To change an icon:

1. Replace the SVG masters.
2. Run `python3 scripts/make-app-icons.py`, then `bun scripts/brand-icons.ts` (it redraws the tray marks and records every file's SHA-256 in `assets/brand/moss-code/outputs.json`; `scripts/make-app-icons.py` must run first, as it draws the app-icon files the record hashes).
3. Commit the sources, the outputs and `outputs.json` together.

`scripts/brand-icons.ts` draws with `@resvg/resvg-js` at exactly the locked version, so nothing depends on the machine it runs on. `--check` writes nothing and fails if any drawn output differs; `--preview <png>` draws a contact sheet. `scripts/brand-icons.test.ts` checks the committed files against `outputs.json`, on every OS.

`docs/brand.md` is the MOSS look standard. `assets/brand/lockup-on-light.svg` and `lockup-on-dark.svg` are the README's logo: MOSS's ball without its tile, and the name set in Inter Bold (SIL Open Font License), which stands close to the system fonts the apps use, as outlines. The `scale-burst*.svg` files beside them belong to the predecessor app.

## Control icons

The desktop and phone apps use the original MOSS drawings in [icons.json](../packages/plugin-sdk/src/ui/icons/icons.json). Each drawing uses a 24-unit square with round ends and joins. Balance a new drawing by changing its contour and the space between lines. Keep the same pen in both appearances.

To change line weight across the kit, edit only the top-level `stroke` in that file and run `scripts/pinned-bun scripts/ui-icons.ts`. The generator updates both theme defaults, the SDK catalog, both phone catalogs and the static plugin and notification icons. The desktop vectors, tray menu, editor fonts and Craft canvas builds read the same value. Rebuild the affected apps and editors to pick it up. Existing installed editor packages keep the drawings compiled into them.

- In a React part, import `MossIcon` from `@waifucave/moss-plugin-sdk/ui` and use `<MossIcon name="tools" size={16} />`. The control supplies the accessible name, touch area and foreground colour. A plain DOM control can use `iconElement` from `@waifucave/moss-plugin-sdk/ui/icon-element`.
- On iPhone, use `MossGlyph(.tools)` or a menu label such as `Label("Tools", moss: .tools)`. On Android use `MossIcon.Tools.vector` with the native `Icon` control.
- Use `sidebar` for the drawer, `list` for a list and `browser` for the Browser panel. A site's own image and an agent's own logo still identify their source.
- For a tool call, use `<ToolIcon name={toolIcon(call.name)} running={call.status === "running"} />`. The connected circles mean Attach. Commands and file work share a terminal. Browser calls and computer use share a pointer. While a call runs, the terminal writes short lines and scrolls up to a new prompt every 1.67 seconds. The pointer travels and clicks every 1.92 seconds. Both stay still with Reduce Motion. Use `tools` for the Tools section.
- The [tool names](../packages/plugin-sdk/src/ui/icons/tool-icons.json) and [motion](../packages/plugin-sdk/src/ui/icons/tool-motion.json) are shared with the phones. Each frame gives the elapsed milliseconds and the horizontal and vertical offsets. The leading `fixed` subpaths stay in place. Each terminal row starts at `start`, reaches its full width at `full` and leaves at `end`. The arrow and cursor leave separately. The next complete prompt enters at `returnAt` and settles back onto the original drawing.
- For a drawing change, edit the master, add any new names to the shell gallery's [icon families](../plugins/moss/plugins/shell/gallery/icon-sheet.tsx), then run `scripts/pinned-bun scripts/ui-icons.ts` from the repository root. This refreshes both phone catalogs, the notification and plugin assets, and the 24 session drawings. Keep the session IDs in order, as each default choice depends on it.
- In CI, the shell gallery prints `icons--all` and `icons--sizes-*` in light and dark at both pixel densities. Open `icons--tools-live.png` in a browser to see the running tool calls. The stills show the same marks with reduced motion. `icons--terminal-inline.png` shows the 16 px status mark beside a line of text. `icons--terminal-live.png` plays one cycle at three sizes and `icons--terminal-steps.png` shows twelve frames.

### Editor controls

The Creative, Media, Office, 3D and device preview plugins use the kit in their own controls. Browser navigation uses the gridded globe, and opening, framing or rotating the page on a simulated device has its own control. The 3D scene list shows each object's shape, with separate controls for hiding and removing it.

The [Craft build adapters](../vendor/craft/README.md#moss-icons-in-the-editor-canvas) use the kit inside the Design, Sheets, Vector, PDF and Photo library canvases. A new web build and a release pin update bring these controls into the packaged apps. Documents, Slides, Video and Motion use separate downloads. CI builds the same revisions with the MOSS drawings for preview. A document's artwork, website favicons and the app and bot identities keep their own images.

## Your shard in MOSS Code

Settings → Appearance → Shard edits one personal design. Tabs follow each session’s mood; while an agent works, its conversation shows dots in the person's own colour (in place of the shard there, since 2026-12-22). The list heading and canvas toolbar show the same design, while rows and blocks identify the agent and its state. Paired phones read and write the account entry `plugin:moss/shell.appearance.shard` through `settings.list` and `settings.set`. Its text value is a seed alone or JSON text such as `{"seed":"Garden","shape":"tile","pieces":4,"seam":"#E76F81"}`. Only the seed is required. Version 1 accepts disc, egg, tile, dome, pebble or lozenge, 3–5 pieces and a six-digit hex seam. Use `makeBot("session-5")` (pink tile) when absent. Let the kit choose the cut by size. Use `moss settings get plugin:moss/shell.appearance.shard` to print the design or `moss settings set plugin:moss/shell.appearance.shard Garden` to set a seed.
