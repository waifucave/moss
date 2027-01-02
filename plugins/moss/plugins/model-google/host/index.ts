// moss/model-google's host half (spec §3.3, §5.2, §5.3 `models`): Google AI Studio's models through the SDK's GenerateContent adapter, keyless in the `moss` plugin host: every request goes through the core's keyed fetch, which adds the key in the `x-goog-api-key` header.
//
// The core calls `adapter` (its manifest's `models[0].adapter`) through the plugin host: `describe`, `streamTurn`,
// `listModels`, `validateCredential`, `countTokens` (provider-runtime's `modelAdapterHandlers`). The adapter is built
// from this folder's own manifest entry and catalog file, so it serves exactly the rows this plugin carries.
import type { ModelEntry } from "@waifucave/clover-provider-catalog";
import { familyModelAdapter, imagePluginHandlers, modelAdapterHandlers, speechConversationHandlers, speechListenerHandlers, speechSpeakerHandlers } from "@waifucave/clover-provider-runtime";
import { heedingOwnAddress, imagesHeedingOwnAddress } from "@waifucave/moss-plugin-sdk/own-address";
import catalogFile from "../catalog.json" with { type: "json" };
import manifest from "../moss.json" with { type: "json" };

export const PLUGIN_ID = "moss/model-google";

/** This plugin's one `models[]` entry. */
export const ENTRY = manifest.contributes.models[0] as unknown as ModelEntry;

/** The adapter, as a `ModelAdapter` (this plugin's conformance runs on it). */
export const modelAdapter = familyModelAdapter({ pluginId: PLUGIN_ID, entry: ENTRY, catalogFile, credential: { keyed: { name: "api-key", material: "api-key" } } });

/** The handler the core calls. */
export const adapter = modelAdapterHandlers(modelAdapter);

/** Google as a listener of MOSS Voice's (`moss.voice.providers`, spec §6.6), with the same key; used once the person picks it in Settings, Voice. */
export const { listen, ready } = heedingOwnAddress("Google", speechListenerHandlers({ model: "google/gemini-transcribe-1", auth: "api-key", name: "Google" }));

/** And as a voice, for a bot whose person picks it. */
export const { speak, voices } = speechSpeakerHandlers({ models: ["google/gemini-3.8-flash-lite-tts", "google/gemini-3.8-flash-tts"], auth: "api-key", name: "Google" });

/** Holds a talk with a bot or a session (`moss.voice.conversations`), once the person opens one and it is what they talk through. */
export const { talk } = speechConversationHandlers({ models: ["google/gemini-live-1"], auth: "api-key", name: "Google" });

/** Google's image models for MOSS Pictures (`moss.image.providers`), with the same key; used when a bot or a session makes a picture. */
export const { ready: imageReady, models: imageModels, quote: imageQuote, draw: imageDraw } = imagesHeedingOwnAddress("Google", imagePluginHandlers({ provider: "google", auth: "api-key", name: "Google" }));
