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
| Where the Linux repositories are hosted | `REPO_BASE_URL` and `REPO_BUCKET` in `scripts/release/linux-repo.ts` (R2 bucket, multipart access on the Mac for large packages) | `packages.waifucave.com` and `moss-packages` are proposals: neither exists. A beta goes without: people download the deb or rpm from the release |
| The hosted OAuth client document | the Worker in `infra/winter-oauth-client/`, served at the URL the SDK names as the client id; `bun scripts/check-cimd-live.ts` compares the live document with the committed one | deployed under its old name (live infrastructure keeps its name); confirm it is live before a release |
| The production sign-in project's values | the public `authUrl` and `anonKey` in `PRODUCTION_ACCOUNT_SETTINGS` (`packages/core/src/identity/account-config.ts`): a release build ignores the environment | set on 2026-12-09: `https://vdxauezsjjjpxsovmzjg.supabase.co` (waifucave.com's project: Discord, Google and email sign-in on) and its publishable key; the key's kind is pinned by `publicSignInKeyProblem`'s row in `account-config.test.ts`. The project's Redirect URLs must allow the app's loopback return, `http://127.0.0.1:*/callback**` |
| The Homebrew tap | a repository `waifucave/homebrew-moss` | written and pushed with git by hand (step 7 and "The tap and winget, on release day") |
| winget | a pull request to `microsoft/winget-pkgs` per app (`waifucave.MOSS`, `waifucave.MOSSCode`), from a person's own account, only after the release is published (the installer URL must work); the first one is reviewed by hand, later ones can use `wingetcreate` | submitted by hand; see "The tap and winget, on release day" |
| Windows code signing (later) | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD`, `MOSS_WIN_PUBLISHER` | not for the first release |

## The day of the beta

The whole day for version 1.111.1, by who does it. What each step checks is in [the steps, in order](#the-steps-in-order); this is the short way through them. The tag `v0.124.0` is taken by the app before MOSS, so the beta can't carry today's `VERSION`.

If the forwarder for webhooks (`hooks.waifucave.com`) is deployed by then, take back what says that it isn't: a line under "Known limits" in the notes, in both languages; one under "Webhooks" in `services/site/content/docs/routines.md`; a sentence each in `first-bot.md`, `overview.md` and `privacy.md` beside it; the "Webhook routines" row in `services/site/src/landing.ts`; and the row of `services/site/test/site.test.ts` that holds those pages to it.

Before, on any commit: the whole way without a release, a key or a tag, with the arm64 packages installed and started.

```sh
gh workflow run release-dry-run.yml --ref <branch> -f channel=beta
gh workflow run installer-smoke.yml --ref <branch>      # after it: both build through release.yml, one at a time on a branch
gh workflow run real-update.yml --ref <branch>
```

1. **The version, on a branch.** `releases/moss-notes/1.111.1.md` is written; read it once more.

   ```sh
   scripts/pinned-bun run version:bump:to 1.111.1
   git commit -am "MOSS 1.111.1" && git push
   ```

   The checks, then `main`. From here on everything is that one commit of `main`, in a clean checkout of its own: `git status --porcelain` is empty.
2. **The other systems, on GitHub.** It builds and publishes nothing.

   ```sh
   gh workflow run release.yml --ref main -f channel=beta
   gh workflow run android-release.yml --ref main -f key=none
   ```
3. **The Mac, on the release Mac** (the login keychain open; about half an hour and Apple's wait):

   ```sh
   scripts/pinned-bun install --frozen-lockfile
   scripts/pinned-bun scripts/release/feed-key.ts --check
   export MOSS_MAC_IDENTITY="Developer ID Application: <name> (<team>)" APPLE_KEYCHAIN_PROFILE=<the notary profile>
   scripts/pinned-bun scripts/release/build.ts --channel beta --sign
   ```
4. **Put together and looked at.** The release run has to have ended in success: the Windows files are kept before they are installed and checked, so they can be downloaded from a run that failed. In this block and step 6's the lines are chained with `&&`: paste each whole, and nothing after a line that fails runs.

   ```sh
   run="<the release run>" &&
   test "$(gh run view "$run" --json conclusion -q .conclusion)" = success &&
   in=~/moss-1.111.1 &&
   gh run download "$run" --dir "$in" -p 'moss-win-beta' -p 'moss-linux-x64-beta' -p 'moss-linux-arm64-beta' &&
   dirs="apps/desktop/out/dist,$in/moss-win-beta,$in/moss-linux-x64-beta,$in/moss-linux-arm64-beta" &&
   scripts/pinned-bun scripts/release/publish.ts --channel beta --from "$dirs" --dry-run --render-to "$in/render" &&
   scripts/pinned-bun scripts/release/publish.ts --channel beta --from "$dirs"
   ```
5. **The draft,** with the owner's yes. It signs the update files with the key in the keychain. Then install from the draft's own files on a Mac, a Windows PC and a Linux machine that aren't in use for anything else.

   ```sh
   scripts/pinned-bun scripts/release/publish.ts --channel beta --from "$dirs" --create-draft
   ```
6. **The Android files,** signed in the owner's terminal ([how](#android-the-apk-on-the-website)), into the same draft. They come after the name scan of step 4, so they get their own first. Give the signed folder's full path, without `~`:

   ```sh
   signed="<the signed folder>" &&
   scripts/pinned-bun -e 'import { runNameScan } from "./scripts/release/name-scan"; console.log(runNameScan(process.argv[1], { required: true }))' "$signed" &&
   gh release upload v1.111.1 "$signed/MOSS-1.111.1-android.apk" "$signed/MOSS-Code-1.111.1-android.apk" "$signed/SHA256SUMS-android.txt"
   ```
7. **Public.** The owner presses **Publish release** on GitHub, with **Set as a pre-release** ticked. The apps read GitHub's list of tags, ten a page and at most 100 pages, until they meet a version: tags pushed from then on hide it only once about a thousand are newer than it.
8. **The README and the site,** in one step each, on a branch; then `main`, then the deploy with the contact's file:

   ```sh
   scripts/pinned-bun scripts/release/say-released.ts --from "$dirs"
   scripts/pinned-bun scripts/release/say-released.ts --phones --from <the signed folder> --android-sha256 <its fingerprint> [--testflight-moss <link>] [--testflight-code <link>]
   cd services/site && MOSS_SITE_CONTACT=<the file> ../../scripts/pinned-bun run deploy
   ```

   The second line again, with the link, when Apple has agreed to an app. The iPhone's way is [further down](#iphone-and-ipad-testflight).

**The next beta** is the same with the next number. It is also the first real update: install the one before on each system, publish, and see each app bring it in.

Homebrew, winget and the apt and dnf repositories wait for the finished version.

## The steps, in order

Run from the repository root with the pinned Bun. Below, `B=scripts/pinned-bun`, `v` is the approved version without a leading v, and `c` is `latest` or `beta`. Stop on any failed check. Record the commit, run IDs, checksums and test results together.

1. **Owner** chooses the version, channel, date and destinations. Confirm the Linux domain and bucket before advertising them. Reserve the tap and arrange access to submit winget changes. Keep the site unreleased. Its version is the repository's `VERSION`.
2. **Release manager** prepares the reviewed change with `"$B" run version:bump:to "$v"` and real notes in `releases/moss-notes/$v.md` from the template. After owner approval and merge, use a clean checkout of that exact main commit. Check VERSION and both package versions, a frozen dependency install, the pinned plugin inputs, package access, free disk space, the private name guard, SIP and the signing inputs above. Run `"$B" scripts/check-cimd-live.ts`, `"$B" scripts/release/feed-key.ts --check` and `"$B" scripts/release/linux-repo.ts key --check`. Resolve failures before building. Never regenerate a missing signing key as a fix.
3. **Release manager** checks that [Installed update](../.github/workflows/real-update.yml) passed for this commit. It runs on `release/**` branches or by hand. Both apps must survive an upgrade, reinstall and rollback on each runner. The unsigned check downloads both packages from a local feed and uses the installers. It checks refusal of unsigned metadata and starts the two bundled Mac engines directly on separate runners. Only signed builds can prove the Mac engine switch and account continuity. Keep the signed update and real account checks in step 5. Then start the full **release** workflow on main with the approved channel and, independently, run `time "$B" scripts/release/build.ts --channel "$c" --sign` on the release Mac. Require green Mac, Windows, both Linux architectures and Linux repositories jobs, and the four that install and check the Windows files (`release · win, installed` with `rest`, `one-copy-over`, `one-copy-step` and `one-copy-alone`), two accepted notarizations for the disk images, stapling, verification and the name scan. Keep the local output intact, including the unpacked apps. Budget for the reported 28 minutes plus verification and service waits. Record staging, packaging, notarization and scanning times separately. Under 20 minutes is unproven. Only the local sign-only path overlaps packaging after the host helper is ready. It produces no release feeds.
4. **Release manager** downloads `moss-win-$c`, `moss-linux-x64-$c` and `moss-linux-arm64-$c` into separate folders. Verify each SHA256SUMS listing in its own folder and compare all BUILD-COMMIT files with the approved SHA. Set `dirs` to the comma-separated local `apps/desktop/out/dist` and those three folders. Exclude the unsigned CI Mac build. Keep `moss-linux-repo-$c` separately as `repo` and compare every deb and rpm there with its build. Run `"$B" scripts/release/publish.ts --channel "$c" --from "$dirs" --dry-run --render-to "$out"` in a fresh output folder. Inspect both apps, all four targets, feeds, notes, casks and manifests. Repeat without `--dry-run --render-to "$out"` for main ancestry, DMG and name checks. The sealed-core proof runs only at draft creation.
5. **Tester** uses disposable environments with saved test work. On Apple silicon, Windows x64, Ubuntu and Fedora x64 and arm64, install each app alone, then both in either order. Check first launch, one shared engine, login, a bot, a coding session and a plugin. Test an older supported copy beside the candidate. Start an update with a reply running and an unsaved edit, then save and finish. Check a single restart and resumed work. Interrupt download, exhaust staging space and restart during placement separately. Reopen after restoring space and network. Check bot history, sessions, settings and pairing. Update just one paired environment, test both directions, then update the other. Remove one app and reopen the other, then [remove both and reinstall with data kept](../services/site/content/docs/uninstall.md). Record any missing platform proof. A first public version has no previous public feed to upgrade from. Rehearse with the [test twins](claude/release.md) and repeat on the first real update.
6. **Owner** alone authorizes `"$B" scripts/release/publish.ts --channel "$c" --from "$dirs" --create-draft`. Confirm sealed-core proof, draft target, release notes, prerelease flag, filenames and signature companions. If interrupted, inspect the existing draft and compare all files before proceeding. Publish manually only after review. Verify the public tag, downloads, hashes and channel from a clean environment. A beta does not advance stable. For promotion, preview `"$B" scripts/release/publish.ts --promote "$v"`, then add `--yes` with approval. Confirm latest feeds and signatures alongside beta. A fresh install of promoted bytes can inherit beta.
7. **Linux maintainer** uses the matching repository tree. For promotion first use `"$B" scripts/release/linux-repo.ts promote --from "$repo" --out "$stable" --version "$v"` and use the new tree. Run `"$B" scripts/release/linux-repo.ts sign --dir "$repo"`, then `upload --dir "$repo"` with the same script. Verify bucket, package order, suites and dates before adding `--yes` with owner approval. For large packages supply the [R2 multipart settings](../packaging/linux/README.md) privately. Test apt and dnf refresh and installation of both apps on both architectures. Retain the last working signed tree. Schedule `refresh --dir "$repo"` and upload before fewer than seven days remain in each live suite’s 30-day window.
8. **Tap maintainer and owner** follow the steps below for a public stable release. **Site maintainer** verifies the public links before setting the released state (the contact's file first, [outside the repository](../services/site/README.md#who-answers-for-the-privacy-policy): the privacy policy names who answers for it). Enable each package manager only after both installs work. If a release breaks, halt promotion, keep the old packages available and prepare a newer fixed release. Withdrawing an offer cannot downgrade updated copies. For a manual rollback, save work and back up the home first, stop the engine, restore matching apps and follow the [recovery instructions](../services/site/content/docs/install.md#updates). Check data compatibility before reopening. Never use Erase everything to roll back.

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

What is still missing before the first beta, and who does it, is in [phone-beta.md](phone-beta.md).

### Check the candidate

Work from the repository root in a clean checkout of the approved commit. Record the output of `git rev-parse HEAD` and `cat VERSION`. Use that same commit for GitHub Actions, the local signing scripts and the website. Both phones read the version from this file. Both derive build numbers from the clock in whole minutes. Leave at least a minute between candidates and unset any test override of `MOSS_BUILT_AT`.

Before handing out a build, install each app on its own on an unpaired device. With the network off, tap **Try a demo**. In MOSS, ask Poppy “What is on my list today?” and then “Write to the hotel and ask for a late checkout”. Try both answers to the card by sending the request twice. Send “Set up the weather forecast”: a card asks for a key. Type any made-up word and press **Save**; its name stays in the chat, the word does not. In Settings, **Approval level** has two choices. With **Fully automatic**, the message to the hotel goes without a card. Turn off **Train fares** in Plugins and check that the morning routine stops. Library starts empty. In MOSS Code, send “Add a dark mode”, open **Make the start page faster** from the side panel, then ask “Run the tests” and “Delete the old build folder”. Check the card, Files, Changes and Options. Open the chat **A name for the small boat** and export it: on an iPhone under Options, on Android in the menu. The screen and voice pages explain how to pair. **Leave the demo** returns to the first screen. Reopen it and check that the changes are gone.

### Before the first build

1. Ask Apple whether the built-in demo and pairing film are enough for review. The demo has no live screen, voice connection or real file access. Follow [App Review guideline 2.1](https://developer.apple.com/app-store/review/guidelines/#app-completeness) and prepare a test environment with invented data if Apple needs access to those features.
2. Record the film of the real pairing after the list of scenes, on a test computer. It goes with the review notes, and Google asks for one of the foreground service.

### iPhone and iPad: TestFlight

Use a Mac with Xcode 27 selected, the Apple Developer account signed in to Xcode, Python 3, Rust via rustup and a clean checkout of the approved commit on `main`. Confirm that `phones.appleTeamId` in `services/site/site.json` matches the signing team. The project generator and Rust targets are fetched by the scripts. Allow space for both archives. Run `apps/ios/Scripts/release.sh --unsigned` to check the archives without signing.

1. appstoreconnect.apple.com → **Business**: accept an agreement that waits, and see that the EU trader statement is given.
2. developer.apple.com → **Identifiers**: register `com.waifucave.moss.ios` and `com.waifucave.moss.code.ios` each with Associated Domains on.
3. App Store Connect → **Apps** → **+** → **New app**, twice: iOS, the shop text's name, primary language English (U.S.), the identifier from step 2, SKU `moss-ios` and `moss-code-ios`.
4. In both apps, **App Privacy**: the policy's address `https://moss.waifucave.com/privacy/`, and the answers written for it. The site has to be deployed with that page first.
5. Run `apps/ios/Scripts/release.sh --check`. Xcode signs in and may create certificates, identifiers and profiles. Check the two signed archives and exported IPAs under the new `dist/ios-release-*` directory. This step sends no build to App Store Connect.
6. Check that `git status --porcelain` is empty. Run `apps/ios/Scripts/release.sh` in a terminal. It makes fresh archives. Verify the commit, version and team before typing `yes`. The two uploads happen in sequence. Check which arrived if the second fails.
7. For each processed build in App Store Connect → TestFlight, answer the export compliance questions. MOSS includes encryption outside the operating system. Follow [Apple’s documentation process](https://developer.apple.com/help/app-store-connect/manage-app-information/determine-and-upload-app-encryption-documentation/) for the intended territories, including France where applicable.
8. Under **Test Information**, supply the beta description, feedback email, review contact, demo instructions and the film. State what needs a paired environment. Include Apple’s approval if granted. See [Test information](https://developer.apple.com/help/app-store-connect/test-a-beta-version/provide-test-information/).
9. Create an **Internal Testing** group first. Add yourself and the build. Install both apps, pair and send a message.
10. Create an **External Testing** group, add the build, enter what to test and submit for beta review. After approval, enable the group’s **Public Link**. Check the link on another device. Repeat for the other app. See [Invite external testers](https://developer.apple.com/help/app-store-connect/test-a-beta-version/invite-external-testers/).
11. Record the public links in `services/site/site.json` under `phones.apple.moss` and `phones.apple.code`. Keep `phones.state` at `unreleased` until the Android files below are available. The website always shows both APK buttons when the phone section is released.

### Android: the APK on the website

Use a JDK with `keytool`, recent Android SDK Build Tools with `apksigner` and `zipalign` on PATH or under `ANDROID_HOME/build-tools`, a password manager and a second safe place. Keep the signing key and downloaded files outside the checkout.

1. Make the one key for both apps, once: `keytool -genkeypair -v -keystore ~/moss-android.keystore -alias moss -keyalg RSA -keysize 4096 -validity 10950 -dname "CN=MOSS"`. It asks for a password. What stands behind `CN=` is public in every copy of the app, so no person's name goes there.
2. Put the keystore and its password in two safe places before anything is signed. Without it no installed copy can ever be updated.
3. In GitHub Actions choose **Android release** → **Run workflow** on `main` with `key` set to `none`. Confirm the run’s commit matches your checkout. Download `moss-android-unsigned` from that run and unpack it to a new directory. Its `unsigned/` holds `moss-unsigned.apk` and `moss-code-unsigned.apk`. Keep the two unsigned `.aab` files in `bundles/` for Google Play.
4. From the repository root, set `input` to the unpacked directory and `out` to a new empty directory. Run the following in a terminal. The script asks for the password, aligns and verifies both APKs, checks that their certificates match and prints the certificate fingerprint.

   ```sh
   input="$HOME/Downloads/moss-android-unsigned"
   out="$HOME/Downloads/moss-android-$(cat VERSION)"
   MOSS_ANDROID_KEYSTORE="$HOME/moss-android.keystore" MOSS_ANDROID_KEY_ALIAS=moss \
     apps/android/scripts/sign-release.sh "$input/unsigned" "$out"
   (cd "$out" && shasum -a 256 -c SHA256SUMS-android.txt)
   ```

5. Put the uppercase, colon-separated certificate fingerprint in the array `phones.androidSha256` in `services/site/site.json`. This is the signing certificate’s fingerprint. Each APK has its own file checksum.
6. Install both signed files on Android 8 or later. Pair, send a message and confirm a later build with the same key installs over the first and keeps the pairing.
7. Attach the three files from `out` to the GitHub release tagged `v<version>`. For example, with `VERSION` equal to `1.111.1`, the release is `v1.111.1` and the files are `MOSS-1.111.1-android.apk`, `MOSS-Code-1.111.1-android.apk` and `SHA256SUMS-android.txt`. Verify downloads against the checksums before enabling the site. Keep the same names at each release, substituting that release’s version.
8. Have the contact's file ready, outside the repository, with a name, an email address and the day ([how](../services/site/README.md#who-answers-for-the-privacy-policy)). Set `phones.state` to `released` in the approved site change. Run `(cd services/site && MOSS_SITE_CONTACT=<the file> ../../scripts/pinned-bun run check)`, then the same with `run deploy`. After deployment verify `/#phones`, `/privacy/`, `/.well-known/assetlinks.json` and `/.well-known/apple-app-site-association`. Check each app’s link and both APK downloads. A blank Apple link displays “Not out yet”.

Check [Android developer verification](https://developer.android.com/developer-verification) for the distribution channel and regions. Register both package names with the release certificate where required.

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
