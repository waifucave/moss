# MOSS's builds of the Craft editors

MOSS builds Sheets from GridCraft and Design from FigCraft (by the ArtCraft team, MIT or Apache-2.0) with the
changes below. The source is not kept here: `pins.json` names the exact upstream commits, and the patches in this folder
are applied on them on GitHub's runners (`.github/workflows/craft-build.yml`). Nothing is built on a developer's computer.

## What is pinned

`pins.json` pins inputs only, never outputs:

- `editors.<id>`: the editor's repository, its release tag and that tag's full commit, the craft-libs rev it builds
  against, and the SHA-256 of each of its patches.
- `libs`: storytold/craft-libs, its default revision and editor-specific revisions, and the SHA-256 of each shared patch.
- `egui`: the default egui fork revision. An editor may specify its own `eguiRev`. The build verifies both library revisions against its upstream lockfile before patching.
- `twoRevs`: a second craft-libs rev, the one another editor pins, on which the craft-libs patches are checked as well.

`scripts/craft/prepare.ts verify` checks every patch against its SHA-256 and that no patch is on disk unpinned; the build
fails on any mismatch. `prepare.ts fetch` takes each source at its pinned commit (a shallow fetch of that commit,
checked), runs `git apply --check` and then applies each patch in order, and points the editor's craft-libs at the
patched checkout: a `[patch."https://github.com/storytold/craft-libs"]` section, one line per craft-libs workspace
member (read from `cargo metadata`), in the editor's `.cargo/config.toml`.

## The changes (Apache-2.0 §4(b): a record of the files MOSS changed)

### craft-libs

`libs/patches/0001-web-host-theme-message.patch`, in `crates/web-host` (`src/lib.rs`, `src/web.rs`, `README.md`):
a sixth host message, `theme`, that carries a `craft-design-theme` v1 file (at most 256 KiB) and the appearance
(`"light"` or `"dark"`), heard as the `<app>:theme` event on the editor's canvas. Why: MOSS gives the editor its own
look at run time, and changes it live when the person's theme or appearance changes.

`libs/patches/0002-theme-name.patch`, in `crates/theme/themes/artcraft.json`: the built-in suite theme's display name
is "Suite". Why: inside MOSS no picker or dialog shows another product's name (its id is unchanged, so nothing that
selects it changes).

`libs/patches/0003-embedded-chrome.patch`, in `crates/web-host/src/web.rs`: adds a shared reader for a page
canvas's `data-host`, `data-chrome` and `data-command-key`. It distinguishes a host-owned bar from standalone
chrome and supplies the host's Cmd or Ctrl label. Each editor must opt in and use the result when drawing its UI.
The reader alone changes no editor's output.

`libs/patches/0004-moss-control-names.patch` connects `crates/ui-contract/src/primitives/icon.rs` and
`svg_set.rs` to the MOSS control names. The build looks up the commands in that revision's
`icons/icons.toml`, checks each against `common-icons.json`, and writes the matching contours to
`src/primitives/icon/moss_icons.rs`. The control keeps the editor's size, disabled state and reading direction.
Commands added by a document or extension outside this list still go to their own renderer.

### FigCraft

`figcraft/patches/0001-page-palette.patch` adds `crates/ui-egui/src/moss.rs`. It keeps the host's modifier,
appearance, resolved palette, corner radius and framework theme for this browser thread. A malformed message keeps
the previous complete palette.

`figcraft/patches/0002-host-and-chrome.patch` changes the following files.

- `apps/figcraft-web/index.html` names the page and loading line Design. `src/web.rs` reads the shared canvas
  settings before startup. A hosted session starts on an empty design and keeps managed saves.
- `apps/figcraft-web/src/host.rs` receives the live theme message and requests a repaint.
- `crates/ui-egui/src/lib.rs` exposes the new module. `app.rs` follows the page appearance, leaves out the standalone
  tabs and home screen (including templates, samples and account controls), and keeps the drawing tools.
- `crates/ui-egui/src/theme.rs` uses the resolved palette for controls, text, focus, selection and canvas overlays.
  The selection ink contrasts with the page. Document colours and geometry remain the file's own.
- `crates/ui-egui/src/framework.rs` gives dialogs the host theme and Design name. `shortcuts.rs` selects the host's
  command modifier for all keymap labels. `dialogs.rs` and `app/commands.rs` remove upstream promotional links.

`figcraft/patches/0003-command-help.patch` changes the description of agent preferences in
`crates/engine/src/cmd/view.rs` to omit the upstream launcher name. In `crates/ui-egui/src/toolbar.rs` the floating
help menu retains the keyboard reference and removes standalone help, update and product links. The command's
implementation and the file format stay unchanged.

