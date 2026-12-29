// The connectors MOSS knows by itself (the owner, 2026-12-23): the makers' own MCP servers on the web, one list for all that offer one (the
// plugins page's "Popular plugins", and what an agent suggests). It is data and does nothing: a connector is added by `plugin.install`
// (`{ from: "wrap", kind: "mcp-url", value: address }`) at the person's press, runs after their OK, and reaches the maker's account once they signed in there.
//
// An address is never written from memory: `docs` is the maker's own page it was read on, `read` the day. Who changes one reads the page again.
import type { KnownConnector, KnownPart } from "@waifucave/moss-protocol";
import { CONNECTOR_PICTURES } from "./connector-pictures";
import { RUNNING_STATES, type PluginRecord } from "../contracts/plugin-registry";

/** One entry, and why it isn't offered yet, if it isn't. */
const pictured = (id: string): { picture?: string } => (Object.hasOwn(CONNECTOR_PICTURES, id) ? { picture: CONNECTOR_PICTURES[id]! } : {});

interface Entry extends Omit<KnownConnector, "plugin"> {
  heldBack?: string;
  /** Its sign-in wants MOSS to register each time: it says it takes an app's own web address (`agent/mcp/client-document.ts`), and then refuses MOSS's. */
  registers?: true;
  /** What somebody would say instead of its name: whole words, lower case. Never sent to an app. */
  finds?: string;
}

const signIn = (id: string, name: string, address: string, about: string, docs: string, more: Pick<Entry, "limit" | "heldBack" | "finds"> = {}): Entry => ({ id, name, address, about, access: "sign-in", docs, read: "2026-12-23", ...more });
const open = (id: string, name: string, address: string, about: string, docs: string): Entry => ({ id, name, address, about, access: "none", docs, read: "2026-12-23" });

/** The everyday ones (the owner, 2026-12-24). Each maker's page says any app may sign in, and each sign-in was begun once from MOSS as far as the maker's own page,
 *  with nobody's account (`scripts/connector-sign-ins.ts`). Nobody has gone further yet. */
const everyday = (id: string, name: string, address: string, about: string, docs: string, limit?: string, more: Pick<Entry, "finds"> = {}): Entry =>
  ({ ...signIn(id, name, address, about, docs, limit === undefined ? {} : { limit }), read: "2026-12-24", ...more });


/** What people build and create with (the owner, 2026-12-25). Read and begun as the everyday ones. Where one costs money or reaches the public, its `limit` says so. */
const building = (id: string, name: string, address: string, about: string, docs: string, limit?: string, more: Pick<Entry, "registers" | "heldBack" | "finds"> = {}): Entry =>
  ({ ...signIn(id, name, address, about, docs, limit === undefined ? {} : { limit }), read: "2026-12-25", ...more });

/** An entry whose maker's page, and whose server, were read again, and what stood here changed with it. */
const again = (e: Entry): Entry => ({ ...e, read: "2026-12-29" });

