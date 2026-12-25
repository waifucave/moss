# The repo layout

How the MOSS repo is laid out and the conventions every package follows. `scripts/layout.test.ts` checks the ones a test can check.

## Where things live

```text
packages/<name>          shared code: protocol, core (the engine), cli, plugin-sdk, app-release and update-feed (updates),
                         test-harness
apps/desktop             MOSS Code, the Electron app that is also the background host
apps/moss                MOSS, the Electron app for bots
apps/ios, apps/android   the two phone apps for each system
plugins/moss/            MOSS's own plugin: its moss.json, and its children in plugins/, as installed (spec §5.1)
plugins/moss/plugins/<child>
                         a child of it, such as shell, composer, pill or forwarder
plugins/alpha/           Alpha, a top-level plugin of its own: its bot, its tab look and its assets, and any
                         children in plugins/alpha/plugins/
plugins/<plugin>/        the other bundled plugins: office, creative, media, scene, mochi-maker, vscode, preview, usage-*
services/<service>       Cloudflare Workers, the web companion and the website (site)
services/shared          source the Workers share, a package (@waifucave/moss-service-shared) but not a Worker
native/<area>            per-OS helpers in their own languages (native/README.md lists them)
apple/                   ComputerUse, Cowork and what is left of the app before MOSS (apple/Winter): MOSS's apps don't ship them
extensions/              OpenSky for Chrome, in a folder with its old name (winter-for-chrome)
spikes/<spike>           experiments that settled a question, one folder each
examples/<example>       example plugins for the plugin SDK
scripts/                 repo tools, including scripts/heavy (the limiter for heavy jobs)
packaging/               the installers' parts: the Linux scripts and AppArmor profile, the Homebrew cask, winget's
                         manifests, the Windows installer's include, and installer-hooks.ts, which says what each does with
                         the daemon's login start
docs/                    the spec, these conventions, docs/claude (how each part works) and research; docs/archive is history
infra/                   what is set up outside the product: the relay server, a cloud computer's image
vendor/                  other people's code we build with changes of ours
```

## Workspaces

* One workspace list, in the root `package.json` (`workspaces`) and mirrored in `pnpm-workspace.yaml`:
  * `packages/*`, `apps/*`, `services/*`, `native/*`, `spikes/*`, `examples/*`;
  * `plugins/*` for a top-level plugin's own package, `plugins/*/plugins/*` for its children's, and `plugins/*/*` for a
    package in one of its own folders (Alpha's tab look);
  * `plugins/*/plugins/*/gallery` for a child's gallery when it is a package of its own (the base theme's).
  * A folder is a workspace package when one of these globs matches it and it holds a `package.json`. A deeper folder is not one.
* One lockfile: `bun.lock` at the root, with `pnpm-lock.yaml` beside it for pnpm. A package keeps no lockfile of its own (no `package-lock.json`).
* Bun is the runtime and the package manager (`.bun-version` pins it).

## A package

* **Name:** `@waifucave/moss-<name>`, by folder:

  | Folder | Name |
  | :- | :- |
  | `packages/<name>` | `@waifucave/moss-<name>` |
  | `apps/<app>` | `@waifucave/moss-<app>` |
  | `plugins/moss/plugins/<child>` | `@waifucave/moss-plugin-<child>` |
  | `plugins/<plugin>` and `plugins/<plugin>/plugins/<child>` | `@waifucave/moss-plugin-<plugin>` and `@waifucave/moss-plugin-<plugin>-<child>` |
  | `plugins/<plugin>/<folder>`, a package in one of the plugin's own folders | `@waifucave/moss-plugin-<plugin>-<folder>` |
  | `services/<service>` | `@waifucave/moss-service-<service>` |
  | `native/<area>`, when it has a `package.json` | `@waifucave/moss-native-<area>` |

  Spikes and examples keep the names they have: they are never published.