The same patch fits the bottom tool bar to its panel (`toolbar.rs`, with `widgets/board_picker.rs` opening its Templates
picker from the new button): too narrow for the whole pill (MOSS's 460 px drawer), the bar keeps its controls in order
until the room is used and puts the rest in one More menu at its end, as MOSS's own toolbars do. The mode switcher goes
first (or a board's Templates and Design panel), then Actions, then the tool groups from the last; a tool in use from
the menu lights the More button. Wide enough, the pill is unchanged. Its tests (`crates/ui-egui/src/moss_toolbar_fit_tests.rs`,
run by craft-build) put every tool bar button inside the canvas at canvas widths from 360 (the column minimum) through 460 (the drawer) to 2000 and pick a mode and a
tool from the More menu.

`figcraft/patches/0004-text-ink-tests.patch` adds tests only (`crates/engine/src/moss_text_ink_tests.rs`, run by
craft-build): without the system's fonts, the build has Inter built in, a text typed with the Text tool draws ink, a PNG
`file.export` of it has drawn pixels, and a family the build lacks falls back to a built-in face.

#### Text faces (craft-fonts)

The browser has no system fonts, so a web build draws text only with the faces compiled into it. Upstream's releases
build with [craft-fonts](https://github.com/storytold/craft-fonts) through `CRAFT_FONTS_DIR` and `CRAFT_FONTS_REQUIRED=1`;
MOSS does the same. `pins.json`'s `craftFonts` pins the commit (upstream FigCraft's `craft-fonts-ref`) and both manifests'
SHA-256. An editor whose pin says `"craftFonts": true` is built with that checkout: `prepare.ts fetch` checks each manifest
against its pin and every face it names against the manifest's own SHA-256, then sets `CRAFT_FONTS_DIR` and
`CRAFT_FONTS_REQUIRED=1` for the build. FigCraft's web build embeds Inter, Noto Sans Georgian and Noto Sans Arabic (its
`crates/text/build.rs`); `stage-web.ts` ships their OFL texts as `OFL-<folder>.txt` and names them in `MOSS-NOTICE.txt`.

### GridCraft

`gridcraft/patches/0001-host-theme-and-canvas-chrome.patch`:

- `crates/ui-egui/src/theme.rs`: the editor's palette is its own, with the host's theme drawn over it when one was
  sent (surfaces, lines, text, accent, hover, selection, status colours, corner radii). The sheet itself stays white;
  its selection and focus take the theme's light colours, which read on white in both appearances.
- `crates/ui-egui/src/framework.rs`: the framework dialogs (craft-ui) take the same theme, through craft-ui's own
  `library_theme`.
- `apps/gridcraft-web/src/host.rs`, `src/web.rs`: the `theme` message is heard and applied (the appearance is the
  host's, not the system's); the editor's chrome setting can also come from its canvas (`data-chrome="none"`), since
  in MOSS the page is MOSS's, not the editor's.

`gridcraft/patches/0002-names-out.patch`: the page title and loading line are neutral (`apps/gridcraft-web/index.html`),
the editor's own window icon is not built in (`crates/ui-egui/src/framework.rs`), the About dialog keeps its version and
description without the upstream's site and chat links (`crates/ui-egui/src/dialogs/about.rs`), the nightly channel's
update line names no launcher brand (`crates/ui-egui/src/app/prefs.rs`), and the translations of the removed lines go
with them (`crates/ui-egui/src/i18n/{el,it,ja,pl,pt,ro,ru,uk,vi}.rs`). Why: inside MOSS the panel is MOSS's Sheets, and
it links to no outside chat or site; the credit and licences stay (below).

`gridcraft/patches/0003-moss-command-bar.patch` (MOSS's toolbar is Sheets' only command bar):

- `crates/ui-egui/src/services.rs`, `src/app.rs`, `apps/gridcraft-web/src/web.rs`: the chrome setting gains `ribbon`;
  `data-chrome="none"` leaves out the ribbon and its tab row as well (and `noribbon` the ribbon alone), and its key tips
  with it. The formula bar, the sheet tabs and the status row stay. `crates/ui-egui/tests/it/host_chrome.rs` follows.
- `apps/gridcraft-web/src/host.rs`: a `format` message tells the host the active cell's format (bold, italic,
  underline, horizontal alignment, wrap, font and size) each time it changes, so the host's toolbar shows its state.
- `crates/ui-egui/src/tabs.rs`: the active sheet tab is its raised fill and hairline with no accent band, the other
  tabs' names are the secondary text colour, and the status row takes MOSS's caption size and spacing.

`gridcraft/patches/0004-web-cell-faces-and-quiet-corner.patch` (bold and italic drawn as such in a browser; a quiet grid corner):

- `crates/ui-egui/src/theme/font_setup.rs`: a browser has no system fonts, so every cell role (regular, bold, italic, bold
  italic) fell back to egui's one bundled regular face and bold and italic text was drawn regular. The web build now
  embeds Carlito's four faces for those roles, the face native builds look for first. Its files are not in this repository:
  `pins.json`'s `editors.gridcraft.assets` names them in a pinned commit of github.com/google/fonts (`ofl/carlito`), each
  checked against its git blob hash, and `scripts/craft/prepare.ts fetch` puts them in `crates/ui-egui/moss-fonts/` of the
  checkout. Carlito is under the SIL Open Font License 1.1; the web build ships it as `OFL-Carlito.txt`.
