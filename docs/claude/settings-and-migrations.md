# Settings and stored formats

*Read this before you add a setting, or change anything that is stored: a file in the home, a database, a record that syncs. Paths are under `packages/core/src` unless stated.*

## Adding a setting

1. **The value** goes in `<home>/settings.json` through `settings.ts`, optional, with its default in one reader. A plugin's own setting is declared in its manifest instead.
2. **The row people see** goes in the one settings list, `settings-list/entries.ts`. The desktop pages, the phones and MOSS's own settings tools all read it from there. `settings-list/who.ts` decides who may change it, and from where. Other environments get it as a record of at most 60 KB; a longer list is asked for while a page of settings shows it (`look`) (`settings-list/whole.ts`).
3. **Whether it follows the person** to their other computers: `SYNCED_SETTINGS_KEYS` in `settings.ts`. A setting about this computer stays off that list.
4. **Its words** are for a person who doesn't know the code. `packages/core/test/settings-list/chat-reach.test.ts` fails when a control on a page has no way through MOSS's settings tools.

**Changing a stored format is hard to undo.** An older engine may read the file after you, on this computer after a step back or on another one that hasn't updated. Add a field, and keep reading the old form. Never change what a field means.

For the stores, signed streams and downgrade tests, see [Two versions in one group](mixed-versions.md).

## Live settings
- `<MOSS_HOME>/settings.json` is watched by `settings-watcher.ts` (debounced, single-flight, keep-last-good on a torn file) and swapped atomically by `settings-apply.ts`; read live getters, never a boot snapshot.
- **No setting or credential change may ever need a daemon restart.** A live child keeps its spawn-time `Options` until its next incarnation; only a credential write evicts children ([providers](./providers-and-credentials.md)).
- A new setting is an `.optional()` block whose default lives in ONE reader (`settings.ts`: `pinsFor`, `providerBaseUrlFor`, `legacyProjectFilesReadEnabled`, `mossOptionsFromSettings`); an absent block never materializes zod's per-key defaults.
- `usage` (`usageTrackingFrom`): whether MOSS may read the user's own Codex / Claude Code / OpenCode usage and Antigravity plan — [usage](./usage.md).
- Permissions, `outputStyle`, memory, plugins and `mcpServers` live in `<home>/sdk`: [runtime-home](./runtime-home.md). Retired `runtimes.claudeExecutable`/`official.*`/`handoff.crossRuntime` parse, are ignored and logged once per change of the set (`retiredRuntimeSettingKeys`).

## A home from before the name MOSS

`migration/old-home/` offers once to copy the home of an install from before the rename. It only reads the old home, never opens a database where it lies, and doesn't start while the old engine runs. The copy is made beside, marked whole, and swapped in at the next start; one cut short leaves everything as it was. The answer is kept, so it is asked once. `copy.ts` lists what comes over and what stays, `names.ts` what is renamed.

## Migration B (the oldest home)
- For homes from before Winter (`~/.norma[-dev]`). The engine never looks for one when it starts; only `moss migrate --from <dir>` copies it, and only into a home that holds nothing yet (`isPristineHome`). The code is `migration/migrate-b.ts` (`planMigrationB`, `runMigrationB`); the hook in `daemon.ts` is there for tests.
- Byte-for-byte except the disposable set (`run/**`, `logs/**`, `cache/**`, `daemon.log`, `*.db-wal`/`*.db-shm`; `index.db` is rebuilt) and `settings.json`, re-keyed by `migration/rekey-settings.ts` (legacy env-var names and `~/.norma[-dev]` segments in string values; keys never renamed).
- Keychain items in `auth/legacy-secret-names.ts` `MIGRATION_B_SECRET_NAMES` copy from the legacy service, never over an existing item.
- Cowork storage is never copied (`migration/cowork-exclusion.ts`): `cowork/**` classifies as skipped, `planMigrationB`/`resumeMigrationB` refuse with `cowork_storage_present` when the source holds a Cowork tree or a populated Cowork table in its `runtime-state.db` (inspected through a private copy, never in place), the executor and rollback each refuse Cowork paths independently, and the daemon's boot hook logs one skip line rather than refusing to boot. [cowork.md](./cowork.md#storage-lifecycle-records-and-guards-only).
- `<home>/migration/manifest.json` is written atomically per step; a half-migrated home refuses boot `home_half_migrated` until `--resume`/`--rollback` (never auto-resumed). CLI: `moss migrate [--from <dir>] [--status|--resume|--rollback] [--yes]` (`packages/cli/src/commands/migrate.ts`).

