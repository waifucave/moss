// The model plugins MOSS bundles (spec §3.3, §5.1 "What ships": "one model plugin per current provider"). Owner:
// lane A.
//
// Every provider of the SDK's catalog is a child of the bundled `moss` plugin, `plugins/moss/plugins/model-<id>/`,
// GENERATED from that catalog (`generate.ts`) and committed, like the protocol's codegen; a test fails while the
// committed folders and the catalog disagree. Each folder holds:
//   * `moss.json`: one `models[]` entry, minimal (provider, name, catalog, auth and an endpoint or an adapter);
//   * `catalog.json`: the provider's rows and the rest of its record (provider-catalog's catalog file, format 1).
//
// DECLARATIVE (data, no code): every provider on one of the SDK's generic adapters, 214 of 220. Its entry names a
// compatible `endpoint` and the core runs it on the generic adapter for that protocol.
//
// CODE: the six providers whose adapter is their own (`CODE_PLUGINS`). Each has a host module exporting `adapter`,
// the SDK's family adapter for it as a `ModelAdapter`, which the core calls through the plugin host:
//   * keyless on the keyed fetch (`modelAdapterFromProviderAdapter`): Azure OpenAI, Google, Codex, xAI's subscription;
//   * signing with its secret in a process of its own (`modelAdapterFromSigningAdapter`): Bedrock (SigV4) and Vertex
//     (a service account's JWT), declared `host.process: "own"` on Bun (spec §5.2): only there does `secrets.get`
//     exist, and no other plugin shares the process that holds the secret.
// Their `host/` folders are hand-written; the generator writes and checks only `moss.json` and `catalog.json`.
//
// LISTENERS (`SPEECH_LISTENERS`): four providers also write down what the person says, as entries of MOSS Voice's point `moss.voice.providers` (spec §6.6), each
// from its own plugin, whose key it is. The host module's `listen` and `ready` are the SDK's (`speechListenerHandlers`); the models of an endpoint provider go on
// running on the core's generic adapter, and stay when MOSS Voice is off or gone (an entry whose point is missing waits alone).
//
// SIGN-INS stay in the core (§3.3). An API key is an `api-key` entry whose placement is the header its protocol's
// generic adapter sends; Codex's ChatGPT sign-in is `oauth-pkce` with Codex's public client; the sign-ins the core
// runs by flows of its own (xAI's device grant) are a `custom` entry until lane B has a method for a core-run flow.
// A provider whose sign-in is only such a flow and has no code (Anthropic Console's `ant` profile, the key-less
// `uncloseai`) keeps its sign-in in its catalog record (`authKinds`) and declares no `auth` entry for now.
import { join } from "node:path";
import { SPEECH_MODELS } from "@waifucave/clover-provider-catalog";
import { CODEX } from "@waifucave/clover-provider-runtime";

/** Where the bundled `moss` tree keeps its children: the one place lane A's code and tests resolve them from. */
export const BUNDLED_CHILDREN_DIR = join(import.meta.dir, "..", "..", "..", "..", "..", "plugins", "moss", "plugins");

/** The folder (and child id) of a provider's plugin: `model-<provider>`. */
export function modelPluginFolder(providerId: string): string {
  return `model-${providerId}`;
}

/** The plugin id of a provider's bundled plugin. */
export function modelPluginId(providerId: string): string {
  return `moss/${modelPluginFolder(providerId)}`;
}

/** The `auth` secret every key-taking provider keeps its key under. */
export const API_KEY_SECRET = "api-key";

export type AuthEntry =
  | { method: "api-key"; secret: string; help?: string; placement?: { header: "authorization"; scheme?: string } | { header: "x-api-key" | "api-key" | "x-goog-api-key" } }
  | { method: "oauth-pkce"; authorizeUrl: string; tokenUrl: string; clientId: string; scopes?: string[]; secret: string }
  | { method: "custom"; handler: string };

export interface CodePluginTemplate {
  /** Absent: a worker in the `moss` plugin host; `own`: a Bun process of its own (it signs with its secret, which
   *  `secrets.get` reads only there). */
  process?: "own";
  capabilities: string[];
  auth: AuthEntry[];
}

const keyHelp = (name: string): string => `Your ${name} API key. MOSS keeps it in your credential store and adds it to ${name}'s requests itself; this plugin never sees it.`;

/** The six providers whose adapter is their own, by provider id. */
/** The AWS regions Bedrock answers in, as the bedrock plugin declares their hosts. */
export const BEDROCK_REGIONS: readonly string[] = [
  "us-east-1", "us-east-2", "us-west-1", "us-west-2", "us-gov-east-1", "us-gov-west-1", "ca-central-1", "ca-west-1", "mx-central-1", "sa-east-1",
  "eu-central-1", "eu-central-2", "eu-west-1", "eu-west-2", "eu-west-3", "eu-north-1", "eu-south-1", "eu-south-2",
  "ap-east-2", "ap-northeast-1", "ap-northeast-2", "ap-northeast-3", "ap-south-1", "ap-south-2",
  "ap-southeast-1", "ap-southeast-2", "ap-southeast-3", "ap-southeast-4", "ap-southeast-5", "ap-southeast-7",
  "me-central-1", "me-south-1", "il-central-1", "af-south-1",
];