- `crates/ui-egui/src/grid/interact.rs`: the freeze handles (two short grey bars where the headings meet) are drawn only
  while the pointer is near one or one is dragged; at rest they read as stray marks.

## MOSS icons in the editor canvas

The two `0005-moss-icons.patch` files connect the editor's `crates/ui-egui/src/icons.rs` to MOSS's drawings.
Design uses them when embedded. Sheets uses them with the host theme, including the formula bar and optional
ribbon. MOSS strokes use a neutral tone from the editor's foreground and keep its disabled opacity.
File artwork and custom paths in a document remain the document's own.

`icons.json` in this folder maps the pinned editors' command names to the shared UI kit.
`scripts/craft/prepare.ts` runs `scripts/craft/ui-icons.ts` during preparation to write each build's
`crates/ui-egui/src/icons/moss_icons.rs`. It evaluates the kit's curves and arcs once, keeps the original
grid and pen and emits an exhaustive Rust match. A new editor variant needs an explicit mapping.
Change the artwork in `packages/plugin-sdk/src/ui/icons/icons.json`.

The bundled panels use these changes once the corresponding web builds reach their normal release pins.

For pictures before a release, run `craft-build.yml` for each editor with the `web` target, one at a time.
The `web_builds` input of `picture-craft.yml` takes `figcraft=RUN_ID,gridcraft=RUN_ID` or one of the two.
It accepts successful builds of the picture job's commit. The runner reads the file digests printed by the build
and stages the web files with the usual per-file checks. Leave the input empty to picture the bundled versions.
The preview changes only the picture job's checkout.

### Other editor controls

The MOSS buttons around Documents, Slides, Vector, PDF, Photo library, Video and Motion already use the kit.
The controls inside those seven canvases are compiled into separately downloaded web packages.
Their recorded control names live in `panel-icons.json`, with the package tags from the plugin manifests.
The names select the kit's paths. No artwork comes from the packages.

The build checks the registered drawing names as well as the commands. Vector has 294 such names in
`icon_data.rs`. Its column of 22 buttons is recorded in display order. Each picture must show a paint
event for each of those buttons in that order in the same column, using the MOSS painter. The job
captures the actual column as `vectorcraft-strip-light.png` and `vectorcraft-strip-dark.png`.

Picture runs with `web_builds` include a `controls` folder for the next builds of these editors.
It contains one SVG per drawing and a `controls.json` lookup and `moss_icons.rs` per web package.
Slides, Photo library, Video and Motion use enum variants. Documents, Vector and PDF use named SVGs.
This export does not modify any installed package.

To see the controls inside the seven canvases, select `canvas_previews` in the Linux `picture-craft` job.
Each preview checks out the source commit for the manifest's version, connects the editor's paint function
to the MOSS paths, and builds its web canvas on the runner. The preview changes the drawing entries in
`crates/ui-egui/src/icons.rs` or the two UI registry files above as appropriate for the revision.
Documents also uses `crates/ui-egui/src/icons/glyphs.rs` for text formatting controls. For picture jobs
only, these crates' manifests use the editor's locked wasm-bindgen for the paint marker. Only names
from the control list qualify, so a document's own artwork keeps its normal renderer.

The preview uses the MOSS panel client to open a small sample in Chromium. A marker from the new painter
and a nonblank canvas must both be present. The job prints the pictures as `<editor>-preview-light.png`
and `<editor>-preview-dark.png`. The client selects the editor's existing light and dark modes in fresh
browser contexts. CI compares the actual toolbar pixels in both pictures. The full MOSS Code window
pictures still use the installed packages. A new approved
build and download pin are needed to change those packages.

## What ships, and the credit

The web build keeps only what the page needs: the glue module, the wasm, `index.html`, and MOSS's `moss-boot.js` and
`moss-editor.json` (`scripts/craft/stage-web.ts`). Each output carries its editor's `LICENSE-MIT`, `LICENSE-APACHE` and
`NOTICE`, and `MOSS-NOTICE.txt` with the upstream credit and patch list.
An asset with a notice (Carlito's licence) ships it under the name `pins.json` gives it, and `MOSS-NOTICE.txt` names it.
`scripts/craft/names.ts` fails the build if an output names the upstream's brand, its chat server, its site or its
update endpoints anywhere but those licence and notice files.

## Adding a change

Write it as a patch against the pinned commit (`git diff` in a checkout at that commit), name it `NNNN-what.patch` in
the editor's (or `libs/`) `patches` folder, put its SHA-256 in `pins.json`, and record it in this file.