* **`package.json`:** `"private": true` (nothing here is published from a workspace yet), `"type": "module"`, and a `test` script. A package with TypeScript of its own has a `typecheck` script, `tsc --noEmit -p .`.
* **`tsconfig.json`:** extends `../../tsconfig.base.json` (or `../../../` one level deeper), the one shared base.
* **Tests:** each package runs its own: `bun test` unless it names another runner in its `test` script (a Worker's tests may run under `vitest` with the Workers pool, for example). A test never touches a real home, a real secret store or the network outside the machine: it uses `@waifucave/moss-test-harness` (temp homes, throwaway secret stores, several daemons joined by a fake link, a fake app client, the Workers emulator and a stand-in for the sign-in service).
* **CI:** `scripts/workspaces.ts` lists the packages and runs a script in each. CI runs every package's `test` on macOS, Linux and Windows unless its `package.json` narrows it:

  ```json
  "mossCi": { "os": ["macos", "linux"] }
  ```

  `"mossCi": { "ownJob": true }` says `ci.yml` runs its tests in a job of its own (core and cli, which need the built agent binary).

## A plugin

* A top-level plugin is a folder under `plugins/` with a `moss.json` (spec §5.9): `"manifest": 1`, an `id` equal to the folder name, and a `name`. A folder whose manifest an open pull request adds is named in the layout test's `MANIFEST_AWAITS` until it lands.
* A child is a folder inside it with its own `moss.json`, with no `id`: it takes its parent's id and namespace.
* A plugin's code (its host entry, its client entry, its tests) is a workspace package in the same folder, named as above.

## A gallery

* A package with a gallery (a plugin's parts, the base theme) has a `gallery` script. It builds the gallery and renders every story to PNG files, light and dark, under `$MOSS_GALLERY_OUT/<the part's folder name>/`, with a renderer it brings itself (Playwright, as a devDependency, installing its own Chromium). It runs in CI only, and refuses elsewhere: it downloads and runs a browser. `plugins/moss/plugins/shell/gallery/ci.ts` is one to start from.
* CI's `gallery` job runs every package's `gallery` script on Linux, in ten legs (`MOSS_GALLERY_SHARD=i/10`; unset means everything, as a local run): the shell's gallery shares its (theme, story) pairs out between them, leg 1 taking half a share (`shell/gallery/shard.mjs`), and every other gallery renders in leg 1 only, so a gallery that renders its own stories in a browser must stay under a quarter of the job's limit by itself or share its pairs the same way. Each leg keeps its PNGs as an artifact, `gallery-<i>-of-10`, for review. A branch adds no workflow of its own: the layout test refuses a `lane-*.yml` in `.github/workflows/`.

## A service

* A Cloudflare Worker: `wrangler.jsonc` (or `wrangler.json`, `wrangler.toml`) beside `src/`, with `main`, `compatibility_date` and its bindings.
* Code two Workers share lives in `services/shared/`, a package (`@waifucave/moss-service-shared`) but not a Worker: it has no wrangler config, and its `exports` name the files others import. Each Worker's `tsconfig.json` includes it (leaving out its `test/`) and its bundle imports it by relative path; anything outside `services/` imports it by name, as the core's account tests import `@waifucave/moss-service-shared/account-token`, and declares it as a `workspace:*` dependency. Its own tests run under Bun (`bun test`).
* Its tests run it locally: `@waifucave/moss-test-harness/workers` starts the Worker in Miniflare on `127.0.0.1` from its own wrangler config, with in-memory storage. How they are deployed is in `docs/services-deploy.md`. `services/hello` is the example.

## A native area

* `native/<area>` holds one per-OS helper in the language it needs (C#, Rust, Go, Swift), built by its own tool (`dotnet`, `cargo`, `go`, `swift`). Each area has a `README.md` saying what it is, how to build and test it on each OS, and what it is allowed to touch. `native/README.md` lists the areas.

## Spikes

* `spikes/<spike>` is one experiment, with a `README.md` saying what it measures and what it found. A spike with a `package.json` is a workspace package; it is not built into the product.
