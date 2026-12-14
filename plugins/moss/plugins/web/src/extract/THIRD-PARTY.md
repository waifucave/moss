# Third-party programs the video tools run

The video tools start three programs of other projects, each as a **separate program started by command line**
(`programs()` in `programs.ts` names where they are). None is linked into MOSS or loaded into its process, so MOSS's
own licence is unchanged by them. Today the installer carries two of them, deno and ffmpeg (with ffprobe), staged by the release
(`plugins/moss/moss.build.json`), each with its licence text; yt-dlp is not carried (its section below says what would travel with it).

What follows was read from the projects' own files at the tags named (text only, through the GitHub API; Deno's crates' licence fields from crates.io's
public JSON), on 2026-12-11 to 2026-12-13. The installer carries the texts of the two programs it carries: `licenses/deno-notices.txt` (made on CI from the sources, below) and each
moss-ffmpeg archive's own files beside `ffmpeg`. yt-dlp's texts (`THIRD_PARTY_LICENSES.txt` and PyInstaller's `COPYING.txt`, pinned in
`scripts/release/yt-dlp-pending.json`) would be staged with it, once the owner has ruled; nothing of yt-dlp is carried today.

## yt-dlp 2026.12.06 (the standalone builds) (NOT in any installer yet)

No installer or package carries yt-dlp until the owner rules how its Corresponding Source is made available (the GPL asks more than a notice of a
distributor of the executable). Its pins and its licence texts wait in `scripts/release/yt-dlp-pending.json`, which the release's staging does not
read; CI fetches them into a copy of the built tree to prove every row. Everything below about yt-dlp describes what would be staged and shipped once the owner has ruled; none of it is carried today.

- Source: <https://github.com/yt-dlp/yt-dlp/tree/2026.12.06>. yt-dlp itself is **Unlicense** (public domain). Its build list at the tag (`bundle/requirements/*.txt`, `.github/workflows/build.yml`): Python 3.14,
  PyInstaller 6.22.3, mutagen 1.48.1, certifi 2026.11.20, requests 2.34.2, urllib3 2.8.0, websockets 17.4, curl-cffi 0.17.0 (Linux).
