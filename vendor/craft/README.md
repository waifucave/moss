# MOSS's builds of the Craft editors

MOSS builds its ten editor panels from the Craft editors (by the ArtCraft team, MIT or Apache-2.0) with the
changes below. The source is not kept here: `pins.json` names the exact upstream commits, and the patches in this folder
are applied on them on GitHub's runners (`.github/workflows/craft-build.yml`). Nothing is built on a developer's computer.

## What is pinned

`pins.json` pins inputs only, never outputs:

- `editors.<id>`: the editor's repository, its release tag and that tag's full commit, the craft-libs rev it builds
  against, and the SHA-256 of each of its patches.
- `libs`: storytold/craft-libs, its default revision and editor-specific revisions, and the SHA-256 of each shared patch.
- `egui`: the default egui fork revision. An editor may specify its own `eguiRev`. The build verifies both library revisions against its upstream lockfile before patching.
- `editors.<id>.craftFonts` and `i18n`: the font and translation repositories the editor's own release reads, at the commits it
  reads (`true` is the shared `craftFonts` pin). Effects reads none. `libsLocked`: only the craft-libs crates its
  lockfile takes at `libsRev` come from the patched checkout.
- `twoRevs`: a second craft-libs rev, the one another editor pins, on which the craft-libs patches are checked as well.

`scripts/craft/prepare.ts verify` checks every patch against its SHA-256 and that no patch is on disk unpinned; the build
fails on any mismatch. `prepare.ts fetch` takes each source at its pinned commit (a shallow fetch of that commit,
checked), runs `git apply --check` and then applies each patch in order, and points the editor's craft-libs at the
patched checkout: a `[patch."https://github.com/storytold/craft-libs"]` section, one line per craft-libs workspace
member (read from `cargo metadata`), in the editor's `.cargo/config.toml`.

## The changes (Apache-2.0 §4(b): a record of the files MOSS changed)

### craft-libs

`libs/patches/0004-lightcraft-names.patch` (LightCraft only, through its `libsPatches`): the `craft-raw` crate
and the suite registry rename the product in their shipped strings (the DNG Software tag included), as
LightCraft's own 0013 does in its tree.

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
`libs/patches/0005-vector-control-names.patch` does the same in Vector's revision of these two files.
It handles both single-ink and layered commands at their common paint entry point.
`libs/patches/0006-moss-disclosures.patch` connects `crates/ui-widgets/src/controls/disclosure.rs`
to a MOSS chevron for menus, split buttons, pickers and expanding rows. It follows the open state and
the reading direction. Photo library has its own icon enum and does not use this widget.

`libs/patches/0007-latex-source-link.patch` (Documents only), in `crates/latex/src/export.rs`: the comment at the top of an
exported `.tex` file links to the editor's source, not the makers' site.
`libs/patches/0008-comment-card.patch` (Documents only), in `crates/review/src/ui/comments/row.rs`: a comment's card beside
the page has round corners, room around its words, one fine line, and grey buttons without outlines.
`libs/patches/0009-toast-room.patch` (PDF and Vector), in `crates/ui-shell/src/shell/app_shell.rs`: short messages keep to
the room the panel names, above its bar.
`libs/patches/0010-page-grid.patch` (PDF only), in `crates/ui-widgets/src/tile_grid/tile.rs`: the ring of the current page
stands off its picture, a page being organized has the ordinary check box, and the first plus mark is whole (`grid.rs`).

`libs/patches/0011-progress-card.patch` (PDF only), in `crates/ui-widgets/src/notices/toasts.rs`: a message with progress stands on the
ordinary card. On the inverse one the bar, its percentage and Cancel had the ordinary surfaces' colours: an empty bar looked full and
Cancel could not be read.

`libs/patches/0012-signature-paper.patch` (PDF only), in `crates/review/src/ui/signature.rs`: in the dark a signature that is a picture
lies on paper in its preview, as its ink is black.

`libs/patches/0014-spot-plates-name.patch` and `0020-photo-pdf-name.patch` (Photo only), in `crates/pdf/src/write/raster.rs`:
the Unicode map is named `MOSSPhoto` and the XMP list of spot colours uses `urn:MOSSPhoto:spot-plates:1.0/`.
Readers of the list should also accept the earlier `urn:moss:photo:spot-plates:1.0/`. The colour separations are unchanged.

`libs/patches/0015-sentence-case.patch` (Photo only), in `crates/i18n/src` (`sentence.rs`, `lib.rs`, `words.rs`): in MOSS's panel English
words, and in `crates/ui-contract/src/runtime/commands/board.rs` the commands' names, show with only the first letter large. Short forms, keys and names (PNG, Shift, Gaussian) stay, and so does every other language.

`libs/patches/0016-hosted-task-bar.patch` (Photo only), in `crates/ui-canvas/src/canvas_controls` (`task_bar.rs`, `mod.rs`): the bars that hang
at the picture show under the panel's cards, menus and bubbles, on the ground the panel paints, and not where a card is.

`libs/patches/0017-layer-rows-and-page-shadow.patch` (Photo only), in `crates/layers/src/ui/panel/row.rs`, `crates/ui-widgets/src/list/row/show.rs` and
`crates/ui-canvas/src/canvas/pasteboard/mod.rs`: a layer's row is rounded, its picture is framed only beside a mask, and the page's shadow fades out.

`libs/patches/0018-bar-lines.patch` (Photo only), in `crates/ui-widgets/src/bars/bar.rs`, `crates/ui-widgets/src/display/divider.rs` and
`crates/draw/src/ui/paint_bar.rs`, `crates/draw/src/ui/crop/`, `crates/draw/src/ui/shape/bar.rs` and `crates/text/src/ui/type_bar.rs`: a bar that wraps says so to its members, the options of
the paint, crop, shape and text tools then go on in new lines piece by
piece, each label with its field, and a bar on several lines shows no rules between its groups.