export const CONNECTORS: readonly Entry[] = [
  signIn("notion", "Notion", "https://mcp.notion.com/mcp", "Reads and changes the pages of your Notion workspace.", "https://developers.notion.com/docs/get-started-with-mcp"),
  signIn("linear", "Linear", "https://mcp.linear.app/mcp", "Finds, writes and updates your Linear issues, projects and comments.", "https://linear.app/docs/mcp", { finds: "issues issue" }),
  signIn("atlassian", "Atlassian", "https://mcp.atlassian.com/v2/mcp", "Searches and updates your work in Jira, Confluence and Bitbucket.",
    "https://support.atlassian.com/atlassian-rovo-mcp-server/docs/getting-started-with-the-atlassian-remote-mcp-server/", { finds: "jira confluence bitbucket wiki" }),
  signIn("sentry", "Sentry", "https://mcp.sentry.dev/mcp", "Looks up the errors of your apps in Sentry and helps you sort them.", "https://mcp.sentry.dev/"),
  signIn("intercom", "Intercom", "https://mcp.intercom.com/mcp", "Reads and answers your customers' conversations, contacts and help articles in Intercom.", "https://developers.intercom.com/docs/guides/mcp",
    { limit: "For workspaces hosted in the US. One hosted in the EU has another address." }),
  again(signIn("vercel", "Vercel", "https://mcp.vercel.com", "Shows your Vercel projects, their deployments and logs.", "https://vercel.com/docs/agent-resources/vercel-mcp", { finds: "hosting deploy deployments" })),
  signIn("cloudflare", "Cloudflare", "https://mcp.cloudflare.com/mcp", "Looks after what you run on Cloudflare and searches its documentation.",
    "https://developers.cloudflare.com/agents/model-context-protocol/mcp-servers-for-cloudflare/"),
  signIn("supabase", "Supabase", "https://mcp.supabase.com/mcp", "Queries and manages your Supabase projects and their databases.", "https://supabase.com/docs/guides/getting-started/mcp"),
  signIn("hugging-face", "Hugging Face", "https://huggingface.co/mcp?login", "Finds models, datasets, apps and papers on Hugging Face.", "https://github.com/huggingface/hf-mcp-server", { finds: "models model datasets" }),
  signIn("todoist", "Todoist", "https://ai.todoist.net/mcp", "Reads, adds and finishes your Todoist tasks.", "https://developer.todoist.com/api/v1/todoist-mcp.md", { finds: "tasks todo to-do list" }),
  signIn("airtable", "Airtable", "https://mcp.airtable.com/mcp", "Reads and changes the records of your Airtable bases.", "https://support.airtable.com/docs/using-the-airtable-mcp-server"),
  signIn("monday", "monday.com", "https://mcp.monday.com/mcp", "Reads and updates your boards on monday.com.", "https://developer.monday.com/api-reference/docs/integrate-with-monday-mcp",
    { limit: "An administrator of your monday.com account may have to allow it first.", finds: "boards board" }),
  signIn("webflow", "Webflow", "https://mcp.webflow.com/mcp", "Works on the sites in your Webflow account.", "https://developers.webflow.com/mcp/reference/getting-started",
    { limit: "A workspace hosted in the EU has another address." }),
  again(signIn("gitlab", "GitLab", "https://gitlab.com/api/v4/mcp", "Works with your projects, issues and merge requests on GitLab.com.", "https://docs.gitlab.com/user/gitlab_duo/model_context_protocol/mcp_server/",
    { limit: "You need to be in a group on GitLab that allows it. Groups do, unless an owner turned it off.", finds: "issues merge requests" })),
  signIn("neon", "Neon", "https://mcp.neon.tech/mcp", "Manages your Neon databases and runs queries in them.", "https://neon.com/docs/ai/neon-mcp-server"),
  signIn("clickup", "ClickUp", "https://mcp.clickup.com/mcp", "Finds, adds and updates tasks and documents in ClickUp.", "https://developer.clickup.com/docs/connect-an-ai-assistant-to-clickups-mcp-server", { finds: "tasks" }),
  everyday("fastmail", "Fastmail", "https://api.fastmail.com/mcp", "Finds, reads and writes your mail in Fastmail, with its calendars and contacts.", "https://www.fastmail.com/help/articles/15869557281295", undefined, { finds: "mail email e-mail calendar inbox" }),
  signIn("calendly", "Calendly", "https://mcp.calendly.com", "Looks up and books the meetings in your Calendly.", "https://developer.calendly.com/calendly-mcp-server",
    { heldBack: "Calendly takes only apps whose way back from its sign-in is a website; an app on one's own computer is refused." }),
  everyday("cal-com", "Cal.com", "https://mcp.cal.com/mcp", "Looks up, books and moves the meetings in your Cal.com account.", "https://cal.com/docs/mcp-server"),
  everyday("ticktick", "TickTick", "https://mcp.ticktick.com", "Reads, adds and finishes your TickTick tasks.", "https://help.ticktick.com/articles/7438129581631995904", undefined, { finds: "tasks todo to-do list" }),
  everyday("any-do", "Any.do", "https://mcp.any.do/mcp", "Reads, adds and finishes your tasks and lists in Any.do.", "https://www.any.do/developers", undefined, { finds: "tasks todo to-do list" }),
  everyday("evernote", "Evernote", "https://mcp.evernote.com/mcp", "Searches, reads and writes your notes in Evernote.", "https://evernote.com/mcp", "It needs a paid Evernote plan or its trial."),
  everyday("granola", "Granola", "https://mcp.granola.ai/mcp", "Looks up the notes of your meetings in Granola.", "https://docs.granola.ai/help-center/sharing/integrations/mcp"),
  everyday("readwise", "Readwise", "https://mcp2.readwise.io/mcp", "Searches your highlights in Readwise and what you saved in Reader.", "https://docs.readwise.io/tools/mcp"),
  everyday("raindrop", "Raindrop", "https://api.raindrop.io/rest/v2/ai/mcp", "Finds and keeps your bookmarks in Raindrop.", "https://developer.raindrop.io/mcp/mcp", "It needs Raindrop's Pro plan."),
  signIn("zapier", "Zapier", "https://mcp.zapier.com/api/v1/connect", "Reaches Gmail, Slack and many other apps through your Zapier account.", "https://docs.zapier.com/mcp/overview/how-connections-work",
    { heldBack: "Zapier lets only the apps it names sign in; any other needs a token made on its page. What is asked and answered passes through Zapier." }),
  signIn("dropbox", "Dropbox", "https://mcp.dropbox.com/mcp", "Finds and reads the files in your Dropbox.", "https://help.dropbox.com/integrations/connect-dropbox-mcp-server",
    { heldBack: "Dropbox lets only the apps it names sign in by themselves; any other needs an app registered with Dropbox." }),
  building("stripe", "Stripe", "https://mcp.stripe.com", "Looks up and changes the payments, customers, invoices and refunds in your Stripe account.", "https://docs.stripe.com/mcp",
    "It works with real money: it can refund, charge and send. Stripe asks you to sign in again every 14 days.", { finds: "payments payment invoices subscriptions refunds checkout" }),
  building("paypal", "PayPal", "https://mcp.paypal.com/mcp", "Looks up payments and disputes, and writes invoices, orders and refunds in your PayPal account.", "https://developer.paypal.com/ai-tools/mcp-server",
    "It works with real money: it can send invoices and refund payments.",
    { finds: "payments payment invoices refunds", heldBack: "The address PayPal's page names answers \"not found\"; this one works, but only PayPal's sign-in service names it, no page of PayPal's." }),
  building("revenuecat", "RevenueCat", "https://mcp.revenuecat.ai/mcp", "Looks up your app's subscriptions, purchases and customers in RevenueCat, and changes its products and offers.", "https://www.revenuecat.com/docs/tools/mcp/setup",
    "What it changes reaches the people who pay for your app.", { finds: "in-app purchases subscriptions paywall" }),
  // `?oauth=initialize` is the maker's for an app that signs in when the server asks at the first answer: without it this server greets and
  // lists for anybody and asks only at a call, and "Connect" opened no sign-in.
  again(building("aws", "AWS", "https://aws-mcp.us-east-1.api.aws/mcp?oauth=initialize", "Looks after your servers, S3 storage and everything else you run on Amazon Web Services.",
    "https://docs.aws.amazon.com/agent-toolkit/latest/userguide/getting-started-aws-mcp-server.html", "What it starts there costs money. Your AWS user first needs the policy AWSMCPSignInOAuthAccessPolicy.", { finds: "amazon s3 ec2 lambda dynamodb cloudfront bucket" })),
  building("runpod", "Runpod", "https://mcp.runpod.io/", "Starts, stops and looks after your GPU machines on Runpod.", "https://docs.runpod.io/get-started/mcp-servers", "A machine it starts costs money until it is stopped.", { finds: "gpu gpus pod pods" }),
  building("railway", "Railway", "https://mcp.railway.com", "Deploys and looks after your apps and databases on Railway.", "https://docs.railway.com/ai/mcp-server", "What it starts there costs money, and what it deploys is live.", { finds: "hosting deploy" }),
  building("netlify", "Netlify", "https://mcp.netlify.com/mcp", "Deploys and looks after your websites on Netlify.", "https://docs.netlify.com/build/build-with-ai/agent-setup-guides/agent-setup-overview/", "A site it publishes is on the web for everyone.", { finds: "hosting deploy website" }),
  building("expo", "Expo", "https://mcp.expo.dev/mcp", "Starts and checks the app builds of your Expo projects, and hands them in to the stores.", "https://docs.expo.dev/mcp/",
    "Builds, simulators and sandboxes can cost money, and what it hands in goes to the App Store or Google Play.", { finds: "react native ios android builds testflight" }),
  building("lovable", "Lovable", "https://mcp.lovable.dev", "Builds, changes and publishes your apps on Lovable.", "https://docs.lovable.dev/integrations/lovable-mcp-server",
    "Building uses your Lovable credits, and an app it publishes is on the web for everyone.", { registers: true, finds: "app builder website" }),
  building("base44", "Base44", "https://app.base44.com/mcp", "Builds and changes your apps on Base44.", "https://docs.base44.com/developers/backend/overview/mcp-server",
    "It needs Base44's Builder plan or a higher one, and it can publish what it builds and post for your business.", { finds: "app builder" }),
  building("replit", "Replit", "https://mcp.replit.com/server/mcp", "Builds, changes and publishes your apps on Replit.", "https://docs.replit.com/platforms/mcp-server",
    "Building there can cost money, and an app it publishes is on the web for everyone.", { finds: "app builder coding" }),
  building("higgsfield", "Higgsfield", "https://mcp.higgsfield.ai/mcp", "Makes pictures, videos and sound with Higgsfield.", "https://higgsfield.ai/creator-hub/help-center/integrations/how-do-i-connect-higgsfield-to-ai-agent",
    "It needs a paid Higgsfield plan, and everything it makes uses your credits.", { finds: "image images video videos pictures" }),
  again(building("elevenlabs", "ElevenLabs", "https://api.elevenlabs.io/v1/mcp", "Makes speech, music, sound effects and pictures with ElevenLabs, and looks after your voice agents there.", "https://elevenlabs.io/docs/eleven-api/resources/mcp-server",
    "Everything it makes uses your ElevenLabs credits. An account kept in the EU, India or Singapore has another address.", { finds: "voice voices speech tts music" })),
  building("tripo", "Tripo", "https://msapi.tripo3d.ai/mcp", "Makes 3D models from text or pictures in your Tripo Studio account, and remeshes, textures, rigs and animates them.", "https://github.com/Tripo-Developer/Tripo-Studio-MCP/blob/main/INSTALL.md",
    "Everything it makes uses your Tripo Studio credits. It works with a personal account, not yet with a team's.", { finds: "3d model models mesh rig" }),
  again(building("replicate", "Replicate", "https://mcp.replicate.com/sse", "Runs AI models for pictures, video, sound and text on Replicate.", "https://mcp.replicate.com/",
    "Each run costs money. Its sign-in page asks for a token you make at Replicate.",
    { finds: "image images video models", heldBack: "Replicate's page names only an older kind of connection (/sse), which MOSS doesn't speak; the address without it answers \"not found\"." })),
  building("resend", "Resend", "https://mcp.resend.com/mcp", "Sends email from your own domain with Resend, and looks up what was sent.", "https://resend.com/docs/mcp-server", "It can write to real people in your name.", { finds: "email newsletter" }),
  building("posthog", "PostHog", "https://mcp.posthog.com/mcp", "Reads your product's analytics, recordings and errors in PostHog, and changes its feature flags and surveys.", "https://posthog.com/docs/model-context-protocol",
    "A few of its tools use AI that PostHog bills.", { finds: "analytics funnels session replay" }),
  building("trello", "Trello", "https://mcp.trello.com/v1", "Reads and changes your boards, lists and cards in Trello.", "https://support.atlassian.com/trello/docs/connect-trello-to-ai-assistants-with-trello-mcp/", undefined, { finds: "kanban board boards cards tasks" }),
  open("microsoft-learn", "Microsoft Learn", "https://learn.microsoft.com/api/mcp", "Searches Microsoft's documentation and its code samples.", "https://learn.microsoft.com/en-us/training/support/mcp"),
  open("context7", "Context7", "https://mcp.context7.com/mcp", "Looks up the current documentation of code libraries.", "https://context7.com/docs/resources/all-clients"),
];

