# A real release: what is supplied and done by hand

Scripts make every file of a release and check it; nothing in the repo signs with a key it does not hold, publishes, tags, or submits anywhere
on its own. This page lists what a person must supply, and the order of the steps. The files of a release are the artifact table's
(`scripts/release/artifacts.ts`); how the two apps are built from one stage is in [claude/release.md](claude/release.md#one-release-two-apps).

## What a release holds (one version, both apps)

| System | MOSS Code | MOSS | Both |
| :- | :- | :- | :- |
| macOS (Apple silicon) | `MOSS-Code-<v>.dmg`, `MOSS-Code-<v>-mac.zip`, `latest-mac.yml`, `beta-mac.yml` | `MOSS-<v>.dmg`, `MOSS-<v>-mac.zip`, `moss-latest-mac.yml`, `moss-beta-mac.yml` | the engine `moss-core-<v>-darwin-arm64`, plain Bun for plugins, the bundled plugins' tarball, each with its update files |
| Windows (x64) | `MOSS-Code-Setup-<v>.exe`, `latest.yml`, `beta.yml` | `MOSS-Setup-<v>.exe`, `moss-latest.yml`, `moss-beta.yml` | the same engine files for `windows-x64` |
| Linux (x64 and arm64) | `moss-code_<v>_<amd64\|arm64>.deb`, `moss-code-<v>.<x86_64\|aarch64>.rpm`, `MOSS-Code-<v>-<x86_64\|arm64>.AppImage`, `latest-linux.yml`, `latest-linux-arm64.yml` (and `beta-`) | `moss_<v>_<arch>.deb`, `moss-<v>.<arch>.rpm`, `MOSS-<v>-<arch>.AppImage`, `moss-latest-linux.yml`, `moss-latest-linux-arm64.yml` (and `moss-beta-`) | the same engine files for `linux-x64` and `linux-arm64` |

Each app carries the engine and the bundled tree. The background host is in every package: MOSS Code is the host (its own executable);
MOSS carries MOSS Code's app as `resources/host/moss-host[.exe]` on Windows and Linux, and `MOSS Host.app` on macOS. A latest release also
writes the beta update files, so beta users see it. Windows ships unsigned at first (SmartScreen names no publisher); macOS is Developer ID
signed and notarized; the Linux packages are unsigned and their repositories' metadata is signed.

## What a person supplies (none of it is in the repo or CI)

| Thing | Where it lives | State today |
| :- | :- | :- |
| Developer ID Application certificate of MOSS's team | the login Keychain; `MOSS_MAC_IDENTITY` names it ("Developer ID Application: name (TEAMID)") | the release manager's |
| Notarization profile | `xcrun notarytool store-credentials`; `APPLE_KEYCHAIN_PROFILE` names it | the release manager's |
| The update feed's Ed25519 key | the login Keychain, item `com.waifucave.moss.core.release` / `update-feed-ed25519`; the public half in `packages/update-feed/src/key.ts` | made on 2026-12-08: the public half is committed in `key.ts` and every build from then on carries it; the private half exists only in the release manager's login Keychain (with a second copy in a password manager). Losing it means installed copies can never update again |
| The Linux repositories' OpenPGP key | the login Keychain, item `com.waifucave.moss.core.release` / `linux-repo-openpgp`; the public half in `packaging/linux/moss-archive-keyring.asc` | made on 2026-12-08: `packaging/linux/moss-archive-keyring.asc` is committed; the private half exists only in the release manager's login Keychain. See "The Linux repositories' key" below |
| Where the Linux repositories are hosted | `REPO_BASE_URL` and `REPO_BUCKET` in `scripts/release/linux-repo.ts` (R2 bucket, multipart access on the Mac for large packages) | placeholders, not chosen yet |
| The hosted OAuth client document | the Worker in `infra/winter-oauth-client/`, served at the URL the SDK names as the client id; `bun scripts/check-cimd-live.ts` compares the live document with the committed one | deployed under its old name (live infrastructure keeps its name); confirm it is live before a release |
| The production sign-in project's values | the public `authUrl` and `anonKey` in `PRODUCTION_ACCOUNT_SETTINGS` (`packages/core/src/identity/account-config.ts`): a release build ignores the environment | set on 2026-12-09: `https://vdxauezsjjjpxsovmzjg.supabase.co` (waifucave.com's project: Discord, Google and email sign-in on) and its publishable key; the key's kind is pinned by `publicSignInKeyProblem`'s row in `account-config.test.ts`. The project's Redirect URLs must allow the app's loopback return, `http://127.0.0.1:*/callback**` |
| The Homebrew tap | a repository `waifucave/homebrew-moss` | written and pushed with git by hand (step 7 and "The tap and winget, on release day") |
| winget | a pull request to `microsoft/winget-pkgs` per app (`waifucave.MOSS`, `waifucave.MOSSCode`), from a person's own account, only after the release is published (the installer URL must work); the first one is reviewed by hand, later ones can use `wingetcreate` | submitted by hand; see "The tap and winget, on release day" |
| Windows code signing (later) | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `MOSS_WIN_PUBLISHER` | not for the first release |