`libs/patches/0021-program-names-out.patch` (Documents and Photo, for their command-line programs), in `crates/control/src/agents`
(`folders.rs`, `live.rs`, `switch.rs`) and `crates/flags/src/lib.rs`: the folder an agent's files default to is `Documents/MOSS/Agents`,
a message says "the launcher", the suite's flags are looked for in a folder named `MOSS Editors`, and the makers' launcher is not
looked for (MOSS has none, so it lets no agent into an open window).

`libs/patches/0013-quiet-menu-row.patch` (PDF only), in `crates/ui-widgets/src/list/row/style.rs`: a menu's row under the pointer is grey.
Documents' newer library lets the app choose that (`CommandHighlight::Hover`, in its `app.rs`).

### PhotoCraft

The Photo panel. Its shared patches are `0002-theme-name`, `0005-vector-control-names`, `0006-moss-disclosures` and
`0014-spot-plates-name`, `0015-sentence-case`, `0016-hosted-task-bar`,
`0017-layer-rows-and-page-shadow` and `0018-bar-lines`.

`photocraft/patches/0001-the-page-keeps-the-documents.patch` adds `apps/photocraft-web/src/host.rs` and changes its `src/main.rs`,
`src/web.rs` and `Cargo.toml`: a canvas with `data-host="page"` gets its files from the page (`photocraft:open`) and hands
every file it writes to the page (`photocraft:save`), never to a download. A file asked for by its name (`app.save`) carries `id: "asked"`.

`photocraft/patches/0002-commands-for-the-page.patch` adds `apps/photocraft-web/src/api.rs` (`window.photocraft`: commands, execute,
request, uiInspect, screenshot), with its `src/main.rs`, `src/web.rs` and `Cargo.toml`, and lets the parts of `crates/ui-egui/src` that answer
them (`app.rs`, `lib.rs`, `app/frame.rs`, `control/inspect.rs`, `dialogs.rs`, `jobs_ui.rs`) run in a browser too. Before, they were for the desktop only.

`photocraft/patches/0003-the-pages-theme.patch` (`apps/photocraft-web/src/main.rs`, `web.rs`; `crates/ui-egui/src/app.rs`, `lib.rs`,
`app/framework.rs`, `app/prefs.rs`): the page's theme, light or dark, is shown at once and stays over the editor's own choice.

`photocraft/patches/0004-names-out.patch` (`apps/photocraft-web/index.html`, `src/web.rs`; `crates/ui-egui/src/app/framework.rs`): the
page, its messages and the app's own name say Photo.

`photocraft/patches/0005-moss-symbols.patch` (`apps/photocraft-web/src/main.rs`, `src/web.rs`): the hook for MOSS's symbols.

`photocraft/patches/0006-quiet.patch`: the Quiet style (below).

`photocraft/patches/0007-names-out.patch` (`crates/engine-core/src/shell_commands.rs`; `crates/ui-egui/src/links.rs`, `dialogs/credits.rs`,
`canvas/start_screen.rs`): the help menu, the About box and the start screen link to no page of the makers and check for no updates.