/** One of the person's own apps on a Mac (the owner, 2026-12-24): a part of MOSS's own tree that is off until the person connects it. macOS keeps the
 *  door to each, and asks at that press alone. An account the person has in macOS (Google's, Outlook's, iCloud's) is in these apps already. */
interface MacPart extends Omit<KnownPart, "on"> {
  /** Words somebody would look for it by, beside its name. */
  finds: string;
  /** What its yes lets the bots do, after "This will let your bots ". */
  does: string;
  /** Said in the card's details, beside `about`. */
  more?: string;
  /** The person's own switch, where macOS has no question of its own. */
  switch?: true;
}
const asks = (yes = "Allow") => `macOS asks next. Choose ${yes}.`;
export const MAC_PARTS: readonly MacPart[] = [
  { id: "apple-calendar", plugin: "moss/mac-calendar", name: "Apple Calendar", does: "look up, add and change your appointments", about: "Looks up, adds and changes your appointments, in every account your Mac has: Google, Outlook, iCloud. While a routine waits for an appointment, MOSS looks into your calendars by itself.", asks: asks("Allow Full Access"), finds: "google calendar outlook exchange icloud appointments events schedule meeting" },
  { id: "apple-mail", plugin: "moss/mac-mail", name: "Apple Mail", does: "find, read and write your mail", about: "Finds, reads and writes your mail, in every account Mail has: Gmail, Outlook, iCloud.", asks: asks(), finds: "gmail google email e-mail mail outlook hotmail icloud inbox" },
  { id: "imessage", plugin: "moss/mac-messages", name: "iMessage", does: "send messages in your name", about: "Sends messages to people in your name, through Messages.", asks: asks(), finds: "messages sms text apple message send" },
  { id: "imessage-history", plugin: "moss/mac-message-history", name: "iMessage history", does: "read the messages kept on your Mac", about: "Reads the messages kept on your Mac.", switch: true,
    asks: "This switch lets MOSS Connect read your whole disk.",
    more: "System Settings opens next, at Full Disk Access: switch on MOSS Connect there. The switch is for all your files; MOSS Connect reads only your messages.",
    finds: "messages sms text apple read chats conversation" },
  { id: "apple-reminders", plugin: "moss/mac-reminders", name: "Apple Reminders", does: "look up, add and finish your reminders", about: "Looks up, adds and finishes your reminders.", asks: asks("Allow Full Access"), finds: "tasks todo to-do list icloud" },
  { id: "apple-contacts", plugin: "moss/mac-contacts", name: "Apple Contacts", does: "look up and add people's numbers and addresses", about: "Looks up people's numbers and addresses, and adds new ones.", asks: asks(), finds: "address book people phone numbers google icloud" },
  { id: "apple-notes", plugin: "moss/mac-notes", name: "Apple Notes", does: "find, read and write your notes", about: "Finds, reads and writes your notes.", asks: asks(), finds: "notes icloud" },
  { id: "apple-music", plugin: "moss/mac-music", name: "Apple Music", does: "play your music and look through your library", about: "Plays, pauses and finds the music in your library, and makes playlists.", asks: asks(), finds: "music songs song playlist album play pause itunes" },
];
export const macPart = (plugin: string): MacPart | undefined => MAC_PARTS.find((p) => p.plugin === plugin);
/** What the person sets up themselves, once, on its own page: a service that takes only registered apps with an app of their own, or one with a token they make
 *  there. Suggest proposes one with a card whose yes opens that page and turns nothing on (`plugin-host/set-up-cards.ts`). */