## Runtime-state schema v21 and the way back
- `runtimes/runtime-state.db` is at schema v21 (`RUNTIME_STATE_SCHEMA_VERSION`; main's `test/cowork/schema-docs-pin.test.ts` pins this doc and `docs/RELEASE-NOTES-cowork-schema.md` to it). Every daemon runs the whole ladder on upgrade, in one transaction (all of its steps or none), Cowork or not, and every Cowork table stays empty in production (nothing writes a Cowork row; pinned by `test/cowork/boot-quiet.test.ts`). What the last four steps add, all records only (`cowork/schema.ts`):
  - **v18** (`rebuildsParentTable`): rebuilds `cowork_conversations` with `location_kind` and `backend_session_id`, and adds the write-once `cowork_home_binding`.
  - **v19**: `cowork_session_reservations`, the durable first step of a Cowork `session.create`.
  - **v20**: `cowork_exports.content_digest` and `cowork_export_output_ids` (content-out).
  - **v21**: stable guest uids and the cold-resume records. `cowork_conversations` gains `runtime_uid`, `tool_uid`, `store_state` and `last_incarnation_id`; `cowork_workspaces` gains `store_volume_uuid` and `browse_uid`; new tables `cowork_guest_uids` and `cowork_guest_boots`; `cowork_peer_inbox` gains `offer_count`, `acked_hold_token`, `commit_confirmed_at` and `commit_outcome`. Pre-v21 conversations that already had a guest store get no uid rows (a documented gap that touches only dev stores; such a store is recreated, never migrated).
- **Rollback is one-way without one step.** An older build (0.124.0, schema v7) that meets a v21 store reports `newer-schema` and refuses EVERY session (`winter_leg_unavailable`). To go back: stop the daemon, run `moss migrate --cowork-schema --rollback` with the NEWER build's CLI (`downgradeCoworkRuntimeStateToV7`, accepts v8..v21; it drops the empty Cowork tables and sets v7), THEN install the older app. The same applies to a store left at v18, v19 or v20 by an intermediate integration build. The command refuses with `cowork-data-present` only if a Cowork table (`COWORK_TABLES`; the inbox sequence counters aside) holds a row, which a normal user never has; the Migration C step back to v6 (`moss migrate --sdk-home --rollback`) also accepts v7..v21 and also refuses a populated Cowork table. A store newer than v21 is refused by both. A revert release reverts the FEATURE, never the schema.
- `moss doctor` on a newer-schema store says the same (the finding text names the command); an older build cannot say it, which is why the release notes carry it.

## Legacy projects
- `moss migrate-project [dir] [--yes]` (`migration/project-files.ts`): `NORMA.md`/`.norma/` to `MOSS.md`/`.moss/` (`git mv` when tracked, content untouched); repo-root `.mcp.json` to `.moss/mcp.json`; old permission answers to `.moss/settings.local.json`.
- Until then the legacy instructions file, rules, output styles and settings are read READ-ONLY where the present path is absent (`legacy.readLegacyProjectFiles`, default on; `agent/legacy-project-files.ts`), with one deprecation notice in the system context.
- `moss doctor` reports migration status and a COUNT (never names or values) of leftover legacy Keychain items, probed for presence only (`migration/legacy-keychain-store.ts` `legacyKeychainPresence`: no data request, so no consent dialog).