`photocraft/patches/0008-quiet-mends.patch`: the Quiet style after its pictures were looked at. No status strip and no scroll bars; the
picture has the panel down to its foot and is fitted over the bar; the bar at the picture gives way to a card; the layers are mode, opacity
and the list, with fill, the locks and the filter by kind in the card's menu; a card is as tall as what is in it; the keys are the
person's computer's own (in a browser the build can't know it).

`photocraft/patches/0009-quiet-details.patch`: the tool's options in a card as wide as they are, on more lines where the panel is narrow and without Home; a fitted
picture keeps a margin and is fitted again when the panel's size changes, until the person zooms or moves it;
buttons without an outline; quick actions named for what they do; and no question for a list of fonts, which MOSS doesn't serve beside Photo.

`photocraft/patches/0010-built-for-speed.patch`: the page is built for speed where it reads, puts together and packs a picture. The
makers build it as small as they can, for a web host's limit on one file; MOSS has the page on the disk.

`photocraft/patches/0011-brush-tip.patch` (`crates/ui-egui/src/panels/options_bar/paint.rs`, `quiet.rs`, `quiet_tests.rs`) and
`libs/patches/0019-brush-tip.patch` (`crates/draw/src/ui/paint_bar.rs`) keep Angle, Pressure controls size and Symmetry on
one line when the Brush card wraps. A new tool measures its own card before it is shown. The layout test checks the
three controls at panel and desktop widths.

`photocraft/patches/0012-editable-pdfs.patch` (`crates/io/src/pdf_editable.rs`) tests native editable import with both
sets of names. The importer already reads the page's drawing commands without consulting the metadata. Its existing
limits on which pages can become layers still apply.

`photocraft/patches/0022-save-a-copy.patch` (`crates/ui-egui/src/app/files.rs`, `control.rs`, `control/dispatch.rs`,
`save_identity_tests.rs`): the page's `file.saveCopy {path}` hands over the document as it stands, under the name Vector and Video
have for it. The document keeps its own path, unsaved mark, undo steps and status line; `app.save` changes the first two. The copy
comes as a file asked for (`id: "asked"`). Why: MOSS keeps a copy of unsaved work. The program has it as `file.saveACopy`, unchanged.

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
  sent (surfaces, lines, text, accent, hover, selection, status colours, corner radii). In MOSS's panel (0007) the cells
  lie on the panel's ground, dark in the dark: words and lines without a colour of their own turn light, a coloured cell
  keeps its colour and its words, and a light grey one is as quiet a step above the dark ground as it is below white. Printed pages (the page layout view, the print preview) and charts stay white, and
  nothing of this is in the file.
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

The master drawings, grid and stroke live in `packages/plugin-sdk/src/ui/icons/icons.json`.
`scripts/craft/ui-icons.ts` turns those contours into Rust paths once at build time.
Controls keep the editor's size, its own ink, disabled opacity and reading direction: a colour that carries a meaning
(a set star, a warning, a running stopwatch) stays. A name ending in `:filled` paints the inside of the kit's own outline.
Document artwork keeps its own renderer.

- Design and Sheets use their respective `0005-moss-icons.patch` files in
  `crates/ui-egui/src/icons.rs`. Their commands live in `icons.json` in this folder.
  Design uses the drawings when embedded. Sheets uses them with the host theme.
- Vector and PDF use the shared control registry plus the names in `panel-icons.json`.
  The build also checks all 294 keys in Vector's `icon_data.rs` and 91 in the PDF registry.
- Photo library uses `lightcraft/patches/0014-moss-icons.patch` in `crates/ui-egui/src/icons.rs`.
  The generated Rust match covers all its icon variants and keeps the editor's rotation.
- Documents, Slides, Video and Motion load separate downloads until a release with their builds is pinned. Their control names in
  `panel-icons.json` follow the versions in their plugin manifests. They use the new drawings
  inside the canvases in CI previews. Published packages keep their existing controls until rebuilt.

### Controls written as a character, and small marks drawn by hand

An editor also writes some controls as a character (▲ and ▼ on a reorder button, ✓ before a menu's choice, ★). The kit
draws those through one hook: egui asks a priority `GlyphRasterizer` about each cluster before any font, and
`scripts/craft/ui-symbols.ts` generates it (`moss_symbols.rs`) from `symbols.json`. Only the interface's font families
are answered, so a cell's or a page's text keeps its faces, and sentences, shortcuts and key names stay letters.
The patches that install it in each web shell also put the kit's icon where the editor drew one with lines:

- `gridcraft/patches/0006-moss-symbols.patch`: the hook in `apps/gridcraft-web/src/web.rs`; stock dropdowns take the
  chevron of the other pickers (`src/icons.rs` `combo_arrow` and its callers); the filter menu's two sort arrows.
- `figcraft/patches/0006-moss-symbols.patch`: the hook; the credits' dropdown; the Present button's triangle
  (`panels/right.rs`); the two text-direction buttons (`panels/typography/fields.rs`).
- `vectorcraft/patches/0006-moss-symbols.patch`: the hook; the nine graph types and the portrait and landscape buttons
  use the icons the registry already has (`dialogs/graph_type.rs`, `panels/properties/artboard_sections.rs`,
  `page_glyphs.rs`).
- `pdfcraft/patches/0011-moss-symbols.patch`: the hook; a tab group's chevron (`src/tab_group.rs`).
- `lightcraft/patches/0015-moss-symbols.patch`: the hook; the check, close and arrow marks of the face, keyword, filter
  and import tiles (`panels/{person,unnamed,keywording,keyword_list,chips}.rs`, `panels/detail/{info,masks}.rs`,
  `dialogs/import/body.rs`), a hidden section's eye (`widgets.rs`) and the anchor grids' arrows (`dialogs/export.rs`,
  `dialogs/settings/slide_overlays.rs`); a shortcut's remove button (`dialogs/keymap.rs`).

Marks that show data or state keep their own drawing: a checkbox's tick, a keyframe's diamond, a colour's swatch and its
slash, bullets, arrowhead and warp previews, rulers and handles.

### Picture checks

Every `craft-build.yml` run with a web build also takes pictures of it as it ships, and of the build the plugins pin today,
through the panel's own client (`scripts/craft/shipped-shots.mjs`, artifact `craft-<editor>-pictures`, two pixels to a
point). `pictures_of` takes them again of an earlier run, without building. `scenes.json` lists the menus and panels to open.


For each of the five editors in the installer, run `craft-build.yml` with the `web` target. Builds of different
editors can run together. The `web_builds` input of `picture-craft.yml` accepts a comma-separated
list of editor names and successful run IDs from the picture checkout's commit, such as
`figcraft=123,gridcraft=456,vectorcraft=789`. The runner reads the file digests from the builds
and stages the web files with the usual per-file checks. Leave the input empty to see the release pins.
The preview changes only the picture job's checkout. The `controls` folder contains the SVGs, command
names and Rust painters for the eight panels listed in `panel-icons.json`.

Select `canvas_previews` in the Linux picture job for those eight canvases. Vector, PDF and Photo
library use the same patches, fonts, host theme and preparation as their normal MOSS builds.
Documents also
connects `crates/ui-egui/src/icons/glyphs.rs` for text formatting controls. No geometry comes from an
editor's own icon library.

Each MOSS client opens a sample in fresh light and dark browser contexts. CI requires visible MOSS
paint events, a nonblank canvas and different toolbar brightness in the two pictures. It prints
`<editor>-preview-light.png` and `<editor>-preview-dark.png`. Vector must also draw all 22 panel
buttons in order in the same column. The pictures include that column at native size as
`vectorcraft-strip-light.png` and `vectorcraft-strip-dark.png`. Documents must draw the two rows of its
font group in order, including all seven dropdown chevrons. See `wordcraft-strip-light.png` and
`wordcraft-strip-dark.png`.

### VectorCraft, PdfCraft and LightCraft (batch 2)

PDF takes the default five shared patches. Vector takes `0002-theme-name`,
`0005-vector-control-names` and `0006-moss-disclosures`. Photo library takes only `0004-lightcraft-names` and carries its own
`lightcraft:theme` message. All three use the built-in craft-fonts faces. Bars, panels and controls
follow the host palette while the document area stays light in dark mode.

VectorCraft `0001-page-palette.patch`: `moss.rs` holds the host's theme, appearance and command modifier; the
framework root takes the sent definition (`library_theme`), the page is named Vector and its loading background
stays light. `0002-host-and-chrome.patch`: in the hosted page the editor's own title bar and home screen are left
out and the upstream names and links go. `0003`/`0004` are its text-ink and toolbar-fit tests (run by craft-build),
`0005-names-out.patch` the last three name strings the shipped build carried.

PdfCraft `0001-page-palette.patch` is the same shape through the host protocol's `theme` message and the shared
embedded-chrome reader; `0002-host-and-chrome.patch` leaves out its title bar, shows no home screen in the hosted
page and removes the upstream names and links, `0003-text-ink-tests.patch` is its ink test, and
`0004-names-out.patch` removes the brand mark's bytes and the last community strings, and
`0005-toolbar-fit-tests.patch` is its toolbar-fit test (run by craft-build), `0006-neutral-accent.patch` keeps
the accent family neutral (selection, links and tool borders take the host's panel and text pins, never a hue
derived from the accent seed), `0008-neutral-solid.patch` makes the solid pin itself the neutral selected fill
(the host's solid may carry the system accent), and `0007-icons-one-ink.patch` draws tool icons in one ink, not
each group's hue, and `0009-neutral-visuals.patch` pins egui's own selection, link and widget-state visuals to
the host's selected fill and text colours (the resolved accent can still carry a hue), and
`0010-theme-received-test.patch` is a regression test that the host theme is received with its accent neutral.

PdfCraft `0013-save-a-copy.patch` (`crates/ui-egui/src/control/requests.rs`, `editing/save.rs`, `app.rs`, `lib.rs`,
`tests/it/control.rs`; `apps/pdfcraft-web/src/main.rs`): `file.saveCopy {path}` writes the document in front as it stands: its last
saved file with the changes since, checked to open again. Its path, unsaved mark, undo steps and Will Save actions are left alone,
and nothing is asked about a signature, as its own Save does. What is still being typed in an open field isn't in it yet. A page
gets it with `id: "asked"`, which a save never carries; elsewhere it is written to the path whole or not at all.

LightCraft `0001-page-palette.patch` paints the host's palette over its tokens (the photo's surround keeps the
light pins in both appearances) and carries the theme over its own `lightcraft:theme` message; the hosted library
starts empty. `0002-host-and-chrome.patch` leaves out its own top bar in the hosted page and removes the upstream
names and links. `0003`/`0004` are its text-ink and toolbar-fit tests (run by craft-build), and
`0005-names-out.patch` removes the old strings' entries from its locale tables, `0006-names-out.patch` the
About dialog's last two, `0007-names-out.patch` the what's-new sentence, and `0008-theme-listener.patch` makes
its bridge hear the `lightcraft:theme` event, and `0009-theme-on-receipt.patch` paints the theme on receipt
(the editor otherwise applies its theme only when its kind changes), `0010-no-welcome-in-panel.patch` opens
the panel ready (no welcome tour or What's New at startup), and `0011-light-surround.patch` rests the light
appearance on its near-white Paper tokens with the surround pins falling back through the panel surfaces, and
`0013-names-out.patch` renames the product in every shipped text file (and drops the locale entries that named
it): the release build keeps strings a trimmed build drops as dead code, so the sweep is by source.
Its web build is
upstream's `cargo xtask web` (wasm-bindgen), staged like the Trunk builds.

### WordCraft, DeckCraft, FilmCraft and EffectCraft (batch 3)

Three patches change these editors' icons and take the makers' marks out; the fourth gives them the Quiet style (below). Each takes `0002-theme-name`, its revision's control names (`0004` or, for Documents, `0005`) and
`0006-moss-disclosures` from craft-libs, and these patches of its own before it:

- `0001-names-out.patch`: the ArtCraft name, wordmark and mark, the Discord buttons and links and the maker's site are out, as
  `docs/brand/LICENSE-brand.txt` asks of a modified build; the link to the source stays. Documents: `chrome/title_bar.rs`,
  `backstage.rs`, `options.rs`, `credits.rs`, `ribbon/review.rs`, `keytips.rs`, `icons.rs`, `updates_ui.rs`, `app/commands.rs`,
  the sample document and the MCP server's text. Slides: `dialogs/{about,updates_ui}.rs`, `backstage/{info,files}.rs`,
  `ribbon/slide_show.rs`, `app/commands.rs`, the engine's `links.rs`. Film: `links.rs`, `header.rs`, `menus.rs`, `updates_ui.rs`,
  `panels/{import_mode,dialogs}.rs`, `brand.rs` removed. Effects: `header.rs`, `channel.rs`, `updates_ui.rs`,
  `panels/{home,dialogs,settings}.rs`, the engine's `menus.rs`, `cmd/help.rs` and `home/links.rs`. The editors' own tests change with it.
- `0002-moss-icons.patch`: the icon entry point draws the kit in the browser (`icons.rs`; Documents' `icons/glyphs.rs`).
- `0003-moss-symbols.patch`: the character hook in the web shell, the chevron on stock dropdowns, and the kit's drawing where a
  check, cross, chevron, sort arrow, eyedropper, alignment or audio-type mark was drawn with lines. A bullet or symbol the
  document will get is shown as its own character (U+FE0E).

A row of a translation table that names the marks is left out when the sources are prepared (`prepare.ts` `withoutNames`).
Film and Effects are built by their own `cargo xtask web`, Documents and Slides by Trunk, as their releases are.

## Quiet

The editors take one style, picked by the owner from a page of four ("Quiet"): the work fills the panel, one bar of tools
rests at the bottom, what is selected has a small bubble beside it, and everything else is a soft card that shows when
asked for (a sheet from below in a panel narrower than 760).

- `quiet/moss_quiet.rs` is the one description of it: the measures of the bar, the bubble, the cards, the zoom row and the
  timeline's card, where each rests, how its surface is painted, and which cards are open. It needs only egui, so the same
  file goes into every editor's `crates/ui-egui/src/`. Its tests hold the places against the picked page.
- `quiet/moss_quiet_web.rs` goes into the web shell: the panel asks with an `<app>:quiet` event on the canvas (`left`, `right`,
  `share`, or `run:<command>` for a command of the editor's own catalogue) and reads `data-quiet` (the open cards, and whether
  light or dark ink reads on the page).
- `plugins/creative/client/quiet.tsx` is the strip over the canvas: the document's name with its menu of file actions, undo,
  all options and the black button. Its ink is the page's, because nothing is behind it.
- `quiet/editors.json` lists the editors that have it: the build, the panels and the pictures all read it.
- `scripts/craft/quiet.ts` puts the two files in place and changes the few measures an editor spells out in hundreds of
  places (corners of 8, rows with room for a 30 point field). It runs after the patches and fails when a measure is gone.

The colours are the host's: the page's ground is the quieter of its two (`color.canvas` in light, `color.surface` in dark), the
cards are lighter than it in both (`color.surface`, `color.raised`). Grey marks what is on; the one accent is the black button.

### Design (`figcraft/patches/0007-quiet.patch`)

`crates/ui-egui/src/quiet.rs` is new and holds what Design puts in the parts. `app.rs` docks nothing in the hosted panel and draws
the parts after the canvas; `toolbar.rs`, `menus.rs`, `menus/tree.rs`, `panels/right.rs`, `panels/layers.rs`, `app/commands.rs` and
`widgets/colorpicker.rs` open there what used to open beside it; `theme.rs`, `moss.rs` and `widgets.rs` have the colours, the type
sizes (13, captions 12) and the fields; `canvas.rs`, `canvas/render.rs` and `canvas/overlays.rs` draw a page of the plain colour on the
theme's ground and the selection in ink that reads on what is under it. That ground depends on the page's
colour and the appearance alone, never on what lies on the page. In the dark, words and lines drawn straight on it are shown in the light ink
(with an edge where they lie half on a shape) and their colour options say so; the file and its exports keep their colours, and light mode
shows everything as stored. A frame with no colour of its own has a fine line around it. `moss_quiet_tests.rs` runs in craft-build.

Where Design's commands are now:

| Was | Is |
| --- | --- |
| Undo, Redo | The strip; Redo beside Undo once something was undone; both in Edit in More |
| Main menu (the rail's mark), every submenu | More, at the end of the bar |
| Open, Save, Save as, Export, version history, colour profile | The name's menu; File in More has them all |
| Rail: File, Assets, Variables | The strip's first button; Assets in the bar; Variables in More and in the options with nothing selected |
| Pages | Over the layers once there is more than one; the card's plus adds one |
| Branches | Over the layers once there is one; made from File in More |
| Tool carets | Press the tool in use again, or press with the second button; Tools in More lists all |
| Modes (Draw, Design, Prototype, Animation, Inspect) | Mode in More; the shortcuts are the same |
| Actions | The first row of More, and its shortcut |
| Present, Preview | More |
| Zoom menu, pixel grid, rulers | The size at the bottom left |
| People in a live session | Under the strip while there is one |
| Share | The black button: export or save a copy first; a link online is under them, with the server the file would go to, and starts only with its own button |
| Help | Help in More |
| Import report | One line when something in the file is shown differently; otherwise nothing |
| Size under the selection | While it changes; at rest it is in the options |

### The other nine (`<editor>/patches/*-quiet.patch`)

Each has a `crates/ui-egui/src/quiet.rs` with what it puts in the parts, a `quiet_tests.rs` that craft-build runs, and small
changes where its own code drew a title bar, a ribbon, a dock or a status bar, or opened a panel beside the work. All of it is
behind `moss_quiet::hosted`, so the editors' own tests see the editor they were written for. The bar gives up its cells one by one
in a narrow panel; More then has them. A tool's button takes the tool with one press, and shows the others of its kind with the next.

What is the same everywhere:

| Was | Is |
| --- | --- |
| Title bar, file name, quick buttons | The strip: the name with its menu, Undo (and Redo once something was undone), All options, one black button |
| File menu or File tab | The name's menu; pages of the editor's own about the file open from it too |
| Menus or ribbon tabs | More, at the end of the bar: every menu, or every tab as a card over the bar |
| Docked columns | A card, one at the left and one at the right; a sheet from below when narrow. "All panels" lists every one |
| Status bar | The row at the bottom left: where you are and how large it is shown; what was just done shows for a moment |
| Start screen, tour, what's new | Not shown by itself |
| Appearance settings | MOSS's light or dark, live |

Sheets (`gridcraft/patches/0007-quiet.patch`):

| Was | Is |
| --- | --- |
| Formula bar | The row over the cells, with the cell's name |
| Sheet tabs | At the bottom left, and as a list in the left card (rename, colour, hide, order) |
| Font, fill, number format, alignment, borders | The bar for the likely ones, and a bubble at several cells where it covers nothing filled; all of them in the options |
| Insert, Page layout, Formulas, Data, Review, View | More, a card for each |
| Sum, average and count of a selection | Beside the sheets |
| Zoom, page views | All options, at its end |
| Export, print | The black button (Share), which has no link online |

`gridcraft/patches/0008-pdf-cell-faces.patch` uses the panel's four Carlito faces for ordinary sans cells, including
Calibri and missing faces, and its two upright Inter faces for Inter. Italic Inter falls back to italic Carlito.
When Inter lacks a Latin Extended-A letter, the writer uses the matching weight of Carlito for that cell before wrapping it.
The print preview uses the grid's cell face without artificial spacing (`crates/ui-egui/src/theme/font_setup.rs`,
`backstage/print.rs`). The writer measures advances from those same files and embeds each used face once across
pages and Latin encodings (`crates/pdf/src/lib.rs`, `cell_faces.rs`, `arabic.rs`, `tests.rs`, and
`crates/engine/src/cmd/print/text.rs`, `tests.rs`). Serif, fixed-width and other script fallbacks keep the
writer's existing rules. The command-line package includes the same font licences as the web build.

Documents (`wordcraft/patches/0004-quiet.patch`):

| Was | Is |
| --- | --- |
| Quick Access Toolbar | At the end of the bar, once the person puts a command there: a secondary click on it in the cards, or "Tools in the bar" under More |
| The list beside Undo | A secondary click on Undo in the strip, or holding it |
| Styles, bold, italic, underline, lists, alignment | The bar; the likely ones also in the bubble at the words |
| Navigation pane | Outline, the left card |
| Styles, comments, alt text and the other task panes | The right card |
| Ribbon tabs, also those of a picture or a table | More, a card for each |
| Page setup, print and web layout, read mode, rulers | All options, "Page" |
| Page number, word count, zoom | The row at the bottom left |
| Export, print | The black button (Share), which has no link online |

`wordcraft/patches/0005-comment-authors.patch` lets the host put the person's display name in the canvas's
`data-author` before startup (`apps/wordcraft-web/src/web.rs`). The existing `?author=` and saved name remain
the fallbacks. For a bot's `review.newComment` or `review.reply`, pass its display name as `author` alongside
`text`. Only that comment gets the name and initials. This leaves the session's user, edits and preferences alone
(`crates/engine/src/cmd/review.rs`, `review/comments.rs`). `review/tests.rs` checks a DOCX round trip and the
document's option to remove personal information.

Slides (`deckcraft/patches/0004-quiet.patch`):

| Was | Is |
| --- | --- |
| Slides at the left | Slides, the left card |
| Quick Access Toolbar | At the end of the bar, once the person puts a command there: a secondary click on it in the cards, or "Tools in the bar" under More |
| Text, shape and picture formatting | The bubble for the likely ones; all of them in the options |
| Transitions, animations, design | The bar for transitions; a tab each in More |
| Notes, comments, sorter | The row at the bottom left; More |
| Present | The black button |
| Export, print | The name's menu, a page of its own each |

PDF (`pdfcraft/patches/0012-quiet.patch`):

| Was | Is |
| --- | --- |
| Pages, bookmarks, attachments, layers and signatures at the side | The left card; its name lists them |
| All tools at the left | The bar for the likely ones; all of them in the options |
| A comment's look | The bubble at the comment |
| Organizing pages | A page of its own with a bar of its own, and Done |
| Page number, zoom, fit, rotation, two pages | The row at the bottom left; All options, "Page display" |
| Share | The black button: a copy of the file, or on paper. No link online |

The text of a page is read in the web build too (`canvas/cache.rs`): finding, selecting and copying words did nothing there
before, because nobody ran the queue that reads it.

Text recognition is the computer's own, never models in the build: the panel offers a reader as `mossReader`
(`plugins/creative/client/reader.ts`), the editor speaks to it as to a Web Worker of its own (`workflows/ocr_web.rs`: a page's pixels
in, lines of words with their boxes back, "stop" at Cancel), and the plugin's half in the engine has the system read the picture
(`plugins/creative/host/read.ts`; on a Mac Vision, `mac/read-page.swift`). Where a computer has none, Recognize Text is not offered
(`quiet::left_out`). "In multiple files" is never offered (the panel reads only the document that is open), and "Correct recognized
text" not yet. The Scan tab of a signature (a photo that is cleaned) and "Enhance scanned file" work: the first queue is run by its
owner, one job a pass (`tools/fill_sign/scan.rs`), the second takes one stage of one image a frame (`ScanCleanJob::steps`: read it, find the sheet,
its edges, its paper, its specks, write it), so the card moves and Cancel takes hold also within one large page.
What lies around the sheet, a table or a copier's border, is found first (`crates/engine/src/camera_clean/around.rs`) and stays as it
is; before that, the clean-up took it for shadowed paper and drew stripes and white corners into it.
The layer's own font, for pages with letters beyond Western European ones, is described (`FontDescriptor`, in
`crates/engine/src/ocr/layer.rs`): without that macOS finds no word on such a page.

Vector's page holds each font it fetches once (`vectorcraft/patches/0009-each-font-once.patch`: `crates/text`,
`xtask/src/web_fonts.rs`): the documents read the interface's own files in `fonts/ui/`, where they had a second copy of each.
Effects' page has its Japanese face once for its text and its interface (`effectcraft/patches/0005-japanese-text-face.patch`).
That file holds every weight and is thinnest by default: where it fills in, `effectcraft/patches/0006-japanese-weight.patch` draws
it at the weight of the text or the interface face it stands in for. Its Japanese characters are as wide in every weight.
Vector's page also loads the Korean and Hindi faces its interface asks for into the document's fonts, once it runs, and a character
no face has leaves its room empty in a drawing (`vectorcraft/patches/0010-scripts-in-a-drawing.patch`).

Vector (`vectorcraft/patches/0007-quiet.patch`). `0008-stays-whole.patch` (`crates/ui-egui/src/canvas.rs`, `quiet.rs`, `quiet_tests.rs`,
`state.rs`): a drawing opens with its whole artboard in the panel, whatever view it was saved with, and is fitted again when the
panel's size changes, until the person zooms or moves it:

| Was | Is |
| --- | --- |
| Tool column | The bar, a kind of tool to a button; More has every tool |
| Panel rail and panels at the right | The options' card; its name lists the panels |
| Layers | The left card |
| Control bar over the drawing, contextual bar | The bubble at what is selected |
| Fill and stroke at the end of the tools | Two rounds in the bar and in the bubble |
| Artboard, zoom, rotation | The row at the bottom left |
| Scroll bars | Scrolling, the hand in the bar, or the space bar held |
| A tab for each open document | Not in MOSS's panel, which shows one document |
| Share, export | The black button (Share), which has no link online |

Photo (`photocraft/patches/0006-quiet.patch` and `0008-quiet-mends.patch`):

| Was | Is |
| --- | --- |
| Tool column | The bar, a kind of tool to a button; More has every tool |
| Options bar | A bubble over the bar, off until asked for; the bar's Tool Options shows it |
| Layers | The left card |
| Properties, adjustments, color, history and every other panel | The options' card; its name lists the panels |
| Foreground and background color | Two rounds in the bar, which open Color |
| Zoom, picture size | The row at the bottom left |
| Status strip, scroll bars | None: the picture goes on behind the parts, and is moved with two fingers, the wheel or the hand |
| A layer's fill, locks and the filter by kind | The menu of the layers' card |
| Start screen, a tab for each open document, workspaces | Not in MOSS's panel, which shows one document |

Photo library (`lightcraft/patches/0016-quiet.patch`). `0017-lists-its-commands.patch` (`apps/lightcraft-web/src/web.rs`): the page
gets the list of the editor's commands with their params (`engine.commands`), which only the desktop's control channel gave:

| Was | Is |
| --- | --- |
| Albums, folders, people, search | Library, the left card |
| Edit, crop, masking, healing, presets, info, versions at the right | The bar for the likely ones; one card at the right that changes |
| Grid, one photo, compare, survey | The bar |
| Stars, flags | The bubble at the picked photo in the grid; Rate in the bar for a photo alone |
| Strip of photos | A card along the bottom, off until asked for (`view.filmstrip`) |
| Sorting, thumbnail size, zoom | The row at the bottom left |
| Add photos, back up, restore, slideshow | The name's menu |
| Export, contact sheet, print | The black button (Share). What the editor's own windows export is saved where the person says |

Video (`filmcraft/patches/0004-quiet.patch`) and Motion (`effectcraft/patches/0004-quiet.patch`) keep a timeline as one card along the bottom:

| Was | Is |
| --- | --- |
| Timeline with headers, ruler, mix row (Video), outline, switches, columns (Motion) | A small one with the clips or layers alone; the button at its right end shows the whole one |
| Tools at the side or the top | The bar; every tool in More |
| A tool's own options (Motion: fill, stroke, puppet, roto brush, snapping) | A row over the bar while that tool is in hand |
| Project and media | Media, the left card; "Whole project" opens the panel |
| Source, effect controls, color, sound, text, render queue and every other panel | The right card; its name lists them |
| Transport and picture controls | Play is on the timeline; the rest in More, "Playback and view" |
| Several compositions (Motion) | Their list beside the time |
| Export | The black button: Video's small export card, with every setting in the name's menu; Motion's card with a video, a moving picture, a picture of this moment and the render queue |
| Home (Motion) | More, "Start page" |

Video's `filmcraft/patches/0005-wrap-panel-status.patch` measures messages against the room left by a running job in
`crates/ui-egui/src/quiet.rs` and wraps long ones within the panel. The narrow-panel row in `quiet_tests.rs` checks the message height and right edge.

Slides and Video use `0005-japanese-panel.patch` and `0006-japanese-panel.patch` in their respective patch folders.
In `crates/ui-egui/src/quiet.rs`, the toolbar and cards use the panel's Japanese captions. The shared web bridge checks
the language of the host canvas or browser. Set `lang="ja-JP"` or `lang="en-US"` on the canvas before loading the editor.
Slides' `0006-japanese-slide-prompts.patch` localizes placeholder prompts and the title layout display.
Video's `0007-japanese-history-status.patch` translates the empty history messages.
Its `0008-status-beside-cards.patch` reserves space for the open media and options cards when placing that message. Document text, media names and command identifiers stay as the person wrote them.

Photo library's `lightcraft/patches/0018-zoom-label-width.patch` changes the footer in `crates/ui-egui/src/quiet.rs`.
It measures the translated zoom label before placing the two zoom controls and uses a Japanese photo count in Japanese panels.

Photo library's `0019-browser-export-writer.patch` routes completed file exports in the web build through the host page's
`lightcraft:save` event when embedded and through a download only when standalone. The web app registers it in `apps/lightcraft-web/src/web.rs` and the engine uses it in
`crates/engine/src/export/place.rs`. Native writes keep their existing staging and rename behavior.
In that same web entry point, `0020-use-host-language.patch` gives the hosted canvas language priority over the
browser language when choosing the library's default interface language, including zoom and import messages.

### Japanese text in hosted editors

Documents (0006), Photo (0013) and Sheets (0012) register the pinned Noto Sans JP font in their web font tables.
Motion (0005) registers the same file for text and UI fallback. Each asset comes from Google Fonts at its pinned
commit, checked by its git blob identifier, with OFL-NotoSansJP.txt beside the staged web output. The full font is
used for arbitrary document contents. Design (0008) includes the regular BIZ UDPGothic Japanese face from its
pinned craft-fonts manifest. Slides, PDF, Vector, Video and Photo library already include this OFL face.

Documents' `0007-japanese-page-count.patch` sets the page counter language from the hosted canvas or browser
and measures the translated label before positioning the zoom controls.

Slides' `0007-web-emoji.patch` adds the monochrome Noto Emoji face in web builds for emoji clusters
that the selected fonts cannot draw. It ships with `OFL-NotoEmoji.txt` from the pinned Google Fonts revision.

### Checking a staged panel

`bun test scripts/craft/japanese.test.ts` checks the Japanese face and licence selection for each web target.
For a hosted walk, use the staged directory `$RUNNER_TEMP/out/craft-$EDITOR_ID-web` produced by
`stage-web.ts`. After the same Playwright and Chromium setup as the browser pictures job, run
`node scripts/craft/panel-walk.mjs` from the repository root. The script starts a loopback page, loads that
build and puts PNGs and a JSON record under `$RUNNER_TEMP/pictures`. The test uses generated content.
It requires the Photo library's two PDF commands to deliver page save events. Documents saves and
reopens Japanese DOCX, ODT, RTF and text files, then checks the text again. Review the pictures for missing glyphs.
A command recorded as returned still needs its effect checked.
For just the Japanese samples in both themes, run `node scripts/craft/panel-walk.mjs --japanese-text`.
On Documents, Slides, Video and Photo library this focused check sets the browser to English and requests Japanese on the canvas.

## What ships, and the credit

The web build keeps only what the page needs: the glue module, the wasm, `index.html`, and MOSS's `moss-boot.js` and
`moss-editor.json` (`scripts/craft/stage-web.ts`). Each output carries its editor's `LICENSE-MIT`, `LICENSE-APACHE` and
`NOTICE`, and `MOSS-NOTICE.txt` with the upstream credit and patch list.

The command-line programs of Sheets, Documents, Slides and Photo (`"program": true` in `pins.json`) ship for macOS on Apple silicon,
Windows on x64 and Linux on x64 and arm64. MOSS's bots work with them while the editor's panel is closed.
`scripts/craft/stage-cli.ts` puts the program beside the same licence and notice files, with the licence of every face built into
it: Sheets has its own four faces of Carlito, two of Inter and Noto Sans JP, Documents and Slides every face of their craft-fonts manifests as the
makers' native builds do and Noto Emoji, Photo its interface's, Noto Sans JP and Noto Emoji. `scripts/craft/program-check.ts` asks each what MOSS asks of it, and
has each draw Japanese characters one at a time (Sheets in a PDF, on Linux), and emoji: a character with no face would be the same
empty box each time. Sheets leaves emoji out of a PDF, and every program leaves out one that no face has. The run keeps a picture of each as `pictures-program-<editor>`.
Photo's is built without its graphics card renderer (`--no-default-features`), which MOSS never asks for. What changes in their sources:

- `gridcraft/patches/0013-japanese-in-pdfs.patch` (`crates/pdf/src`): a PDF names no font of the reader's computer for Japanese. The
  characters are drawn from the panel's Noto Sans JP, at their weight, as a subset font on the page with their text; a run of Chinese
  or Korean stays as upstream sets it, and so does an emoji. The panel's PDFs do the same, and the file is in its build once.
- `deckcraft/patches/0011-program-emoji-face.patch` (`crates/fonts`): the emoji face its page has (0007) is in the program too, for a
  computer without a colour one.
- `photocraft/patches/0021-program-japanese-face.patch` (`crates/text/build.rs`): the Japanese face its page has (0013) is in the program too.
- `wordcraft/patches/0011-program-emoji-face.patch` (`crates/fonts`, `crates/render`, `crates/pdf`) and
  `photocraft/patches/0023-program-emoji-face.patch` (`crates/text`): the emoji face Slides has (the same pinned file) is in these two
  editors' pages and programs too, used where the computer has no colour one; in Photo also ahead of Apple's and Noto's colour fonts,
  whose bitmaps Photo can't draw. An emoji no face has is left out of the page, the picture and the PDF, never drawn as
  a box; Documents' `--strict` still counts it as missing. `deckcraft/patches/0012-unseen-emoji.patch` (`crates/text`) does the same in Slides.
- `wordcraft/patches/0010-program-names-out.patch`, `deckcraft/patches/0010-program-names-out.patch` and
  `photocraft/patches/0020-program-names-out.patch`: the maker's name, site and chat server are out of the programs' help and
  messages (`apps/<editor>-cli/src`, and `crates/automation/src/server.rs` in Photo). Photo's Windows program has no icon and no company of the makers' (`apps/photocraft-cli/build.rs`).
- `wordcraft/patches/0012-options-font-row.patch` (`crates/ui-egui/src/quiet.rs`): the font in the options is a field as the others there, as wide as
  the card, and opens the fonts (the last used first, Add Font… at the end). Upstream's font box has a width of its own, wider than the card:
  it pushed every row out at the right. A font this computer lacks keeps its mark. The font box itself is in the Home tab's card as before.
  Here and in `pdfcraft/patches/0014-page-count-under-a-card.patch` the page's count isn't drawn under a narrow panel's card, whose edge let its shadow out.

An asset with a notice (Carlito's licence) ships it under the name `pins.json` gives it, and `MOSS-NOTICE.txt` names it.
`scripts/craft/names.ts` fails the build if an output names the upstream's brand, its chat server, its site or its
update endpoints anywhere but those licence and notice files.

## Adding a change

Write it as a patch against the pinned commit (`git diff` in a checkout at that commit), name it `NNNN-what.patch` in
the editor's (or `libs/`) `patches` folder, put its SHA-256 in `pins.json`, and record it in this file.