const SET_UP: readonly (Omit<KnownPart, "on"> & Pick<Entry, "finds">)[] = [
  { id: "google", plugin: "moss/google", name: "Google", about: "Gmail, Google Calendar and Google Drive, through a Google app of your own.", asks: "Google lets only registered apps in. Making one for yourself takes a few minutes and costs nothing.", setUp: true, finds: "mail email calendar drive files" },
  { id: "slack", plugin: "moss/slack", name: "Slack", about: "Your channels, direct messages and searches in Slack, through a Slack app of your own workspace.", asks: "You make an app on Slack's page, which is filled in already, and paste its two codes here.", setUp: true, finds: "messages channels chat" },
  { id: "github", plugin: "moss/github", name: "GitHub", about: "Your repositories, issues and pull requests on GitHub, with a token of your own.", asks: "You make a token on GitHub's page, which is filled in already, and paste it here.", setUp: true, finds: "git repository repositories issues pull requests" },
  { id: "canva", plugin: "moss/canva", name: "Canva", about: "Your designs in Canva: finds, makes, changes and exports them, through a Canva app of your own.", asks: "Canva lets only registered apps in. You make one for yourself on its page and paste its two codes here.", setUp: true, finds: "design designs poster presentation" },
  { id: "google-cloud", plugin: "moss/google-cloud", name: "Google Cloud", about: "Your projects on Google Cloud (GCP), with Google's own gcloud and bq commands, through a Google app of your own. What it starts there costs money.", asks: "Google lets only registered apps in. Making one for yourself takes a few minutes and costs nothing.", setUp: true, finds: "gcp gcloud bigquery bq" },
  { id: "meta", plugin: "moss/meta", name: "Meta", about: "Your ads on Facebook and Instagram, through a Meta app of your own. Ads it starts cost money; it can't write posts.", asks: "Meta lets only registered apps in. You make one for yourself on its page and paste its number here.", setUp: true, finds: "facebook instagram ads ad campaign adverts marketing" },
  { id: "render", plugin: "moss/render", name: "Render", about: "Your web services, databases and their logs on Render, with a key of your own. What it starts there costs money.", asks: "You make a key on Render's page and paste it here.", setUp: true, finds: "hosting deploy" },
];
/** The words a connector or a service set up once is found by, beside its name; they stay here (`word-match.ts` weighs them). */
export const foundBy = (id: string): string => [...CONNECTORS, ...SET_UP].find((c) => c.id === id)?.finds ?? "";
/** What a bot is told of one that is set up when its tools aren't there: a token has an end, which nothing here is told of. */
const NOT_THERE: Readonly<Record<string, string>> = {
  github: "If they aren't there, its token has most likely run out (GitHub's page proposes 90 days): say so, and that the user makes a new one with the steps in MOSS, Settings, Plugins, GitHub.",
};
export const whereNotThere = (id: string): string => (Object.hasOwn(NOT_THERE, id) ? ` ${NOT_THERE[id]!}` : "");
/** Those, whatever the system. */
export const setUpList = (plugins: readonly Pick<PluginRecord, "id" | "state" | "enabled">[]): KnownPart[] =>
  SET_UP.flatMap(({ finds: _, ...p }) => { const r = plugins.find((x) => x.id === p.plugin); return r === undefined ? [] : [{ ...p, on: r.enabled, ...pictured(p.id) }]; });

