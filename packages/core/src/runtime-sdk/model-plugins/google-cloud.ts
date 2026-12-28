// Claude on Google Cloud (`moss/model-vertex-anthropic`): the key, the project and the place it runs in, for conversations, helper jobs, prices and the
// lists. One row stands for a model wherever it runs; the catalog package says which places serve it and what a place costs (`vertexClaudeLocations`,
// `vertexClaudeModelForLocation`, read from Google's cards and price list on 2026-12-27). Bedrock's twin is `bedrock.ts`.
import { VERTEX_CLAUDE_PROVIDER_ID, vertexClaudeModelForLocation, vertexClaudeRefusal, type WinterCatalog, type WinterModelDescriptor } from "@waifucave/clover-provider-catalog";

export const CLAUDE_ON_GOOGLE = VERTEX_CLAUDE_PROVIDER_ID;
export const CLAUDE_ON_GOOGLE_PLUGIN = `moss/model-${VERTEX_CLAUDE_PROVIDER_ID}`;
/** The provider whose saved key fits this one too, and what the person knows it as. */
export const GEMINI_ON_GOOGLE = "vertex";
/** The custom sign-in that takes that key over (the manifest's `auth`, the plugin's handler and the core flow it names). */
export const SAVED_KEY_HANDLER = "savedKey";
export const SAVED_KEY_FLOW = "google-cloud-key";
export const SAVED_KEY_NAME = "The key saved for Google Vertex AI";

export const projectKey = "projectId";
export const placeKey = "claudeLocation";
const places = {
  global: "Anywhere (cheapest)", us: "Only in the US", eu: "Only in Europe",
  "us-east5": "Only in Ohio (older models)", "europe-west1": "Only in Belgium (older models)", "asia-southeast1": "Only in Singapore (older models)",
};
type Place = keyof typeof places;
const words = {
  project: "Project ID",
  projectHelp: "Leave it empty to use the project your key belongs to.",
  place: "Where Claude runs",
  price: "Every choice except Anywhere costs 10% more. Ohio, Belgium and Singapore run only Opus 4.6, Sonnet 4.6 and Haiku 4.5 (Singapore without Haiku 4.5).",
  missing: (name: string, place: string) => `${name} isn't available with “${place}”.`,
  elsewhere: "Change where Claude runs.",
  rate: (input: number, output: number) => `$${input} in · $${output} out / 1M tokens`,
  key: "A Google Cloud service account key: the whole JSON file. Only this plugin's own process reads it, to sign in to Google. Give the account the role Agent Platform User, and turn the Claude models on in Model Garden first.",
  notAKey: "That isn't a Google Cloud service account key. Paste the whole JSON file Google gave you.",
};
/** The regions Google serves the older models in; `global`, `us` and `eu` have hosts of their own form. */
export const CLAUDE_ON_GOOGLE_HOSTS: readonly string[] = [
  "aiplatform.googleapis.com", "aiplatform.us.rep.googleapis.com", "aiplatform.eu.rep.googleapis.com",
  "us-east5-aiplatform.googleapis.com", "europe-west1-aiplatform.googleapis.com", "asia-southeast1-aiplatform.googleapis.com",
  "oauth2.googleapis.com",
];

const DOCS = "https://platform.claude.com/docs/en/build-with-claude/claude-models-on-google-cloud/google-managed#data-sharing";
/** What the plugin's manifest says beside its models: the steps, the two fields. */
export const claudeOnGoogleManifest = {
  guide: [
    { text: "Turn on Claude in Model Garden: open the page, choose your project, find each Claude model you want and press Enable. The project needs billing.", url: "https://console.cloud.google.com/vertex-ai/model-garden" },
    { text: "Make a service account in the same project and give it the role Agent Platform User.", url: "https://console.cloud.google.com/iam-admin/serviceaccounts" },
    { text: "Open the account, then Keys, Add key, JSON. Paste the whole file as this provider's key under Keys and sign-ins." },
    { text: "For Claude Opus 5.6, share data with Anthropic for the project. Without it Google refuses that model alone.", url: DOCS },
  ],
  settings: {
    [projectKey]: { type: "string", title: words.project, description: words.projectHelp },
    [placeKey]: { type: "enum", title: words.place, description: words.price, default: "global", options: Object.entries(places).map(([value, title]) => ({ value, title })) },
  },
};
export const claudeOnGoogleKeyHelp = words.key;

