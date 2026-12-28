// moss/model-vertex-anthropic's host half (spec §3.3, §5.2, §5.3 `models`): Claude on Google Cloud through the SDK's adapter for it, which signs a service account's token request, so it runs in a process of its own (`host.runtime`), the only place `secrets.get` exists (spec §5.2): it reads the `gcp-service-account` secret there and nowhere else.
//
// The core calls `adapter` (its manifest's `models[0].adapter`) through the plugin host: `describe`, `streamTurn`,
// `listModels`, `validateCredential`, `countTokens` (provider-runtime's `modelAdapterHandlers`). The project and the
// place come with each call's connection (the core's `google-cloud.ts`, from this plugin's two settings).
import type { ModelEntry } from "@waifucave/clover-provider-catalog";
import { familyModelAdapter, modelAdapterHandlers } from "@waifucave/clover-provider-runtime";
import catalogFile from "../catalog.json" with { type: "json" };
import manifest from "../moss.json" with { type: "json" };

export const PLUGIN_ID = "moss/model-vertex-anthropic";

/** This plugin's one `models[]` entry. */
export const ENTRY = manifest.contributes.models[0] as unknown as ModelEntry;

/** The adapter, as a `ModelAdapter` (this plugin's conformance runs on it). */
export const modelAdapter = familyModelAdapter({ pluginId: PLUGIN_ID, entry: ENTRY, catalogFile, credential: { signing: "gcp-service-account" } });

/** The handler the core calls. */
export const adapter = modelAdapterHandlers(modelAdapter);

/** The `custom` sign-in its manifest names: the core takes over the key saved for Gemini on Google Cloud by a flow of its own, and this only names it. */
export function savedKey(): { flow: "core"; id: "google-cloud-key" } {
  return { flow: "core", id: "google-cloud-key" };
}
