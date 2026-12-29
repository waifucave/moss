# MOSS on Linux: the package repositories

MOSS ships a deb and an rpm (the main Linux packages, with the AppArmor profile Electron needs on Ubuntu) and an AppImage. The deb and the rpm also come from MOSS's own repositories, so they update with the system's package manager. Both repositories are signed with one OpenPGP Ed25519 key, the MOSS packages key; its public half is `packaging/linux/moss-archive-keyring.asc`, served at `https://packages.waifucave.com/moss-archive-keyring.asc`.

Where Ubuntu restricts unprivileged user namespaces (24.04 and later), the deb and the rpm also install two AppArmor profiles, each one file shared by MOSS and MOSS Code and removed with the last of them: `/etc/apparmor.d/moss-bwrap` lets `/usr/bin/bwrap`, the bots' sandbox, make its user namespace while everything it starts runs with no capabilities (Ubuntu's own `bwrap-userns-restrict`, under MOSS's names), removed by hand with `sudo apparmor_parser -R /etc/apparmor.d/moss-bwrap && sudo rm /etc/apparmor.d/moss-bwrap`; and `/etc/apparmor.d/moss-browser` lets only the bots' headless browser under `~/.moss/browser/run/` make its user namespace, so Chromium's own sandbox stays on, and confines nothing, removed by hand with `sudo apparmor_parser -R /etc/apparmor.d/moss-browser && sudo rm /etc/apparmor.d/moss-browser`.

The repositories' address, `https://packages.waifucave.com`, is not final: hosting is the owner's decision. `REPO_BASE_URL` in `scripts/release/linux-repo.ts` is the one place that names it, and `linux-repo.test.ts` holds these lines to it.

## Which package

One release ships two apps, each a package of its own in both repositories, with the same engine inside: `moss` is MOSS, the app for bots, and `moss-code` is MOSS Code, the app for coding sessions. Install either or both (`sudo apt install moss moss-code`); they share the one `moss` command and the one engine, and removing one leaves the other working. MOSS carries the background host too, as a copy of MOSS Code's app in `/opt/moss/resources/host/`. The AppImages are `MOSS-<version>-<arch>.AppImage` and `MOSS-Code-<version>-<arch>.AppImage`. The file names are the release's artifact table (`scripts/release/artifacts.ts`).

## apt (Debian, Ubuntu)

```sh
curl -fsSL https://packages.waifucave.com/moss-archive-keyring.asc | sudo tee /etc/apt/keyrings/moss.asc > /dev/null
echo "deb [signed-by=/etc/apt/keyrings/moss.asc] https://packages.waifucave.com/apt stable main" | sudo tee /etc/apt/sources.list.d/moss.list
sudo apt update && sudo apt install moss
```

For the beta suite, the source line is:

```sh
echo "deb [signed-by=/etc/apt/keyrings/moss.asc] https://packages.waifucave.com/apt beta main" | sudo tee /etc/apt/sources.list.d/moss.list
```

## dnf (Fedora, RHEL)

```sh
sudo tee /etc/yum.repos.d/moss.repo <<'EOF'
[moss]
name=MOSS (stable)
baseurl=https://packages.waifucave.com/rpm/stable/$basearch
enabled=1
repo_gpgcheck=1
gpgcheck=0
gpgkey=https://packages.waifucave.com/moss-archive-keyring.asc
EOF
sudo dnf install moss
```

The repository's metadata is signed and lists each package's SHA-256 (`repo_gpgcheck=1`), so dnf checks every package through it; the packages carry no signature of their own (`gpgcheck=0`). For beta, replace `stable` with `beta` in `baseurl`.

## How a release fills them

1. CI's release workflow builds the packages on each architecture and, in its `linux-repo` job, the repositories' unsigned metadata (`linux-repo.ts metadata`: apt-ftparchive, createrepo_c).
2. On the owner's Mac, `linux-repo.ts sign --dir <the downloaded artifact>` signs apt's Release (InRelease and Release.gpg) and dnf's repomd.xml with the key in the login Keychain, after checking it is the committed one.
3. `linux-repo.ts upload --dir <dir>` checks every signature against the committed key, then prints the upload in dependency order (packages, indexes, signed entry points); `--yes` runs it. Nothing else uploads, and `sign`, `refresh`, `upload` and `key` refuse to run in CI or off the Mac.

When any file exceeds the pinned Wrangler’s 300 MiB limit, the entire tree uses [Bun multipart uploads](https://bun.sh/docs/runtime/s3) to the same R2 bucket. The owner supplies MOSS_R2_ACCOUNT_ID, MOSS_R2_ACCESS_KEY_ID and MOSS_R2_SECRET_ACCESS_KEY privately on the release Mac for the actual upload. It checks each remote size. Small trees use the pinned Wrangler. A multi-file upload is not atomic. Keep the last signed tree until both package managers have refreshed and installed successfully.

apt's Release is valid for 30 days (`Valid-Until`, `RELEASE_VALID_DAYS`): within that window the repository must be signed and uploaded again, even with no new release, or apt stops accepting it. That needs no CI run: on the owner's Mac, `linux-repo.ts refresh --dir <the signed tree>` rewrites only `Date` and `Valid-Until` in each suite's Release (every hash it lists still holds) and signs the tree again, then `upload` sends it. For now that is the owner's hand step; whether the window grows or the refresh is automated is the owner's decision, still open.

The key is made once, by the owner: `linux-repo.ts key --generate` keeps the private half in the login Keychain and writes the public half to `moss-archive-keyring.asc`, to commit. `key --check` confirms they match. The private half is never written anywhere else.
