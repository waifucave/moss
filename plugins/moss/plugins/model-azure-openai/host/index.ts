// moss/model-azure-openai's host half (spec §3.3, §5.2, §5.3 `models`): Azure OpenAI's models through the SDK's Azure OpenAI adapter, keyless in the `moss` plugin host: every request goes through the core's keyed fetch, which adds the key in the `api-key` header.
//
// The core calls `adapter` (its manifest's `models[0].adapter`) through the plugin host: `describe`, `streamTurn`,
// `listModels`, `validateCredential` (provider-runtime's `modelAdapterHandlers`). The adapter is built
// from this folder's own manifest entry and catalog file, so it serves exactly the rows this plugin carries.
import type { ModelEntry } from "@waifucave/clover-provider-catalog";
import { closeResponsesWebSockets, familyModelAdapter, modelAdapterHandlers, speechConversationHandlers } from "@waifucave/clover-provider-runtime";
import { overWebSocket } from "@waifucave/moss-plugin-sdk/model-socket";
import { hostLabelOf, readyAtOwnHost, talksAtSettings } from "@waifucave/moss-plugin-sdk/own-address";
import catalogFile from "../catalog.json" with { type: "json" };
import manifest from "../moss.json" with { type: "json" };

export const PLUGIN_ID = "moss/model-azure-openai";

/** This plugin's one `models[]` entry. */
export const ENTRY = manifest.contributes.models[0] as unknown as ModelEntry;

/** The adapter, as a `ModelAdapter` (this plugin's conformance runs on it). It keeps one WebSocket per
 *  conversation through the core's `net.socket` and sends each step's new items alone; where that fails, the turn is an ordinary request. */
export const modelAdapter = familyModelAdapter({ pluginId: PLUGIN_ID, entry: ENTRY, catalogFile, credential: { keyed: { name: "api-key", material: "api-key" } } });

/** The handler the core calls. */
export const adapter = overWebSocket(modelAdapterHandlers(modelAdapter));

/** What the account calls a model: the pairs of the "Deployment names" setting (`model=deployment`), else the model's own name. */
const deploymentsIn = (typed: unknown): Record<string, string> =>
  Object.fromEntries(String(typed ?? "").split(",").map((pair) => pair.split("=").map((x) => x.trim())).flatMap(([model, name, ...more]) => (model && name && more.length === 0 ? [[`azure-openai/${model}`, name]] : [])));

const conversations = talksAtSettings(
  async (settings) => {
    const resource = hostLabelOf(await settings.get("resource"));
    if (resource === undefined) return { why: "it needs your Azure resource name, in this provider's settings" };
    const transcriber = String((await settings.get("wordsDeployment")) ?? "").trim();
    return { baseUrl: `https://${resource}.openai.azure.com`, deployments: deploymentsIn(await settings.get("deployments")), ...(transcriber !== "" ? { transcriber } : {}) };
  },
  (at) => speechConversationHandlers({ auth: "api-key", name: "Azure OpenAI", models: ["azure-openai/gpt-realtime-2.1", "azure-openai/gpt-realtime-2.1-mini"], ...at }),
);

/** GPT Realtime as a voice the person talks with (`moss.voice.conversations`), under the names the account gave it, at the account's own address
 *  (learn.microsoft.com/en-us/azure/foundry/openai/how-to/realtime-audio-websockets). */
export const { talk } = conversations;
export const ready = readyAtOwnHost(conversations.ready);

/** The plugin stops (the engine with it, or its switch): its conversations' connections close. */
export const stop = (): void => closeResponsesWebSockets();
