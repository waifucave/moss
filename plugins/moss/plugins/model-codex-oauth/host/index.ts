// moss/model-codex-oauth's host half (spec §3.3, §5.2, §5.3 `models`): Codex (ChatGPT sign-in)'s models through the SDK's Codex adapter, keyless in the `moss` plugin host: the core holds the ChatGPT sign-in (its `oauth-pkce` entry), refreshes it, and adds the access token to each request through its keyed fetch; the account id rides the connection (`ConnectionProfile.account`). Its `originator` is `"moss"` (spec §3.3), set here, whatever identity the plugin host has.
//
// The core calls `adapter` (its manifest's `models[0].adapter`) through the plugin host: `describe`, `streamTurn`,
// `listModels`, `validateCredential` (provider-runtime's `modelAdapterHandlers`). The adapter is built
// from this folder's own manifest entry and catalog file, so it serves exactly the rows this plugin carries.
import type { ModelEntry } from "@waifucave/clover-provider-catalog";
import { closeResponsesWebSockets, familyModelAdapter, modelAdapterHandlers } from "@waifucave/clover-provider-runtime";
import { overWebSocket } from "@waifucave/moss-plugin-sdk/model-socket";
import catalogFile from "../catalog.json" with { type: "json" };
import manifest from "../moss.json" with { type: "json" };

export const PLUGIN_ID = "moss/model-codex-oauth";

/** The `originator` this plugin sends (spec §3.3; a first party never). */
export const CODEX_ORIGINATOR = "moss";

/** This plugin's one `models[]` entry. */
export const ENTRY = manifest.contributes.models[0] as unknown as ModelEntry;

/** The adapter, as a `ModelAdapter` (this plugin's conformance runs on it). It keeps one WebSocket per
 *  conversation through the core's `net.socket` and sends each step's new items alone; where that fails, the turn is an ordinary request. */
export const modelAdapter = familyModelAdapter({ pluginId: PLUGIN_ID, entry: ENTRY, catalogFile, codexOriginator: CODEX_ORIGINATOR, credential: { keyed: { name: "chatgpt", material: "oauth" } } });

/** The handler the core calls. */
export const adapter = overWebSocket(modelAdapterHandlers(modelAdapter));

/** The plugin stops (the engine with it, or its switch): its conversations' connections close. */
export const stop = (): void => closeResponsesWebSockets();