- The release executables staging would carry (`yt-dlp_macos`, `yt-dlp_linux`, `yt-dlp_linux_aarch64`, `yt-dlp.exe`: each the single-file build, as the
  release saves it) are PyInstaller bundles (`bundle/pyinstaller.py`, which adds `THIRD_PARTY_LICENSES.txt` to each). The
  README's Licensing section says: "the PyInstaller-bundled executables include GPLv3+ licensed code, and as such the
  combined work is licensed under GPLv3+". So the standalone yt-dlp executable is a **GPLv3+** program, and MOSS
  would distribute it as a separate program with its licence text (`licenses/yt-dlp/THIRD_PARTY_LICENSES.txt`) and the source link above, and does not link it.
  PyInstaller, which packs it (GPL-2.0-or-later with the bootloader exception, which lets a program it packs be licensed otherwise), is not in that file: its own
  `COPYING.txt` at v6.22.3 would travel as `licenses/pyinstaller/COPYING.txt`.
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
- Where the GPL and LGPL texts in that file belong, and whether the component would be in what MOSS ships (once it ships yt-dlp at all) (from the file's own headers and yt-dlp's build list):
  - **mutagen 1.48.1** (GPL-2.0-or-later, a Python library, https://github.com/quodlibet/mutagen): in every build, so in all four that would be staged. It is why the executable as a whole is GPLv3+.
  - **GNU Readline** (GPL-3.0-or-later), **libstdc++** and **libgcc** (GPL-3.0 with the GCC runtime exception): the two Linux builds only, not macOS or Windows.
  - **libintl** (LGPL-2.1-or-later), **libidn2** and **libunistring** (LGPL-3.0-or-later): the two Linux builds only. These are shared libraries
    inside the Linux executables; the LGPL asks the person be able to replace them, which the PyInstaller bundle's own source offer (below) covers.
  - **certifi 2026.11.20** (MPL-2.0, the CA list, https://github.com/certifi/python-certifi): every build.
  - Nothing here is GPL-only code of MOSS's own, and none of it is linked into MOSS. What the GPL would ask of MOSS as the distributor of the yt-dlp
    executable is more than a notice: its Corresponding Source, which is yt-dlp's source at the tag above plus each bundled component's (the file names
    each project and the maintainers' offer above).
- The file also says the maintainers will provide the source of the bundled components if it cannot be obtained
  (maintainers@yt-dlp.org).
- yt-dlp needs a JavaScript runtime for YouTube's player code, and its `yt-dlp-ejs` component (Unlicense, bundling MIT
  and ISC code); the README lists both as highly recommended dependencies. Its `--remote-components` option says it "is
  currently not needed if you are using an official executable", and that no remote components are allowed by default,
  so the official executables carry the solver and fetch nothing.

## Deno 2.9.9 (the JavaScript runtime)

- Source: <https://github.com/denoland/deno/tree/v2.9.9>. Licence: **MIT**, "Copyright 2018-2026 the Deno authors"
  (`LICENSE.md` at the tag). One executable per platform from the release's `deno-<target>.zip` files, which hold the program alone: Deno publishes
  no third-party notices file for it.
- The program statically links its Rust crates (1128 packages in its `Cargo.lock`, 1047 of them from crates.io) and the V8 engine with the libraries V8
  carries. The licence fields of those 1047 crates, read from crates.io: MIT and Apache-2.0 (alone or as a choice, with or without the LLVM exception),
  BSD-2-Clause, BSD-3-Clause, ISC, Zlib, Unicode-3.0, 0BSD, CC0-1.0, Unlicense, bzip2-1.0.6, BSL-1.0 (which asks no notice in binary form),
  CDLA-Permissive-2.0 (webpki-roots' CA data), MIT-0, BSD-1-Clause, and **MPL-2.0** for five crates: `cooked-waker`, `cssparser`, `cssparser-macros`,
  `dtoa-short` and `smartstring` (MPL-2.0+). `libuv-sys-lite` is marked "non-standard" there (libuv's own permissive licences). No crate is GPL or
  LGPL-only (`r-efi` offers LGPL-2.1-or-later only as one of three choices beside MIT and Apache-2.0).
- What the installer carries: `licenses/deno-notices.txt`, made on CI from the sources at the pinned tags by `scripts/release/deno-notices.ts`
  (run through `.github/workflows/deno-notices.yml`, and committed): Deno's own MIT text; a paragraph naming the five MPL-2.0 crates with their
  crates.io source (the Source Code Form the MPL-2.0 asks to be made available; the crates are linked unmodified); the licence texts of V8 and of
  the libraries V8 links (ICU, abseil, libc++ and the others of the `v8` crate's repository), each printed once with the folders that carry it; and
  every crate's licence text once, with the crates that carry it and their copyright lines as the crates themselves print them. It lists Cargo.lock's
  crates for every platform, so it names a few that one platform's binary does not link.
- What the generated file found beyond the crates: V8 carries ICU (Unicode-3.0 and the ICU licence's other parts), abseil, libc++ and libc++abi and libunwind and llvm-libc
  (Apache-2.0 with the LLVM exception), highway, simdutf, dragonbox and fast_float (Apache-2.0, MIT or Boost), fp16 (MIT), and its own BSD-3-Clause texts
  (`LICENSE.v8`, `LICENSE.fdlibm`, `LICENSE.strongtalk` and the `third_party` folders'). One text is more than a notice: **partition_alloc's `apple_apsl/LICENSE` is the Apple Public Source License 2.0**
  (a file-level copyleft; it covers Apple's files in that folder, whose source is in the `v8` crate's repository named in
  `licenses/deno-notices.txt`; whether this build links them is not shown by the licence texts, and nobody here changed them). 112 of the 1047 crates ship no
  licence file at all (their `license` field is all they say, listed at the end of the notices file: permissive, MIT or Apache-2.0 or the like).
- yt-dlp is given the program's path with `--js-runtimes deno:<path>`; the program is started by command line, never linked into MOSS.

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
