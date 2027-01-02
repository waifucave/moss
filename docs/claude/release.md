# Versions and releases

*Read this before you change the version, the release scripts or what a package holds. How a real release is made, step by step, is in [release-by-hand.md](../release-by-hand.md).*

## Versions

- `VERSION` is the one place. Everything else that carries it is written by a script; never edit it by hand.
- The form is `#.###.#`: a first digit, a three-digit counter for features, one digit for fixes (`scripts/version-lib.ts`).

```sh
bun run version:bump                # a fix: last digit +1
bun run version:bump:feature        # a feature: counter +1, last digit 0
bun run version:bump:to 1.111.1     # an exact, newer version
bun run version:sync                # write VERSION into the files that carry it
```

- The older computer use's helper has a version of its own, `apple/ComputerUse/VERSION`.
- **`scripts/release.ts` is not MOSS's release.** It made the retired Mac app, and refuses to run (`scripts/held-scripts.ts`). MOSS's is `scripts/release/`.

## One release, two apps

`scripts/release/build.ts` builds **both** apps of a release in every mode, MOSS Code (`apps/desktop`) and MOSS (`apps/moss`), from one stage: one engine binary and sidecars, one bundled tree, one host helper. There is no flag for one app alone. Before anything is built, both `package.json` versions must equal `VERSION`. After packaging, the build checks byte for byte that the two apps' `Resources/daemon` and `Resources/plugins` match. It also checks that both `Contents/Frameworks/MOSS Host.app` hold MOSS Code's own `app.asar` (the host is MOSS Code's main process), and that each helper's Info.plist names its own asar's integrity (`scripts/release/two-apps.ts`).

How the helper gets into both apps:
- MOSS Code's afterPack (`apps/desktop/scripts/host-helper.mjs`) makes the helper and stashes a copy in `apps/desktop/out/host-helper`.
- MOSS's afterPack (`apps/moss/scripts/host-helper.mjs`) carries that copy in before MOSS is signed.

On a signed build, each app must meet its own requirement (`appRequirement(…, "code" | "moss")`), and each helper must meet the engine's `hostRequirement`.

Where the outputs go:
- MOSS's dmg, zip and `MOSS.app` land beside MOSS Code's in the build's folder.
- MOSS's update files carry MOSS's own names in the same GitHub release (`moss-latest-mac.yml`, `moss-beta-mac.yml`; `MOSS_APP_FEED_PREFIX` in packages/update-feed).
- MOSS's updater (`@waifucave/moss-app-release/updater`, `feedPrefix`) reads only those files.

`publish.ts` uploads and signs both apps' files from the artifact table (`scripts/release/artifacts.ts`); Linux packages (`scripts/build-packages.ts`) build both apps; on Windows and Linux MOSS carries MOSS Code's app as the host (`resources/host/moss-host[.exe]`), so a MOSS-only install has one. Homebrew casks and winget manifests for both apps are rendered from the release's own checksums (`publish.ts --dry-run --from <dirs> --render-to <out>`).

## Rolling back across a schema bump
A release that raises `RUNTIME_STATE_SCHEMA_VERSION` (the Cowork tables arrived in v8 to v17; v18 added the session binding, v19 the session reservations, v20 the export content binding, v21 the stable guest uids and cold-resume records; it is v21 now) cannot be undone by installing the older app: the older build refuses the newer store (`newer-schema`). A revert release reverts the feature, never the schema. The user-facing way back is `moss migrate --cowork-schema --rollback` with the newer CLI and the daemon stopped, before installing the older app (it accepts v8..v21, drops only empty Cowork tables and refuses with `cowork-data-present` if one holds a row); a store left at v18, v19 or v20 by an intermediate build needs the same step. Put that line in the release notes of any release that bumps the schema (see `docs/RELEASE-NOTES-cowork-schema.md`; what each version adds: [settings-and-migrations.md](./settings-and-migrations.md#runtime-state-schema-v21-and-the-way-back)).

## The signed try of both apps

It proves what only a signed build can, on a Mac whose login keychain holds the Developer ID. Nothing is notarized or published.

From a clean checkout of the commit you try:

```sh
df -g /                                  # each app is several hundred MB; the twin pair doubles it
scripts/try/run.sh <commit> <out> --runs 0 --cold-start 0 --upgrade-from 3a3e247e3 --twin-only   # the upgrade pair alone
scripts/try/run.sh <commit> <out> --runs 1 --cold-start 0 --upgrade-from 3a3e247e3              # the full try
scripts/try/run.sh <commit> <out> --runs 0 --cold-start 0 --twin-only --keep-twin <dir>           # only build the test twin pair and keep it, to re-run packaged units against it
```

What each step proves:

| Step | Proves |
| :- | :- |
| `release/build.ts --sign --no-notarize` (run.sh step 1) | Both apps Developer ID signed and hardened, never notarized. Each app meets its own requirement, as the engine's caller check reads it. Each `MOSS Host.app` meets the engine's host requirement (the check the engine makes before Launch Services starts the host). One engine, tree and helper code in both apps. |
| `scripts/try/verify.sh <copy> <checkout> --sign-only` (step 2) | Statically, for each app: its signature, fuses and opening entitlements, the unpacked screen add-on signed by the team, the dmg's app equal to the built app, and both apps on one release (version, `daemon/` and `plugins/` the same, both helpers the same code and meeting the host requirement). |
| `release/build.ts --test-build` (step 3) | The test twin pair (`MOSS-Code-<v>-TEST.*`, `MOSS-<v>-TEST.*`). |
| `scripts/acceptance/run.ts --app <MOSS Code.app> --units <packagedUnitIds()> --moss-app <MOSS.app>` (step 4, under `watch.sh`) | MOSS Code's chain, `release` and the other units, packaged, named with `--units` (`shards.ts` `packagedUnitIds`: a run with no `--units` is the table from before the split). The `moss` unit runs the packaged MOSS in a home of its own. The upgrade's new half takes `--moss-app` too. The chain's driver says hello as the CLI on a packaged core, so a row that needs an `app` hello from the run says what the packaged core answered; the `moss` unit is the exception: its driver and its second (MOSS Code's) connection say hello as the `app`, through the test-marked core's one-pid seam (`MOSS_TEST_APP_PEER_PID`, `platform/peer-signature.ts`, compiled out of a real build), because that unit's rows read the router's places and sign as a second program. `--moss-app` must be the same release as `--app`, or the run stops. |
| `--upgrade-from 3a3e247e3` (step 5) | From the last build before the rename: its twin runs with `--keep-state`, then this MOSS Code twin offers the copy of the old home at first start. The old app and home are never touched. |

What only this signed run proves, and no unit test can:
- the host helper's signature against `hostRequirement`;
- the engine's signature check of the home's engine before an app starts it (`engine install`'s `unsafe`);
- the `release` unit;
- each packaged app's hello passing the caller check as its own program.

The `host` units cannot run packaged. A dist core ignores `MOSS_HOST_COMMAND`, and a test-marked core never starts a host through the OS. They stay source-only (`--units host`).

### The feed step (in the upgrade pair)

With `--upgrade-from`, the old twin updates itself to this try's twin through the real updater before the upgrade rows run, as the last three rows of `upgrade-new`'s table:
- **find**: the old twin reads the try's update file and its signature from the try's own feed on 127.0.0.1;
- **download and check**: it downloads the new zip and checks it (the update file's signature under the try's key, the zip's SHA-512, the updater's own signature check of the new app);
- **replace on quit**: it installs as it quits, and the installed bundle's `app.asar` and `moss-core` are the new twin's byte for byte; the upgrade rows then start that app by its path on the old run's home, which shows the person's data is kept.

The pieces:
- Both twins carry their own bundle ids in every try (`com.waifucave.moss-test-twin.code`, `com.waifucave.moss-test-twin.moss`; `release/build.ts --test-build`, `scripts/test-build.ts` `TEST_TWIN_IDENTIFIERS`). A test-marked engine accepts them beside the real ids; a real build's checks are unchanged and its feed guard (`scripts/release/feed-guard.ts`, in `build.ts` and `verify.sh`) refuses the twin ids, the seam's names and any local feed.
- The try makes its own Ed25519 key with `scripts/try/test-feed-key.ts` (never the release's key commands), signs the feed with `scripts/try/feed-make.ts`, and deletes the private half once the feed is signed and again at the end. The old twin gets the feed's address and public key through its feed seam (`packages/app-release/src/test-feed.ts`, a test-marked build's only).
- The updater's launchd job and folder carry the twin's id; the try removes exactly `com.waifucave.moss-test-twin.code.ShipIt` (the job) and `~/Library/Caches/com.waifucave.moss-test-twin.code.ShipIt` (the folder) at its end and when it fails (`scripts/try/ship-it.ts`).
- An old twin without the seam (one built before it) runs the pair as before, and the summary says the feed step was not run.

The feed step does not prove that the app reopens by itself after an update: the twin installs as it quits, and the try starts the new app by its path.

When the feed step runs:
- No twin built before the seam can run it. The next try keeps its twin (by default in `<out>/kept-twin`), and the try after it runs the feed step from that kept twin.
- Nothing is released before the feed rows have passed once on a real pair. If the next try is itself the release candidate, a second pair runs first, `--twin-only`, from a commit that has the seam.

## Each install state: what runs, what the person sees, and what proves it

Test files:
- Engine level: `packages/core/test/update/two-apps.test.ts`.
- MOSS's side: `apps/moss/test/release.test.ts`, `apps/moss/test/install-record.test.ts`.
- Payload: `scripts/release/two-apps.test.ts`.

| State | What runs | What the person sees | Proved by |
| :- | :- | :- | :- |
| Only MOSS | MOSS writes `apps/moss.json` (`carries.host` true when its helper is there), runs `engine install`, then starts the home's engine through the OS (registering the login item only when none is installed). The engine starts the host from `MOSS.app/Contents/Frameworks/MOSS Host.app`. | MOSS's window. Cards in it, in front or not; with none open they wait, and a notification says so. | Engine level: "only MOSS installed". Install record: "a copy that carries the host helper". Signed run: the helper's signature and the packaged `moss` unit. |
| Only MOSS Code | MOSS Code writes its own record and starts the engine and the host from its own bundle. | MOSS Code's window. | Engine level: "only MOSS Code installed"; MOSS Code's own tests. |
| Both, one release | One engine (the home's copy, whichever app installed it first wins the lock) and one host, from the newest record (a tie goes to the later start). Quitting either app stops nothing. | Both windows. | Engine level: "both installed on one release". |
| MOSS newer than the engine | Served the release door only. Asks `release.bring` from its own bundle. Through the switch, starts the engine itself after 8 s. | "This MOSS (release X) is newer than the engine: it is waiting for work to finish (n turns running)…" with a "Switch now" sheet. If the new engine never answers: "The engine hasn't answered since it switched to release X." with "Try again". | `release.test.ts`, "a MOSS newer than the engine (ahead)". Engine level: "the newer app is served the release door". |
| Older app open while a newer one brings the engine | `release_changed` names a newer release: the older app updates itself. Once the engine is switched, its hello is refused as behind, with the release it needs. | MOSS: "Updating MOSS to release X, the engine's, before it connects…", or "can't reach the update server…" when offline, or "couldn't update itself" with the `engine reset` command. MOSS Code: its own updating notice. | `release.test.ts`, "a MOSS older than the engine (behind)". Engine level: "…the older one is refused as behind". |
| One app deleted | Its record is no longer listed (the file goes after 30 s). The engine starts the host from the other app's own bundle. | The other app works as alone. The host menu opens only the app that's there. | Engine level: "one app deleted…", "the host's menu opens whichever app is there". |
| Both deleted | The engine stays in the home and runs headless (no host source). Uninstall clean-up is open. | Nothing. | Engine level: "both apps deleted". |
| MOSS Code's own update | Downloads `<channel>-mac.yml`'s app. While somebody uses the computer nothing restarts by itself: the person presses the sidebar's "Relaunch to update" (`app.update`, `app.installUpdate`, `apps/desktop/src/main/update-row.ts`), which waits for running work and says for what. A Quit installs only where no background host runs: with one, closing MOSS Code stops nothing, so it installs nothing. After 30 minutes with nobody there (`AWAY_INSTALL_MS`) it installs at the engine's idle moment, through the same `InstallGate`. An app behind the engine updates before it connects, as above. | "MOSS Code X is ready" notification once, and the row over the account. | `updater.test.ts`, "an app whose person decides"; the acceptance's update row (`update-row-step.ts`). |
| MOSS's own update | Downloads its own `moss-<channel>-mac.yml` from the same release. Installs only at the engine's idle moment, after `update.apply` and `pair.exiting{update}` and once the engine and host have gone, then relaunches. Never at Quit. | "A MOSS update is ready" notification, then MOSS opens again. | Payload: `packages/app-release/test/feeds.test.ts`. Install gate: `release.test.ts`, "MOSS's own update installs through the idle gate". |

### When an update doesn't work

- **An install that came to nothing** is known to the app that starts next: `<home>/update-attempt-moss` and `update-attempt-code` (`packages/app-release/src/install-attempts.ts`), written just before the app stops for the install and removed once the version it wanted runs. The app says so and where to get a copy by hand, and tries the same version again by itself after an hour, then once a day. A press on "Relaunch to update" always tries. A try that can't be noted (a disk too full for one line) isn't made by the app itself, only after a press; an app behind its engine says the disk is full, or what the system said of its folder, and looks again after ten minutes. An app behind its engine can do nothing else, so it tries twice at once.
- **A copy that can't be replaced** (opened from its disk image, or macOS' read-only copy of a download) downloads nothing and says to move it to Applications. **A full disk** is said once per version. **A deb or rpm** behind its engine says to use apt or dnf.
- **A server that doesn't answer:** each request ends after a minute and a download that hasn't moved for five is given up. electron-updater's own limits never fire under Electron.
- **A server install's own update** (`packages/cli/src/self-update.ts`) gives up a download that hasn't moved for two minutes, however long the whole takes.
- **An engine that doesn't start** can't say it is idle, and the update may be what mends it: once it hasn't answered for ten minutes (ten seconds after a press) and its process has ended, the update installs without asking it. Unsaved work in the app holds it; after a press it is the one question.
- **A press on "Relaunch to update"** is for the version it named. A newer release found meanwhile replaces that download, and is offered afresh.
- **A database step that fails:** all steps an update brings to `runtime-state.db` or `usage.db` are one transaction, so the version before it still reads the file (`migrateWhole` in `packages/core/src/runtime-state/db.ts`). The sessions' logs are only added to, and their index gets new columns alone.
- **Going back to an earlier copy lasts:** `<home>/app-version-moss` and `app-version-code` hold the version that ran last, noted once the app has its single-instance lock (`packages/app-release/src/went-back.ts`). An app that finds a newer one there doesn't install that version, or an older one than it, by itself, a Quit included. It stays offered with a button and the reason (MOSS: a line in its window; MOSS Code: the sidebar's row; behind the engine: the notice). A newer release installs as usual. Releases up to 0.124.0 don't know this.
- **An engine copy that is stopped part-way** (the app waits 70 s for `engine prepare`, then 45 s for `engine install`) goes on at the next try: `<home>/bin/.staging.jsonl` lists the files that stand whole, and each is compared with the bundle's by its hash once (`packages/core/src/update/staging.ts`). Only the file it was in is copied anew.
- **A refused `release.bring`** is asked again after five minutes, then after twice as long each time, at most an hour. So is a switch that failed (a full disk, a file in use): the engine copies first and asks the host to stop only once the copy is in, so nothing was stopped, and its `release_changed` says so (`nothingStopped`). An older engine stops the host first and says nothing of it: then the app tells the person to open it again.
- **What MOSS Code and MOSS say before they connect** stands on the start page's card (`packages/plugin-sdk/src/ui/start`, `say`): MOSS Code's words and buttons come from `apps/desktop/src/core/release-words.ts`, MOSS's from `releaseBanner` and `releaseCard`.
- **An app's engine that crashes at every start** is not taken back by itself (a server's is). Both apps say to install the newest release, and [the guide](https://moss.waifucave.com/docs/install/) says how to go back.