## The steps, in order

Run from the repository root with the pinned Bun. Below, `B=scripts/pinned-bun`, `v` is the approved version without a leading v, and `c` is `latest` or `beta`. Stop on any failed check. Record the commit, run IDs, checksums and test results together.

1. **Owner** chooses the version, channel, date and destinations. Confirm the Linux domain and bucket before advertising them. Reserve the tap and arrange access to submit winget changes. Keep the site unreleased. Its version is the repository's `VERSION`.
2. **Release manager** prepares the reviewed change with `"$B" run version:bump:to "$v"` and real notes in `releases/moss-notes/$v.md` from the template. After owner approval and merge, use a clean checkout of that exact main commit. Check VERSION and both package versions, a frozen dependency install, the pinned plugin inputs, package access, free disk space, the private name guard, SIP and the signing inputs above. Run `"$B" scripts/check-cimd-live.ts`, `"$B" scripts/release/feed-key.ts --check` and `"$B" scripts/release/linux-repo.ts key --check`. Resolve failures before building. Never regenerate a missing signing key as a fix.
3. **Release manager** starts the full **release** workflow on main with the approved channel and, independently, runs `time "$B" scripts/release/build.ts --channel "$c" --sign` on the release Mac. Require green Mac, Windows, both Linux architectures and Linux repositories jobs, two accepted notarizations for the disk images, stapling, verification and the name scan. Keep the local output intact, including the unpacked apps. Budget for the reported 28 minutes plus verification and service waits. Record staging, packaging, notarization and scanning times separately. Under 20 minutes is unproven. Only the local sign-only path overlaps packaging after the host helper is ready. It produces no release feeds.
4. **Release manager** downloads `moss-win-$c`, `moss-linux-x64-$c` and `moss-linux-arm64-$c` into separate folders. Verify each SHA256SUMS listing in its own folder and compare all BUILD-COMMIT files with the approved SHA. Set `dirs` to the comma-separated local `apps/desktop/out/dist` and those three folders. Exclude the unsigned CI Mac build. Keep `moss-linux-repo-$c` separately as `repo` and compare every deb and rpm there with its build. Run `"$B" scripts/release/publish.ts --channel "$c" --from "$dirs" --dry-run --render-to "$out"` in a fresh output folder. Inspect both apps, all four targets, feeds, notes, casks and manifests. Repeat without `--dry-run --render-to "$out"` for main ancestry, DMG and name checks. The sealed-core proof runs only at draft creation.
5. **Tester** uses disposable environments with saved test work. On Apple silicon, Windows x64, Ubuntu and Fedora x64 and arm64, install each app alone, then both in either order. Check first launch, one shared engine, login, a bot, a coding session and a plugin. Test an older supported copy beside the candidate. Start an update with a reply running and an unsaved edit, then save and finish. Check a single restart and resumed work. Interrupt download, exhaust staging space and restart during placement separately. Reopen after restoring space and network. Check bot history, sessions, settings and pairing. Update just one paired environment, test both directions, then update the other. Remove one app and reopen the other, then [remove both and reinstall with data kept](../services/site/content/docs/uninstall.md). Record any missing platform proof. A first public version has no previous public feed to upgrade from. Rehearse with the [test twins](claude/release.md) and repeat on the first real update.
6. **Owner** alone authorizes `"$B" scripts/release/publish.ts --channel "$c" --from "$dirs" --create-draft`. Confirm sealed-core proof, draft target, release notes, prerelease flag, filenames and signature companions. If interrupted, inspect the existing draft and compare all files before proceeding. Publish manually only after review. Verify the public tag, downloads, hashes and channel from a clean environment. A beta does not advance stable. For promotion, preview `"$B" scripts/release/publish.ts --promote "$v"`, then add `--yes` with approval. Confirm latest feeds and signatures alongside beta. A fresh install of promoted bytes can inherit beta.
7. **Linux maintainer** uses the matching repository tree. For promotion first use `"$B" scripts/release/linux-repo.ts promote --from "$repo" --out "$stable" --version "$v"` and use the new tree. Run `"$B" scripts/release/linux-repo.ts sign --dir "$repo"`, then `upload --dir "$repo"` with the same script. Verify bucket, package order, suites and dates before adding `--yes` with owner approval. For large packages supply the [R2 multipart settings](../packaging/linux/README.md) privately. Test apt and dnf refresh and installation of both apps on both architectures. Retain the last working signed tree. Schedule `refresh --dir "$repo"` and upload before fewer than seven days remain in each live suite’s 30-day window.
8. **Tap maintainer and owner** follow the steps below for a public stable release. **Site maintainer** verifies the public links before setting the released state (`contact` in `site.json` first: the privacy policy names who answers for it). Enable each package manager only after both installs work. If a release breaks, halt promotion, keep the old packages available and prepare a newer fixed release. Withdrawing an offer cannot downgrade updated copies. For a manual rollback, save work and back up the home first, stop the engine, restore matching apps and follow the [recovery instructions](../services/site/content/docs/install.md#updates). Check data compatibility before reopening. Never use Erase everything to roll back.

## The tap and winget, on release day

Do this only after the release is published on GitHub (step 5): the casks and the installer URLs point at its files. Both apps are checked
for format by the `package-manifests` workflow, but only a real release shows that Homebrew and winget accept the files.

1. Make the folders: `bun scripts/release/package-manifests.ts --version <v> --release-date <YYYY-MM-DD> --from <the folders holding the release's files> --out ~/moss-package-manifests-<v>`
   (or `--sums <listing>` with a `shasum -a 256` listing of the release's files). It refuses a non-empty `--out`.
2. Open `<out>/tap/Casks/moss.rb` and `moss-code.rb`: each says `version "<v>"` and a 64-digit `sha256`.
3. Clone the tap: `git clone https://github.com/waifucave/homebrew-moss`.
4. Copy `<out>/tap/Casks/` and `<out>/tap/README.md` into the clone, `git add Casks README.md`, commit ("moss <v>"), and `git push`.
5. Check both with `brew install --cask waifucave/moss/moss waifucave/moss/moss-code` on a Mac you can spare (never the one that holds your bots).
6. winget: sign in to GitHub with your own account. The first pull request asks you to sign Microsoft's Contributor License Agreement
   (the `microsoft-github-policy-service` comment links to https://cla.opensource.microsoft.com/); sign it once and comment `@microsoft-github-policy-service agree`.
7. Fork `https://github.com/microsoft/winget-pkgs` and clone the fork (it is large: `git clone --depth 1`), then `git checkout -b waifucave.MOSS-<v>`.
8. Copy `<out>/winget-pkgs/manifests/w/waifucave/MOSS/<v>/` to `manifests/w/waifucave/MOSS/<v>/` in the clone (the same path, three files).
9. On a Windows PC (a Windows Sandbox is best): `winget validate --manifest manifests\w\waifucave\MOSS\<v>`. Fix and render again if it fails.
10. Commit ("New version: waifucave.MOSS version <v>"), push the branch, and open one pull request to `microsoft/winget-pkgs`: ONE pull request per app per version.
11. Repeat steps 7 to 10 for `MOSSCode` with its own branch (`waifucave.MOSSCode-<v>`) and its own pull request.
12. Watch both pull requests. Their checks run on their own: the manifest is validated against the schema, the installer URL is fetched and its SHA-256 compared,
    the installer is scanned, and it is installed on a test machine. A failing check names the label to fix (a wrong hash, a URL that does not work, an installer
    that does not run silently); fix it by pushing to the same branch. A moderator then reviews and merges; the first submission of a package takes longest.
13. After a merge, `winget install waifucave.MOSS` and `winget install waifucave.MOSSCode` work from the next index refresh. Turn on `release.winget` and `release.homebrew` in
    `services/site/site.json` when each is live.

## The phones

The desktop apps have to be public first: alone, a phone app shows only its demo. Then three ways out, each on its own: TestFlight for iPhone and iPad, a signed APK on the website for Android, Google Play later. What the shops ask for in words and
pictures is written before (names, descriptions, the reviewer's steps, privacy answers); the owner reads it, changes it and pastes it.

### Before the first build

1. Send Apple the short request about the demo (the text is written), and wait for the answer. If it is no, prepare a test computer with made-up content instead.
2. Record the film of the real pairing after the list of scenes, on a test computer. It goes with the review notes, and Google asks for one of the foreground service.

### iPhone and iPad: TestFlight

At hand: an Apple Developer account, a Mac with Xcode 27 signed in to it, Rust, and a clean checkout of the approved commit on `main`.

1. appstoreconnect.apple.com → **Business**: accept an agreement that waits, and see that the EU trader statement is given.
2. developer.apple.com → **Identifiers**: register `com.waifucave.moss.ios` and `com.waifucave.moss.code.ios` each with Associated Domains on.
3. App Store Connect → **Apps** → **+** → **New app**, twice: iOS, the shop text's name, primary language English (U.S.), the identifier from step 2, SKU `moss-ios` and `moss-code-ios`.
4. In both apps, **App Privacy**: the policy's address `https://moss.waifucave.com/privacy/`, and the answers written for it. The site has to be deployed with that page first.
5. In a terminal at the repository's root: `apps/ios/Scripts/release.sh --check`. It archives both apps signed and looks at them. No app is sent, but Xcode signs in to Apple for it and may make certificates, identifiers and profiles in your team's account. (`--unsigned` asks Apple nothing.)
6. The same without `--check`. It says what it will send and waits for a yes.
7. App Store Connect → each app → **TestFlight**, once the build is there (minutes to an hour): answer the encryption question. MOSS uses standard encryption beside the system's own. Until Apple has given a code for the papers, the question comes with every build; the code then goes into `project.yml` as `ITSEncryptionExportComplianceCode`.
8. For France, Apple asks for the French encryption declaration as well. Leave France out until it is there.
9. **Test Information**: what to test, a contact, and the reviewer's steps. If Apple has approved the demo, say so there.
10. **Internal testing**: add yourself, install both on your own iPhone, pair, send a message.
11. **External testing** → a new group → add the build → **Submit for review**. A person at Apple looks at it, usually within days.
12. After the yes: turn on the group's **Public link**, put both links into `services/site/site.json` (`phones.apple`), and set `phones.state` with the site's next deploy.

Every upload needs a build number of its own: `release.sh` takes it from the clock. A test build ends after 90 days.

### Android: the APK on the website

At hand: the Android command-line tools (`apksigner`, `zipalign`, `keytool`), a password manager, a second safe place.

1. Make the one key for both apps, once: `keytool -genkeypair -v -keystore ~/moss-android.keystore -alias moss -keyalg RSA -keysize 4096 -validity 10950`. It asks for a password and a name; the name is public in every copy of the app.
2. Put the keystore and its password in two safe places before anything is signed. Without it no installed copy can ever be updated.
3. GitHub → the repository → Actions → **Android release** → **Run workflow** on `main` with key `none`: it builds and checks both apps, unsigned. Download the artifact: the APKs are in `unsigned`, Google Play's bundles in `bundles`.
4. In a terminal: `MOSS_ANDROID_KEYSTORE=~/moss-android.keystore MOSS_ANDROID_KEY_ALIAS=moss apps/android/scripts/sign-release.sh <the unsigned folder> <an empty folder>`. It asks for the password, checks that one key signed both, and prints the checksums and the certificate's SHA-256.
5. Put that certificate's SHA-256 into `services/site/site.json` (`phones.androidSha256`), so a pairing link opens in the app.
6. Install both on an Android phone, pair, send a message. Install the next version over it once before you announce the first.
7. Add the two `.apk` files and `SHA256SUMS-android.txt` to the GitHub release of the same version, then set `phones.state` to `released` and deploy the site.

The workflow can sign too, on `main` alone, with the secrets `MOSS_ANDROID_KEYSTORE_BASE64`, `MOSS_ANDROID_KEYSTORE_PASSWORD` and `MOSS_ANDROID_KEY_ALIAS`. Then GitHub holds the key. Signing by hand keeps it with you.

Google has begun to check who makes an app: since 30 September 2026 in four countries and for named shops, worldwide from 2027 and then for copies from a website too. Register the maker and both package names in the Android Developer Console before that.

### Google Play, later

At hand: a Google Play developer account in the company's name (with its D-U-N-S number), the same keystore.

1. Play Console → **Create app**, twice: names, English (United States), app, free.
2. **App signing**: choose to use your own key, and give it the one the website's copies have. Otherwise nobody can go from one to the other without pairing again.
3. Fill in **App content**: privacy policy, app access (the reviewer's steps), ads (none), content rating, target age 13 and over, data safety, and the declaration for the foreground service (`remoteMessaging`: it keeps the link to the person's own computer).
4. **Reporting AI answers**: Google asks for it. Decide where reports go (`reportAddress` in `phone-release.json`, an `https://` address) before the build that goes to Play.
5. The workflow's artifact also holds both app bundles (`.aab`), unsigned. Sign each with `jarsigner -keystore ~/moss-android.keystore <file> moss`, upload it to **Internal testing** first, then to an open test.
6. Put both addresses into `services/site/site.json` (`phones.play`).

### What the owner decides, each in one place

`apps/ios/Packages/MossPhoneKit/Sources/MossPhoneKit/Resources/phone-release.json` holds it for both systems: `reportAddress` (empty: nothing can be reported), `privacyPolicy`, `demo` (`false`: no "Try a demo" and no way into it). With a report address set, the iPhone's privacy manifest has to name what is sent; `release.sh` says so.

## The Linux repositories' key

`packaging/linux/moss-archive-keyring.asc` is the repositories' PUBLIC key; the key pair was made on 2026-12-08 and the file is
committed. Nothing may ship Linux packages without it (people verify the apt and dnf repositories against it, and `sign` and `upload`
refuse without it). To make it, once, on the release manager's Mac (login Keychain unlocked, never in CI):

1. `bun scripts/release/linux-repo.ts key --generate`: makes an OpenPGP Ed25519 key, keeps the private half in the login Keychain item above, and
   writes the public half to `packaging/linux/moss-archive-keyring.asc` (it refuses if that file already exists: replacing it is a key rotation).
2. Commit that one file and merge it to `main` BEFORE the release's build. `bun scripts/release/linux-repo.ts key --check` confirms the Keychain's
   key is the committed one.
3. The file is served at `<REPO_BASE_URL>/moss-archive-keyring.asc` (`packaging/linux/README.md` has the install lines); upload it with the
   repositories.

Where the build says so: `build-packages.ts` prints a NOTE that the key is missing, and with `--require-keyring` (the release workflow passes it)
it stops before building; `publish.ts` (the real plan) refuses a release holding a deb or an rpm; its dry run prints the same reason as a note.

## What the dry run proves, and what only a real release can

Proven without publishing (`scripts/release/dry-run.test.ts`, on a fixture folder of fake artifacts for every system, and by step 4 on the
real files): both apps' files are all there for every system and channel, each update file names only its own app's files and their sizes and
hashes, one commit across the systems, MOSS's feed names never collide with MOSS Code's, the casks and manifests render with the real checksums,
and nothing outside the folder is called. Only a real release proves: the signatures and notarization, the sealed core on the Mac, the name scan
over the signed apps, `gh` creating the draft, the tag, that an installed app finds, verifies and installs its update from the published files,
that the tap and winget accept the files, and that a Windows installer runs on a person's PC past SmartScreen.
