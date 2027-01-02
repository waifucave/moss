# Providers and credentials

*Read this before you touch a key, a sign-in, the secret store, a provider or how a session gets its credential. Paths are under `packages/core/src` unless stated.*

## The shape of it

- **A provider is a plugin** (`plugins/moss/plugins/model-*`). Its models, prices and endpoints are its `catalog.json`, generated from the SDK's catalog. `runtime-sdk/model-plugins` loads them and merges them with the catalog compiled into the SDK.
- **A model is always named with its provider** (`<provider>/<model>`), and the name decides whose key is used. Nothing ever moves to another provider by itself.
- **Secrets are in the system's store.** On macOS each is a Keychain item that trusts the engine alone. On Windows and Linux they are one encrypted file whose key is in Credential Manager or the Secret Service ([docs/secrets-file.md](../secrets-file.md)). `auth/secret-store.ts` and `secrets/moss-secret-store.ts` are the only ways in; a test lists the files that may name the system's store.
- **Keys and sign-ins follow the person** to their other computers, over the link between them and never through a service: `sync/keys.ts`, `sync/sign-ins.ts`. One computer renews each sign-in; the others get the result. A phone never gets one.
- **What a person sees**, the Keys page and a phone's, comes from the settings list (`settings-list/`). A key shows only as "set".
- With no provider at all, MOSS can answer with a small model of its own ([local-model.md](../local-model.md)).
- MOSS's own coding agent and the bots take their credentials the same way as the sessions below. Another maker's agent uses that program's own sign-in, which MOSS never reads.

## A conversation over one WebSocket