/** The parts this computer has: none where its system isn't macOS. */
export function partList(plugins: readonly Pick<PluginRecord, "id" | "state" | "enabled">[], os: string = process.platform): (KnownPart & Pick<MacPart, "finds">)[] {
  if (os !== "darwin") return [];
  return MAC_PARTS.flatMap(({ switch: _, does: _does, more: _more, ...p }) => {
    const r = plugins.find((x) => x.id === p.plugin);
    return r === undefined || (r.state !== "off" && !RUNNING_STATES.has(r.state)) ? [] : [{ ...p, on: r.enabled }];
  });
}

/** Services with no way in that MOSS could use: none of the maker's own for a person's account, or one only for the apps the maker names. What was read
 *  of each stands in docs/connectors.md. They are used in the person's own browser instead. */
const BY_BROWSER: readonly { name: string; words: readonly string[] }[] = [
  { name: "WhatsApp", words: ["whatsapp"] }, { name: "Telegram", words: ["telegram"] }, { name: "Discord", words: ["discord"] }, { name: "Spotify", words: ["spotify"] },
  { name: "Outlook", words: ["outlook", "hotmail"] }, { name: "Gmail", words: ["gmail"] }, { name: "Google", words: ["google"] }, { name: "Slack", words: ["slack"] }, { name: "iMessage", words: ["imessage"] },
  { name: "Unsplash", words: ["unsplash", "stock photo", "stock photos"] }, { name: "Instagram", words: ["instagram"] }, { name: "Facebook", words: ["facebook"] }, { name: "Figma", words: ["figma"] },
  { name: "Shopify", words: ["shopify"] }, { name: "PayPal", words: ["paypal"] }, { name: "Replicate", words: ["replicate"] }, { name: "Asana", words: ["asana"] }, { name: "HubSpot", words: ["hubspot"] }, { name: "Box", words: ["box", "box.com"] }, { name: "Zoom", words: ["zoom"] },
];
/** One written as two words needs both. */
export const byBrowser = (words: readonly string[]): string[] => BY_BROWSER.filter((b) => b.words.some((w) => w.split(" ").every((x) => words.includes(x)))).map((b) => b.name);