export interface GoogleChoice { place: Place; project?: string }
export function googleChoice(place: unknown, project: unknown): GoogleChoice {
  const id = typeof project === "string" ? project.trim() : "";
  return { place: typeof place === "string" && Object.hasOwn(places, place) ? place as Place : "global", ...(id !== "" ? { project: id } : {}) };
}

/** Without the words that only repeat its provider's name. */
export const claudeOnGoogleName = (row: Pick<WinterModelDescriptor, "displayName">): string => row.displayName.replace(/ \(Google Cloud\)$/, "");

const refusal = (row: WinterModelDescriptor, place: Place): string | undefined =>
  vertexClaudeRefusal(row, place) === undefined ? undefined : `${words.missing(claudeOnGoogleName(row), places[place])} ${words.elsewhere}`;

const unavailable = new WeakMap<WinterModelDescriptor, string>();
export const googleRefusal = (row: WinterModelDescriptor): string | undefined => unavailable.get(row);

export function claudeOnGooglePrice(row: WinterModelDescriptor): string | undefined {
  const p = row.pricing?.value;
  return row.providerId === CLAUDE_ON_GOOGLE && p ? words.rate(p.inputPerMTokUsd, p.outputPerMTokUsd) : undefined;
}

/** The catalog as this choice has it: each row at its place's price, and one that isn't served there blocked, with the reason. */
export function withGoogleChoice(catalog: WinterCatalog, choice: GoogleChoice | undefined): WinterCatalog {
  if (choice === undefined || choice.place === "global") return catalog;
  return { ...catalog, models: catalog.models.map((row): WinterModelDescriptor => {
    if (row.providerId !== CLAUDE_ON_GOOGLE || row.status === "deprecated") return row;
    const why = refusal(row, choice.place);
    if (why === undefined) return vertexClaudeModelForLocation(row, choice.place);
    const { successor: _elsewhere, ...rest } = row;
    const blocked: WinterModelDescriptor = { ...rest, status: "blocked" };
    unavailable.set(blocked, why);
    return blocked;
  }) };
}

interface ServiceAccount { client_email: string; private_key: string; token_uri: string; project_id?: string }
/** What a saved item holds: the JSON file Google gives, as it is or inside the record a pasted key is saved as; or the material an adapter reads. */
function serviceAccountIn(raw: string): ServiceAccount | undefined {
  try {
    let v = JSON.parse(raw) as Record<string, unknown> | null;
    if (v?.["kind"] === "api-key" && typeof v["key"] === "string") v = JSON.parse(v["key"]) as Record<string, unknown> | null;
    if (v?.["kind"] === "gcp-service-account") v = { ...v, client_email: v["clientEmail"], private_key: v["privateKeyPem"], token_uri: v["tokenUri"] };
    if (v === null || typeof v["client_email"] !== "string" || typeof v["private_key"] !== "string" || typeof v["token_uri"] !== "string") return undefined;
    return v as unknown as ServiceAccount;
  } catch {
    return undefined;
  }
}

/** A pasted key as it is kept: the file on one line, or the sentence that says what is wrong with it. */
export function googleKeyToKeep(pasted: string): { key: string } | { refused: string } {
  return serviceAccountIn(pasted) === undefined ? { refused: words.notAKey } : { key: JSON.stringify(JSON.parse(pasted)) };
}

/** The key saved for Gemini on Google Cloud (Google Vertex AI in the lists), as this provider keeps its own; undefined where there is none, or none that fits. */
export function keyFromGemini(raw: string | null): string | undefined {
  const a = raw === null ? undefined : serviceAccountIn(raw);
  return a === undefined ? undefined : JSON.stringify({ type: "service_account", ...(a.project_id !== undefined ? { project_id: a.project_id } : {}), private_key: a.private_key, client_email: a.client_email, token_uri: a.token_uri });
}

/** A saved Google Cloud key as the adapters read it (the runtime's `gcp-service-account` material). Anything else goes on as it is, and the adapter says so. */
export function googleMaterial(raw: string): string {
  const a = serviceAccountIn(raw);
  return a === undefined ? raw : JSON.stringify({ kind: "gcp-service-account", clientEmail: a.client_email, privateKeyPem: a.private_key, tokenUri: a.token_uri });
}

/** The project a saved key belongs to: no secret, it is in every address the key is used at. */
export function projectOfKey(raw: string | null): string | undefined {
  const id = raw === null ? undefined : serviceAccountIn(raw)?.project_id;
  return typeof id === "string" && id !== "" ? id : undefined;
}
