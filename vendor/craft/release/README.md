# moss-craft

MOSS's builds of the Craft editors, made for the editor panels of the [MOSS](https://github.com/waifucave/moss) app.
Each release holds the ten browser builds and the command-line programs of Sheets, Documents, Slides and Photo for every
system MOSS ships on (what MOSS's bots use while the panel is closed), all built by this repository's release workflow on
GitHub's runners.

These are modified builds. They are not the upstream projects' official builds and are not made, endorsed or supported by
their authors. Problems with them belong here, or in MOSS, not upstream.

## What is built, and from what

| Editor | Original project | Built from | Licence |
|---|---|---|---|
| GridCraft (MOSS's Sheets) | [storytold/gridcraft](https://github.com/storytold/gridcraft) | tag `v0.20.0`, commit [`fc9fd456b70041e7beced6d295085b83349c3ea3`](https://github.com/storytold/gridcraft/tree/fc9fd456b70041e7beced6d295085b83349c3ea3) | MIT or Apache-2.0 |
| FigCraft (MOSS's Design) | [storytold/figcraft](https://github.com/storytold/figcraft) | tag `v0.20.0`, commit `7caa0f2a188a0ce83e7d50562dfff50d81705d20` | MIT or Apache-2.0 |
| VectorCraft (MOSS's Vector) | [storytold/vectorcraft](https://github.com/storytold/vectorcraft) | tag `v0.25.3`, commit `c390b247d77ec5ee50ac5e2bde6acb41c7fa8b9d` | MIT or Apache-2.0 |
| PdfCraft (MOSS's PDF) | [storytold/pdfcraft](https://github.com/storytold/pdfcraft) | tag `v0.23.2`, commit `1955e5635f37405e001a086eb00f06762d3296a7` | MIT or Apache-2.0 |
| LightCraft (MOSS's Photo library) | [storytold/lightcraft](https://github.com/storytold/lightcraft) | tag `v0.22.0`, commit `84fad67b66816941bd8b35adf86f60ec5155413c` | MIT or Apache-2.0 |
| WordCraft (MOSS's Documents) | [storytold/wordcraft](https://github.com/storytold/wordcraft) | tag `v0.21.0`, commit `261c6192c03d90fe6de6ca2ccd4beae37f865159` | MIT or Apache-2.0 |
| DeckCraft (MOSS's Slides) | [storytold/deckcraft](https://github.com/storytold/deckcraft) | tag `v0.20.0`, commit `99f845c691382f9d6e38d224cd19b617ac49096d` | MIT or Apache-2.0 |
| FilmCraft (MOSS's Video) | [storytold/filmcraft](https://github.com/storytold/filmcraft) | tag `v0.21.1`, commit `b2853f13f27f3bafdaf96666f9c5f121bf98f7df` | MIT or Apache-2.0 |
| EffectCraft (MOSS's Motion) | [storytold/effectcraft](https://github.com/storytold/effectcraft) | tag `v0.26.0`, commit `c9339144c4ed1c5fc58292273b1c2c81c6116b58` | MIT or Apache-2.0 |
| PhotoCraft (MOSS's Photo) | [storytold/photocraft](https://github.com/storytold/photocraft) | tag `v0.24.6`, commit `3d66f4ef4448acd3ff969884df052d4b8cacf2f7` | MIT or Apache-2.0 |
| Design shared crates | [storytold/craft-libs](https://github.com/storytold/craft-libs) | commit `d45308b704a4c60e3538c38294b911ba6fa514f0` | MIT or Apache-2.0 |
| (shared crates) | [storytold/craft-libs](https://github.com/storytold/craft-libs) | commit [`8fa4db64a9bb943520259ea95331a303ba788f21`](https://github.com/storytold/craft-libs/tree/8fa4db64a9bb943520259ea95331a303ba788f21) | MIT or Apache-2.0 |

Based on GridCraft, FigCraft, VectorCraft, PdfCraft, LightCraft, WordCraft, DeckCraft, FilmCraft, EffectCraft and PhotoCraft by the ArtCraft team. The builds carry none of the ArtCraft marks, and no link to the upstream's site,
chat or update service: the build fails if any output names them outside its licence and notice files (`scripts/craft/names.ts`).

`vendor/craft/pins.json` holds every input: the upstream commits and each patch's SHA-256. A patch that doesn't match its pin
stops the build.

## What the patches change

`vendor/craft/quiet/` holds the parts every editor in the Quiet style shares (`editors.json` lists them): `scripts/craft/quiet.ts` puts
them in place once the patches are applied.

`vendor/craft/libs/patches/` (craft-libs):

- `0001-web-host-theme-message.patch`: the browser host takes a theme from the page that embeds it (a `theme` message), so
  the editor draws in the app's colours.
- `0002-theme-name.patch`: the theme a host sends has a name of its own.
- `0003-embedded-chrome.patch` reads the embedding page's command modifier and ownership of the editor bar.
- `0004-moss-control-names.patch` uses MOSS drawings for shared editor controls in Design, Sheets and PDF.
- `0005-vector-control-names.patch` connects Vector's version of the control registry to the same drawings.
- `0006-moss-disclosures.patch` uses the MOSS chevron in menu buttons, pickers and expanding rows.
- `0021-program-names-out.patch` (Documents and Photo) takes the maker's name out of the agent folder and the messages their
  command-line programs carry.
- `0014-spot-plates-name.patch` and `0020-photo-pdf-name.patch` (Photo) name the PDF's Unicode map `MOSSPhoto` and
  the list of spot colours `urn:MOSSPhoto:spot-plates:1.0/`. The native importer reads editable paths independently of
  either name. The web panel still has no PDF import.

`vendor/craft/figcraft/patches/` (FigCraft) adapts the Design canvas and its controls to the host theme, leaves the document bar to MOSS and removes the standalone branding. `0007-quiet.patch` draws it in MOSS's Quiet style: the canvas fills the panel, with one bar of tools, a bubble beside what is selected, and cards that show when asked for. See the file-by-file record in `vendor/craft/README.md`.

`vendor/craft/gridcraft/patches/` (GridCraft):

- `0001-host-theme-and-canvas-chrome.patch`: the embedding page sets the theme and which of the editor's own title row and
  file tab it shows (the canvas's `data-chrome`).
- `0002-names-out.patch`: no upstream marks, window icon, site or chat links, or launcher name in the build.
- `0003-moss-command-bar.patch`: the ribbon can be left out (the app draws its own toolbar); the editor tells the page the
  active cell's format; the sheet tabs and status row in the app's type and spacing.
- `0004-web-cell-faces-and-quiet-corner.patch`: the browser build draws bold, italic and bold italic cells in real faces
  (Carlito, SIL Open Font License 1.1, fetched at build time from a pinned commit of
  [google/fonts](https://github.com/google/fonts/tree/99c71a05dd6b9e1224bd42d3ecef52ad91f72f65/ofl/carlito) and checked
  by its git blob hash); the freeze handles show only near the pointer.
- `0008-pdf-cell-faces.patch` measures and embeds the panel's Carlito and Inter faces in Sheets PDF exports.
  The web and command-line builds carry both font licences.

Design and Sheets use the UI kit through their respective `0005-moss-icons.patch` files.
Photo library's `0014-moss-icons.patch` connects its drawing commands and preserves rotation.
Each editor's `moss-symbols` patch does the same for controls written as a character or drawn by hand.
`vendor/craft/README.md` describes each change in full.

Design uses jpeg-encoder 0.7.1. This software is based in part on the work of the Independent JPEG Group.
The [IJG licence](https://spdx.org/licenses/IJG.html) accompanies the build in NOTICE-THIRD-PARTY.txt.
The release checks the encoder version, IJG entry and acknowledgement in MOSS-NOTICE.txt.

## How a release is made

Only by `.github/workflows/release.yml`, from a tag:

1. A tag `v*` is pushed. The workflow checks out that tagged commit and checks every patch against its pin.
2. It builds on GitHub's runners: the browser builds on Linux, and the four command-line programs on macOS (arm64),
   Windows (x64) and Linux (x64, arm64). Each program is then asked, on the system it was built for, what MOSS's bots ask
   of it (`scripts/craft/program-check.ts`). Nothing is built anywhere else, and no file comes from anyone's computer.
3. Each build carries the editor's licence and notice files and `NOTICE-THIRD-PARTY.txt`, the licences of every crate
   compiled in (cargo-about; a licence not on `vendor/craft/release/about.toml`'s list fails the build).
4. Each build is zipped (`<editor>-<version>-<target>.zip`), its notices are attached beside it, and `SHA256SUMS` lists
   every file's SHA-256.
5. Every file gets build provenance (GitHub artifact attestations), and the release is published with the files.

No secret is used and nothing is signed here; MOSS signs the macOS programs when it packages them.
A dispatch of the workflow (no tag) builds and packs the same files as a run artifact and publishes nothing.
For a focused dry run, name individual web targets such as `photocraft-web,wordcraft-web,gridcraft-web` and
select `checks`. The selected editors run their panel and file tests. The browser pictures are kept separately
from the packages. The ordinary `web` target still builds every editor.
A system (`linux-x64`) builds the four programs for it; `photocraft-linux-x64` builds one. Each program's log says how large
it is, packed and not, and how much of that its faces are.

For Sheets, `checks` reads the font of each sample cell back from the PDF. It checks the default
Carlito face, an Inter cell and a letter that needs Carlito because Inter lacks it.

Branch dry runs reuse Rust dependencies and installed Cargo tools. A dry run on the default branch
fills the cache for the selected editors and targets. Other branches only read it. Native tests, web
builds and each program on each system have separate entries. To measure reuse, compare the same targets and
checks with the same tool versions and include cache restore time in each job's duration.
Tagged builds always start without this cache.

To check a file: `gh attestation verify <file> --repo waifucave/moss-craft`, and `sha256sum --check SHA256SUMS`.

## How MOSS pins a release

MOSS's plugins declare these files in their `moss.build.json` as a URL and its SHA-256. MOSS's
`scripts/craft/pin-release.ts --tag <tag> --write` writes those entries without downloading the files. Through GitHub's
API it reads, for every file `SHA256SUMS` names, GitHub's own size and SHA-256 of it, and checks that the file is not
empty and that the SHA-256 is the one in `SHA256SUMS`. It also reads the file's build provenance statement and checks
that it names that SHA-256 and this repository's release workflow at that tag. Only then does it write the URL and hash.
Nothing is typed by hand. MOSS checks each file against its pinned hash again when it fetches it.

## Licences

- The scripts and the workflow in this repository: Apache-2.0 (`LICENSE`), as MOSS.
- The patches change MIT-or-Apache-2.0 code and are offered under the same terms (MIT or Apache-2.0).
- `LICENSES/<upstream>/` holds each upstream's licence and notice files as they are at the pinned commit, including the
  upstream's brand terms (`LICENSES/gridcraft/LICENSE-brand.txt`), which these builds follow by carrying no ArtCraft marks.
- Each release file carries its own licence, notice and third-party notice files.