const same = (url: string): string | undefined => { try { return new URL(url).href.replace(/\/$/, ""); } catch { return undefined; } };

/** The entry of an address, for the name a plugin made of it gets. */
export const connectorAt = (address: string): Entry | undefined => { const at = same(address); return at === undefined ? undefined : CONNECTORS.find((c) => same(c.address) === at); };

/** The plugins that are a connector of an address, by that address. */
function addedBy(plugins: readonly Pick<PluginRecord, "id" | "manifest">[]): Map<string, string> {
  const added = new Map<string, string>();
  for (const p of plugins) {
    const servers = (p.manifest?.contributes as { mcpServers?: Record<string, { type?: unknown; url?: unknown }> } | undefined)?.mcpServers ?? {};
    for (const s of Object.values(servers)) if (s.type === "http" && typeof s.url === "string") { const at = same(s.url); if (at !== undefined && !added.has(at)) added.set(at, p.id); }
  }
  return added;
}

/** The plugin an address is already added as. */
export const addedAs = (plugins: readonly Pick<PluginRecord, "id" | "manifest">[], address: string): string | undefined => { const at = same(address); return at === undefined ? undefined : addedBy(plugins).get(at); };

/** The list as it is offered, each with the plugin it is already added as. */
export function connectorList(plugins: readonly Pick<PluginRecord, "id" | "manifest">[]): KnownConnector[] {
  const added = addedBy(plugins);
  return CONNECTORS.flatMap(({ heldBack, registers: _r, finds: _f, ...c }) => {
    const plugin = added.get(same(c.address)!);
    return heldBack !== undefined ? [] : [{ ...c, ...pictured(c.id), ...(plugin !== undefined ? { plugin } : {}) }];
  });
}