/** The Google Cloud locations Vertex AI's generative models answer in, as the vertex plugin declares their hosts. */
export const VERTEX_LOCATIONS: readonly string[] = [
  "us-central1", "us-east1", "us-east4", "us-east5", "us-south1", "us-west1", "us-west4", "northamerica-northeast1", "southamerica-east1",
  "europe-west1", "europe-west2", "europe-west3", "europe-west4", "europe-west6", "europe-west8", "europe-west9", "europe-north1", "europe-central2", "europe-southwest1",
  "asia-east1", "asia-east2", "asia-northeast1", "asia-northeast3", "asia-south1", "asia-southeast1", "australia-southeast1",
  "me-central1", "me-central2", "me-west1",
];

export const CODE_PLUGINS: Readonly<Record<string, CodePluginTemplate>> = {
  "azure-openai": {
    capabilities: ["network:*.openai.azure.com", "network:*.cognitiveservices.azure.com"],
    auth: [{ method: "api-key", secret: API_KEY_SECRET, help: keyHelp("Azure OpenAI"), placement: { header: "api-key" } }],
  },
  google: {
    capabilities: ["network:generativelanguage.googleapis.com"],
    auth: [{ method: "api-key", secret: API_KEY_SECRET, help: keyHelp("Google AI Studio"), placement: { header: "x-goog-api-key" } }],
  },
  "codex-oauth": {
    capabilities: ["network:chatgpt.com"],
    // Codex's own public client (codex-rs), redirecting to a loopback port its registration allows.
    auth: [{ method: "oauth-pkce", authorizeUrl: CODEX.authorizeUrl, tokenUrl: CODEX.tokenUrl, clientId: CODEX.clientId, scopes: CODEX.scope.split(" "), secret: "chatgpt" }],
  },
  "xai-oauth": {
    capabilities: ["network:cli-chat-proxy.grok.com"],
    auth: [{ method: "custom", handler: "signIn" }],
  },
  bedrock: {
    process: "own",
    // Exact hosts, never `*.amazonaws.com` (which covers every AWS customer's buckets and gateways): Bedrock's two,
    // `bedrock-runtime.<region>` (turns) and `bedrock.<region>` (discovery), in each region of `BEDROCK_REGIONS`. Every
    // request goes out through the plugin's `net.fetch`, so a region off the list is refused there (agent SDK 0.0.65's
    // signing bridge; before it the signing adapter used the platform fetch). The manifest can't name a host from a
    // setting yet (the report's ask), so the list is static: a new region is a line here.
    capabilities: BEDROCK_REGIONS.flatMap((r) => [`network:bedrock-runtime.${r}.amazonaws.com`, `network:bedrock.${r}.amazonaws.com`]),
    auth: [{ method: "api-key", secret: "aws", help: "An AWS access key for Bedrock, as JSON ({\"kind\":\"aws\",\"accessKeyId\":…,\"secretAccessKey\":…}). Only this plugin's own process reads it, to sign each request." }],
  },
  vertex: {
    process: "own",
    // Exact hosts, never `*.googleapis.com`: `<location>-aiplatform.googleapis.com` for each location of
    // `VERTEX_LOCATIONS`, and Google's token endpoint, where the service account's JWT is exchanged. As for Bedrock,
    // every request goes out through the plugin's `net.fetch`, and a location off the list is refused there.
    capabilities: [...VERTEX_LOCATIONS.map((l) => `network:${l}-aiplatform.googleapis.com`), "network:oauth2.googleapis.com"],
    auth: [{ method: "api-key", secret: "gcp-service-account", help: "A Google Cloud service account key for Vertex AI, as JSON. Only this plugin's own process reads it, to sign its token requests." }],
  },
};

/** The providers whose plugin writes down speech too: the speech model of the SDK's (`SPEECH_MODELS`), the name the person knows it by, and where his words go
 *  when that isn't the provider alone. Used only once he picks it in Settings, Voice. */
export const SPEECH_LISTENERS: Readonly<Record<string, { model: string; name: string; goesTo?: string }>> = {
  google: { model: "google/gemini-transcribe-1", name: "Google" },
  openai: { model: "openai/gpt-transcribe", name: "OpenAI" },
  openrouter: { model: "openrouter/openai/gpt-transcribe", name: "OpenRouter", goesTo: "OpenRouter, which passes it on to OpenAI" },
  xai: { model: "xai/grok-voice-transcribe-2.0", name: "xAI" },
};

/** A provider's listener as its manifest says it: the host its requests go to and the entry, with one sentence on what it costs and where the words go. */
export function speechListenerFor(providerId: string): { host: string; entry: Record<string, unknown> } | undefined {
  const l = SPEECH_LISTENERS[providerId];
  if (l === undefined) return undefined;
  const model = SPEECH_MODELS.find((m) => m.id === l.model);
  if (model === undefined) throw new Error(`the SDK has no speech model ${l.model}`);
  const [price, ...later] = model.recording.price;
  // A price that changes on a day needs a sentence that says so, written by hand.
  if (price === undefined || later.length > 0) throw new Error(`${l.model} has more than one price: say in its sentence when it changes`);
  const cost = `${model.recording.estimated === true ? "about " : ""}$${price.perHourUsd.toFixed(2)}`;
  return {
    host: new URL(model.endpoint).host,
    entry: { id: providerId, name: l.name, ready: "ready", listen: "listen", price: `${cost} an hour`, about: `It costs ${cost} an hour on your own ${l.name} account, and what you say goes to ${l.goesTo ?? l.name}.` },
  };
}

/** The header each generic protocol's adapter puts an API key in: Bearer for the OpenAI shapes (the default, left
 *  unsaid), `x-api-key` for Messages. */
export function keyPlacementFor(protocol: "openai-chat" | "openai-responses" | "anthropic-messages"): { header: "x-api-key" } | undefined {
  return protocol === "anthropic-messages" ? { header: "x-api-key" } : undefined;
}
