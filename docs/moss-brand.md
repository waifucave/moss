# MOSS Code's logo

The logo is the Shards mark: a disc cut into four pieces and joined again, the gaps showing one colour, the seam. It comes from the owner's Shards icon kit. The mark SVGs live in `assets/brand/moss-code/mark/`; the app-icon SVGs live beside them in `app-icon/`, and MOSS's own masters in `assets/brand/moss/`.

| Colour | Hex |
| --- | --- |
| Accent, the seam | `#E5A72E` |
| Night | `#161A33` |
| Paper | `#F6F4EE` |
| Ink | `#1B1D2B` |

The mark is recut for small sizes (the gaps widen, and below 32 px it drops to three pieces). `mark/small/shards-mark-<16|24|40|64>-*.svg` are those cuts; `scripts/brand-icons.ts` picks the cut by the pixel width it draws.

## The app icons

An app-icon master may use gradients: the owner's shaded icons (2026-12-19) won over the plain-shapes rule, which keeps holding for the marks (tray templates, tinted layers, the in-app mark). MOSS Code's icon is the faceted gold gem on its dark tile (`assets/brand/moss-code/app-icon/app-icon.svg`; paper and rounded copies beside it). MOSS's icon is the gold ball with two upright eyes and one diagonal cut on its paper tile (`assets/brand/moss/app-icon.svg`): white eyes in the light appearance, ink eyes on the dark tile (`app-icon-dark.svg`); `app-icon-small.svg` is the light drawing with larger eyes, for 32 px and below. The tray and menu-bar templates are the Shards mark, not the app icon, and are unchanged.

## Where each file goes

| Use | Source | Output |
| --- | --- | --- |
| App icons, desktop and phone, both apps | `assets/brand/moss/app-icon*.svg`, `assets/brand/moss-code/app-icon/*.svg` | `apps/moss/build/` and `apps/desktop/build/` (`.icns`, `.ico`, the Linux PNG set), `apps/desktop/resources/icons/dev-*.png`, `apps/moss/build/dev-*.png`, the iPhone appiconsets (light, dark, tinted), the Android adaptive icons, and `services/web/src/icons/` (the web companion's set), all by `scripts/make-app-icons.py` |
| Menu bar, macOS | `mark/small/*-black.svg` | `trayTemplate.png` (18 pt) and `tray16Template.png` (16 pt), each with its `@2x`: template images, which macOS tints for the bar |
| Tray, Windows and Linux | `mark/small/*-white.svg` on a dark taskbar, `*-black.svg` on a light one | `tray-on-dark.png`, `tray-on-light.png`, each with its `@2x`; swapped when the theme changes |
| In-app brand mark (sidebar, conversation, plugin index) | `mark/shards-mark-white.svg` (the single-colour cut) | the `MossMark` components draw its path in `currentColor`. They wear `plugin.moss.mark`: Night on light themes, Paper on dark ones |
| Web companion header | `mark/shards-mark-on-light.svg`, `shards-mark-on-dark.svg` | `mark-light.svg` on a light page, `mark-dark.svg` on a dark one |

## Rebuilding

Never edit an output by hand. To change an icon:

1. Replace the SVG masters.
2. Run `python3 scripts/make-app-icons.py`, then `bun scripts/brand-icons.ts` (it redraws the tray marks and records every file's SHA-256 in `assets/brand/moss-code/outputs.json`; `scripts/make-app-icons.py` must run first, as it draws the app-icon files the record hashes).
3. Commit the sources, the outputs and `outputs.json` together.

`scripts/brand-icons.ts` draws with `@resvg/resvg-js` at exactly the locked version, so nothing depends on the machine it runs on. `--check` writes nothing and fails if any drawn output differs; `--preview <png>` draws a contact sheet. `scripts/brand-icons.test.ts` checks the committed files against `outputs.json`, on every OS.

`docs/brand.md` is the MOSS look standard. The other files directly in `assets/brand/` belong to the predecessor app. They are not MOSS's.

## Your shard in MOSS Code

Settings → Appearance → Shard edits one personal design. Tabs and the working indicator follow each session’s mood. The list heading and canvas toolbar show the same design, while rows and blocks identify the agent and its state. Paired phones read and write the account entry `plugin:moss/shell.appearance.shard` through `settings.list` and `settings.set`. Its text value is a seed alone or JSON text such as `{"seed":"Garden","shape":"tile","pieces":4,"seam":"#E76F81"}`. Only the seed is required. Version 1 accepts disc, egg, tile, dome, pebble or lozenge, 3–5 pieces and a six-digit hex seam. Use `makeBot("session-5")` (pink tile) when absent. Let the kit choose the cut by size. Use `moss settings get plugin:moss/shell.appearance.shard` to print the design or `moss settings set plugin:moss/shell.appearance.shard Garden` to set a seed.