- Four providers take the Responses API's WebSocket mode, by their catalog row (`websocket: "responses"`): `openai`, `xai`, `codex-oauth`, `azure-openai`. The runtime's adapter runs it (`responses-websocket.ts` in clover-sdk) and falls back to ordinary requests by itself.
- **OpenAI and xAI** run in the session's own thread, on that thread's `WebSocket`. **Codex and Azure** run in their plugin, on the core's `net.socket`: `plugin-host/socket-daemon.ts` with `MODEL_SOCKET_LIMITS` (`socket-wire.ts`), which any plugin with a `models` entry gets. A refusal of MOSS's own carries status 403, which the adapter counts for that one turn alone; any other refusal counts against the provider.
- **The switch** is the plugin setting `websocket` (`runtime-sdk/model-plugins/websocket-switch.ts`), generated into the manifest of each provider that takes the mode. A code plugin reads it for each turn (`overWebSocket`, `packages/plugin-sdk/src/api/model-socket.ts`). For the other two the sessions' catalog leaves the mode out, and with it `continuity`, without which the catalog is refused whole.
- **The log** has one line for each change of a conversation, `[models] <provider>: conversation <id> goes over its WebSocket` or `goes as ordinary requests: <why>` (`turn-ways.ts`; from a session's thread, `turn-way-thread.ts`).
- **A replaced key.** An open connection keeps the key it opened with. When the person replaces or removes a key, or signs in or out, that provider's connections close: the idle ones at once, a busy one after its answer (`model-plugins/key-replaced.ts`, which hears the key doors and the stores' writes, a key synced from another computer among them; `keyReplaced` on the plugin host and on the embedded host). A sign-in's own renewal leaves them open.
- After the computer slept, a model's connection is not written to: the core (or the thread) ends it, and the next turn opens another.
- A lost line keeps that one conversation on ordinary requests for a minute, then twice as long each time in a row, up to a quarter of an hour (the runtime's rule since 0.0.168). A provider that refuses the WebSocket twice in a row is left alone for an hour.

## An address that takes a label from a setting

- A `network:${setting:resource}…` entry of MOSS's own model plugins is filled with what the person typed (`model-plugins/setting-hosts.ts`), read at each call, and then allows that one host, in the router's gate and in the keyed fetch and socket behind it. An empty or malformed value allows nothing, and the refusal names the field. Another plugin's entry of this kind is never filled.
- Only a plugin with host code asks through that gate (Azure OpenAI). Claude on Azure, Alibaba US, Snowflake Cortex and Cloudflare Workers AI have none: a session's own thread asks them, at the address `tenant.ts` makes of the same settings.
- **No model is listed that nobody could use:** `canBeHad` (`keychain.ts`) asks whether a provider takes no key or has a place its key or sign-in is counted from, and `models.list` leaves out the others: `azure-ai`, `oci`, and Gemini on Google Cloud (`vertex`), which has no field for its project and place.

## Inventory (`packages/core/src/runtime-sdk/keychain.ts`)

- `credentialInventory()` is DERIVED from the pinned catalog: every provider with `api-key` in `authKinds`, `risk.class` not `blocked`, no `requiresUserEndpoint` gets slot `<providerId>:default`. Four pinned rows first — `openai`, `codex-oauth`, `anthropic` (`anthropic:default`), `console` (`anthropic:console`); the order never selects a provider (it orders `credential.list` rows; the head is pinned by `keychain.test.ts`).
- One slot per provider. `ANTHROPIC_ACCOUNT_REQUIRED_KIND` (api-key in `anthropic:default`, bearer in `anthropic:console`) narrows `credentialPresenceFrom` and `credential.list` alike.
- A model is a provider-qualified tag; `providerFor(tag)` (`runtime-sdk/provider-selection.ts`) names its credential via `credentialRefFor`. Nothing picks a provider for a bare id.
- No daemon endpoint table, ever: the catalog ships endpoints; `providerBaseUrlFor` (`settings.ts`, `settings.providers.<id>.baseUrl`) is the only override, hot. `migrateSettingsV2ToV3` copies the legacy `provider.baseUrl` into `providers.openai.baseUrl` once.
- No key for the decided provider → `runtime_selection_refused`, `data.reason: "no-credential"` at the first turn (`runtime-sdk/session-driver.ts`), never a mid-turn 401.

## Locators on the wire, material over the control channel (`packages/core/src/runtime-sdk/host-credentials.ts`)

- Every `authRef` (`Options.provider`, `advisor`, `web.search`, `web.fetch`) is a `{kind:"keychain", account, service}` locator, never material.
- A child or embedded Worker asks `credential_resolve {ref, minGeneration?}`; the daemon answers ONLY the refs its final `Options` named, the slots of permitted AND credentialed providers, and `mcp-oauth:<id>` for http/sse servers in the session's MCP fold. Else `not_allowed`; `isNeverBrokered` refuses pairing tokens (+ shadows), `mcp-oauth-client*` items and the retired Brave key first.
- No refresh token crosses (MCP records via `toSessionMcpTokenRecord`); every refresh is the daemon's, single-flight per item. `generation` is a derived digest counter per item (API keys too); a 401'd child asks with `minGeneration` (unmet → `stale`). Material rides only in the one `control_response` frame — never argv, env, `Options`, `runtime-state.db`, the session JSONL, the remote stream or a log.
- `moss-core` (daemon + CLI, one binary) is the only MOSS process reading or writing an item: that bounds the agent (sandboxed `Bash` cannot reach `securityd`), not same-user processes.
- Eviction stays: a write through the daemon replaces every live child whose record or cross-provider advisor pin names the provider, mid-turn ones at the next idle boundary (`evictSessionsForCredential`, `runtime-sdk/credentials.ts`) — `Options` carry PRESENCE-derived facts (Exa surface, pins) and a removal must stop a child holding old material. MCP sign-ins reconnect instead ([mcp](./mcp.md)).

## Doors

- RPCs `credential.list|set|remove`; CLI `moss credentials [list] | set <id> | remove <id>` — masked TTY prompt only, never a flag, pipe or env var; `moss login --api-key|--anthropic-key|--exa-key|--anthropic-console`; `moss logout --openai|--anthropic|--anthropic-console` (bare: Codex). Key doors go through the daemon when the socket is live, else the CLI stores in-process and says so (picked up at the next incarnation). The in-process-only doors (Codex `login`/bare `logout`, the Console sign-in/out) poke a live daemon through `credential.list` so its view reconciles ([internal-jobs](./internal-jobs.md)).
- `credential_kind_unsupported` + `door`: `codex-oauth` set (`cli-oauth`), `console` set/remove (`provider.login`), `web-search` set.
- `TOOL_ROWS` (`packages/core/src/runtime-sdk/credentials.ts`, raw values under long-standing names): `exa` evicts EVERY live child (`Options.web.search.authRef` names it AND it decides the tool surface — `exaKeyPresent`); `web-search` (Brave) is retired: nothing reads it, listed only when stored and only removable (`manageable: false`), `--web-search-key` prints a deprecation.

## The Keychain at the engine's start (macOS; `daemon.ts`)

- Only on the profile's default home, no injected `secrets`, keychain unlocked, user interaction disabled. Only an item's CREATOR can re-create its ACL (delete + re-add): shadow `<name>.migrating` → delete → add with the new ACL → read back → drop shadow → marker. A failure after the delete restores the value at once; a shadow outliving its original is restored BEFORE `ensureTokens` (it would mint and unpair).
- Pairing tokens `harness-token`/`remote-token` (`auth/app-token-acl.ts` over `auth/keychain-ffi.ts`), the only items another binary reads: ACL = this process + the app by designated requirement; marker `<home>/migration/app-token-acl.json`, re-run when the trusted set changes or a token was minted. Trusted — dist: the app bundle `moss-core` runs from, nothing else (never a local Release build); dev: this process + the dev app's bundles signed by the team, within a 5 s budget (`TRUST_SCAN_BUDGET_MS`, uninspected = untrusted). A differing shadow/original pair is kept.
- Every other item (`auth/credential-acl.ts`: provider slots, tool keys, MCP sign-ins, admin token): ACL names this process alone. Accounts listed attributes-only (`listGenericPasswordAccounts`), app tokens and shadows excluded, non-UTF-8 or unreadable items skipped and counted, the original re-read just before the delete (vanished → nothing put back). Marker `<home>/migration/credential-acl.json` keyed on service + designated requirement (never a path), not written when nothing migrated; unreadable requirement → recovery only. A credential's shadow beside its original is stale and dropped; every delete door (`KeychainSecretStore.delete`, the MCP OAuth store) deletes `<name>.migrating` too.
- Lock (`auth/credential-migration-lock.ts`, `<home>/run/credential-migration.lock`): every shadow pass and migration, the dev transition included, runs under it — never the boot lock (a booting daemon has no socket). Atomic; pid + start time in epoch seconds (sysctl, `ps` under `LC_ALL=C TZ=UTC` fallback, never a formatted date); stale = dead/reused pid or our pid not taken; unreadable and < 5 s old = held.
- Order (`auth/keychain-boot.ts`): `beginKeychainPass` waits ≤ 60 s, then refuses typed `credential_migration_busy` → `moss daemon run` exit 75; restore-only recovery before `credentialPresenceFrom`; after the boot lock and Migration B: full recovery + migration (restore pass if it failed) → token recovery → `ensureTokens` → `migrateAppTokenAcl` → release. What starts the engine treats exit 75 as waiting, never as a crash.

## Anthropic

- The tag prefix is the arm: `anthropic/*` API key, `console/*` Console profile, `cc/*` reserved. No claude.ai subscription auth: `claude-oauth` never routes; a legacy record holding it is refused at resume ([runtime-and-sessions](./runtime-and-sessions.md)).
- Console: one login door, `moss login --anthropic-console` → the SDK broker (`packages/core/src/auth/console-profile-broker.ts`) runs `ant auth login --profile winter` on `<home>/runtimes/anthropic-config`, profile `…/credentials/winter.json` (`consoleProfileCredentialFile`, `runtime-sdk/anthropic-paths.ts`); `ant` is also the refresh and logout door. The minted bearer lives in `anthropic:console`, which `credentialRefFor("console")` names to children and the engine's own jobs. READINESS IS THE SLOT, not the file: `credentialPresentProbe` drives router admission, `sync.config` models and `models.catalog`'s `credentialPresent` (`credentialDoor: "console-profile"` — a sign-in, never a pasted key); the broker's watcher deletes the slot when the profile disappears. A signed-out Console session refuses `no-credential` naming the login. `provider.login`/`logout` evict `console` children and re-probe the internal-jobs view; `provider.status` reports presence only.
- The retired `runtimes.*` keys (`claudeExecutable`, `official.*`, `handoff.crossRuntime`) still parse and are ignored: [settings-and-migrations](./settings-and-migrations.md).

## Google Cloud's key

Gemini on Google Cloud (`vertex`) and Claude on Google Cloud (`vertex-anthropic`) take the same thing: a service account's JSON file, one slot each. `runtime-sdk/model-plugins/google-cloud.ts` has all of it: the sign-in keeps the file on one line and refuses anything else (`googleKeyToKeep`), the plugin's process reads it as the adapters do (`googleMaterial`), and the project is the one named in Settings, else the key's own. While Claude has no key and Gemini has one, `plugin.auth.list` lists a second sign-in (`savedKey`); signing in with it COPIES the key into Claude's slot, so removing either leaves the other. The apps draw it as one more button on the key's row (`@waifucave/moss-plugin-sdk/saved-key`).
