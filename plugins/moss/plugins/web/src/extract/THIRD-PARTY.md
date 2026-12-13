# Third-party programs the video tools run

The video tools start three programs of other projects, each as a **separate program started by command line**
(`programs()` in `programs.ts` names where they are). None is linked into MOSS or loaded into its process, so MOSS's
own licence is unchanged by them. Each program's licence text and a link to its source travel with it in the installer
(staged by the release, `plugins/moss/moss.build.json`) and are listed in MOSS's credits.

What follows was read from the projects' own files at the tags named, on 2026-12-11; nothing was downloaded.

## yt-dlp 2026.12.06 (the standalone builds)

- Source: <https://github.com/yt-dlp/yt-dlp/tree/2026.12.06>. yt-dlp itself is **Unlicense** (public domain).
- The release executables this plugin stages (`yt-dlp_macos.zip`, the onedir build kept whole in its folder, `yt-dlp_linux`, `yt-dlp_linux_aarch64`,
  `yt-dlp.exe`) are PyInstaller bundles (`bundle/pyinstaller.py`, which adds `THIRD_PARTY_LICENSES.txt` to each). The
  README's Licensing section says: "the PyInstaller-bundled executables include GPLv3+ licensed code, and as such the
  combined work is licensed under GPLv3+". So the standalone yt-dlp executable is a **GPLv3+** program, and MOSS
  distributes it as a separate program with its licence text and the source link above, and does not link it.
- What the bundles contain (from `THIRD_PARTY_LICENSES.txt` at the tag; the file holds each licence's full text):
  - All builds: Python (PSF-2.0), bzip2 (bzip2-1.0.6), SQLite (public domain), liblzma (0BSD), mpdecimal (BSD-2-Clause),
    zlib, Expat (MIT), libffi (MIT), brotli (MIT), mutagen (**GPL-2.0-or-later**), PyCryptodome (public domain and
    BSD-2-Clause), certifi (MPL-2.0), requests (Apache-2.0), charset-normalizer (MIT), idna (BSD-3-Clause),
    urllib3 (MIT), websockets (BSD-3-Clause), Meriyah (ISC) and Astring (MIT).
  - Linux and macOS: ncurses (X11-style). Linux only: GNU Readline (**GPL-3.0-or-later**), libstdc++ and libgcc
    (GPL-3.0 with the GCC runtime exception), libuuid (BSD-3-Clause), libintl (LGPL-2.1-or-later), libidn2
    (LGPL-3.0-or-later, with its Unicode data files) and libunistring (LGPL-3.0-or-later), SecretStorage
    (BSD-3-Clause), cryptography (Apache-2.0) and Jeepney (MIT).
  - Windows (`yt-dlp.exe`): OpenSSL 3.0+ (Apache-2.0) and "Microsoft Distributable Code" (the Visual C++ runtime
    libraries, under Microsoft's redistribution terms, "only included in Windows builds").
  - Every build except `yt-dlp_x86.exe`: curl-impersonate (MIT), curl (curl licence), BoringSSL (Apache-2.0), c-ares
    (MIT), nghttp2, ngtcp2 and nghttp3 (MIT), zstd (BSD-3-Clause), curl_cffi (MIT), Tornado (Apache-2.0), httpx
    (BSD-3-Clause), cffi (MIT-0) and pycparser.
- The file also says the maintainers will provide the source of the bundled components if it cannot be obtained
  (maintainers@yt-dlp.org).
- yt-dlp needs a JavaScript runtime for YouTube's player code, and its `yt-dlp-ejs` component (Unlicense, bundling MIT
  and ISC code); the README lists both as highly recommended dependencies. Its `--remote-components` option says it "is
  currently not needed if you are using an official executable", and that no remote components are allowed by default,
  so the official executables carry the solver and fetch nothing.

## Deno 2.9.9 (the JavaScript runtime)

- Source: <https://github.com/denoland/deno/tree/v2.9.9>. Licence: **MIT**, "Copyright 2018-2026 the Deno authors"
  (`LICENSE.md` at the tag). One executable per platform from the release's `deno-<target>.zip` files.
- yt-dlp is given its path with `--js-runtimes deno:<path>`. The runtime's own dependencies' licences (V8 and the Rust
  crates it is built from) are not listed in `LICENSE.md` and were not read here; they must be read before the
  installer ships it.

## moss-ffmpeg v9.1-moss.1 (ffmpeg and ffprobe)

- Source: <https://github.com/waifucave/moss-ffmpeg> (build scripts, configure line, workflow) building FFmpeg 9.1 from
  the official, signature-checked source tarball. Licence: **LGPL-2.1-or-later**: the configure line never uses
  `--enable-gpl`, `--enable-nonfree` or `--enable-version3` (`flags/configure-flags.txt`; a row of its build checks
  this on every run).
- Remux only: no encoders, no filters, no network protocols (`--disable-network`), and the `aac` decoder for stream
  parameters alone. This is why yt-dlp is run with `--downloader native`, and why audio-only keeps the site's own audio
  format.
- Each archive holds `ffmpeg`, `ffprobe`, `LICENSE.LGPL-2.1`, `THIRD-PARTY.txt` (musl, zlib and libgcc on Linux; the
  mingw-w64 runtime, zlib and libgcc on Windows; nothing beyond the system on macOS), `CONFIGURE.txt` and `SOURCE.txt`
  (the source link and its SHA-256).

## What is not here

`THIRD-PARTY.md` covers the programs. The engine code ported into this folder is from
[`yanlingLabs/video-extract-mcp`](https://github.com/yanlingLabs/video-extract-mcp), MIT, copyright yanlingLabs 2026
(`LICENSE`).
