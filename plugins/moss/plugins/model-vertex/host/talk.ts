// Gemini Live on Google Cloud as a voice the person talks with (`moss.voice.conversations`, spec §6.6), in the person's own project
// (docs.cloud.google.com/gemini/platform/models/live-api/start-manage-session). What opens the socket is not the saved key but a short-lived token that key
// signs for, as for this plugin's models; both stay in this process of the plugin's own, and go only to Google's hosts its manifest names.
import { materialOfSecret, runWithProviderTransport, speechConversationHandlers, vertexTransport } from "@waifucave/clover-provider-runtime";
import { hostLabelOf, talksAtSettings, type ReadyNeeds } from "@waifucave/moss-plugin-sdk/own-address";

const NAME = "Google Cloud", SECRET = "gcp-service-account", PLACES = ["us-central1", "asia-south1"];
type Handlers = ReturnType<typeof speechConversationHandlers>;
type OpenArgs = Parameters<Handlers["talk"]["open"]>[0];
type Socket = Parameters<Handlers["talk"]["open"]>[1];
interface Own { readonly api: { readonly secrets?: { get(name: string): Promise<string | undefined> }; readonly settings: { get<T>(key: string): Promise<T | undefined> } } }
type TalkCtx = Socket & Own;
type ReadyCtx = Parameters<Handlers["ready"]>[1] & Own;

const google = vertexTransport();
/** The token the saved key signs for; `undefined` where no key is saved. Kept until it ends. */
async function token(ctx: ReadyCtx): Promise<string | undefined> {
  const saved = await ctx.api.secrets?.get(SECRET);
  if (saved === undefined || saved === "") return undefined;
  const material = materialOfSecret(saved);
  const readOnly = async (): Promise<never> => { throw new Error("this process only reads its key"); };
  const connection = { providerId: "vertex", location: PLACES[0]!, project: "none" };
  const of = { connection, credentials: { get: async () => material, set: readOnly, delete: readOnly }, authRef: { kind: "keychain", account: SECRET } } as never;
  const headers = await runWithProviderTransport((url, init) => ctx.api.net.fetch(String(url), init, { auth: false }), () => google.headers(of, google.endpoint(of).policy, false, {}));
  return headers.authorization;
}

const conversations = talksAtSettings(
  async (settings) => {
    const project = hostLabelOf(await settings.get("projectId")), place = await settings.get<string>("talkLocation");
    if (project === undefined) return { why: "it needs your project ID, in this provider's settings" };
    const location = place !== undefined && PLACES.includes(place) ? place : PLACES[0]!;
    return { baseUrl: `https://${location}-aiplatform.googleapis.com/v1/projects/${project}/locations/${location}` };
  },
  ({ baseUrl }) => speechConversationHandlers({ auth: SECRET, name: NAME, models: ["vertex/gemini-3.8-live"], baseUrl }),
);

/** The runtime asks the host for the key by name; here the token goes in its place, and the host adds none. */
const signed = (ctx: TalkCtx): TalkCtx => ({
  signal: ctx.signal,
  api: {
    settings: ctx.api.settings,
    net: {
      fetch: ctx.api.net.fetch,
      socket: async (url, init, options) => {
        const bearer = await token(ctx);
        if (bearer === undefined) throw Object.assign(new Error("no key is saved"), { code: "no_credential" });
        return ctx.api.net.socket(url, { ...init, headers: { ...Object.fromEntries(new Headers(init?.headers)), authorization: bearer } }, { ...options, auth: false });
      },
    },
  },
});

export const talk = { ...conversations.talk, open: (args: OpenArgs, ctx: TalkCtx) => conversations.talk.open(args, signed(ctx)) };

export async function ready(_args: unknown, ctx: ReadyCtx): Promise<{ ready: boolean; why?: string; needs?: ReadyNeeds }> {
  try {
    if ((await token(ctx)) === undefined) return { ready: false, why: `add your ${NAME} key in Settings first`, needs: "key" };
  } catch (err) {
    const status = (err as { status?: unknown } | null)?.status, code = (err as { code?: unknown } | null)?.code;
    // Google answers 400 to a key that was deleted. A slow network isn't the person's set-up: the talk itself says what is wrong.
    if (status === 400 || status === 401 || status === 403 || code === "capability") return { ready: false, why: `${NAME} didn't take your key`, needs: "new-key" };
  }
  // Without the key: the set-up alone is asked for here, and nothing more goes to Google.
  return conversations.ready({}, { ...ctx, signal: ctx.signal, api: { settings: ctx.api.settings, net: { fetch: async () => new Response(null, { status: 204 }) } } } as ReadyCtx);
}
