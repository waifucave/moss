// MOSS Voice's host half (spec §6.6), built on general capabilities only:
// * It is told of a bot's turn by its `replies` hook, an observer (it changes nothing and the replies keep streaming), follows the conversation from the turn's
//   first word and says the answer while it is written (`src/aloud.ts`), unless its "Speak replies" setting is off. A voice of another plugin's is handed the
//   last reply at the turn's end instead.
// * A bot's voice is the user's choice, this plugin's own setting for that bot (`provider`, `voice`, `model`, bot
//   scope); else the default the plugin that brings the bot gives on this plugin's point `moss.voice.defaults` (only for its own
//   bot; the user's choice always wins). A default voice speaks only when its provider says it is set up (its
//   `ready`; a provider with none doesn't count), and the bot's Voice section says why not. The user may also say "no
//   voice" for one bot (its `silent` setting): nothing of it is spoken or heard. A provider is found by its plugin and
//   its entry id, so another plugin's entry of the same name never gets the text.
// * The provider is an entry of its own point, `moss.voice.providers` (Fish Audio fills it from its own folder): its
//   `speak` handler answers with the audio as it is made (`points.stream`), and this streams it to the plugin's
//   background part, the player (`streams.open("speech")`), which takes the device's speech turn, plays it and moves
//   the bot's mouth.
// * Which voice speaks and hears is the platform's pick on this plugin's own point `moss.voice.modes`, one at a time
//   (P4, titled "Voice"): the user's pick in Settings, else MOSS Voice, which fills it itself. When the active one is
//   another plugin's, it is handed the reply (`reply`) and speaks it its own way, and push-to-talk's recording (`hear`).
// * Its ui table: `speak` (the speak button under a reply, `conversation.message.action`), `stop` (the stage's chip),
//   `voiceOf`/`forget` (a bot's voice for its parts) and `ready` (the player, once it accepts speech).
// * The player's controls go as `ui.send` messages that carry the whole state (`holds`: the utterances push-to-talk
//   holds; `stops`: each bot's stop count), so the newest message of each is all a part needs.
// * Push-to-talk: this plugin's own talk button (`composer.action`) records and streams the audio here (`talk`); the
//   active voice writes it down (another plugin's `hear`, else the bot's provider's `listen`), the player held meanwhile,
//   and the button sends the words as the user's message. Its held key binding (`push-to-talk`, Ctrl+Shift+Space) holds
//   the button from the keyboard: its down and up are passed on to the button.
// * A coding session has no bot, so it has no voice of a bot's: whoever writes down what the person says there is one choice for all of them (`listener`), else
//   one that needs no setting up (an entry with `fallback`, such as the Mac's own). Any other is used only once the person picks it: it may cost money, and
//   what he says goes to it. The words come back to the button: a dictation puts them into the box, unsent.
// * A listener that offers `live` gets the recording while it is spoken (`src/live.ts`), and its words so far go to the button (`words`).
import { Aloud, Sentences } from "../src/aloud";
import { LiveTake } from "../src/live";
import { spokenText } from "../src/plain";
import { spokenAnswer } from "../src/spoken";
import { TalkHost, type TalkHolder } from "./talk";
import { Wanted } from "./wanted";
import { LISTENERS, VOICES } from "../src/families";
import type { ModelFamilies, ModelFamily } from "@waifucave/moss-plugin-sdk/model-families";
import type { HostPluginApi, HookInput, PointEntry } from "@waifucave/moss-plugin-sdk";

import { charge, problem } from "./reports";

export const PROVIDERS = "moss.voice.providers";
export const MODES = "moss.voice.modes";
/** The default voice a plugin gives the bot it brings. */
export const DEFAULTS = "moss.voice.defaults";
/** The stream to the player. */
export const SPEECH = "speech";
/** How long a provider's `ready` answer is kept. */
export const READY_TTL_MS = 60_000;

/** A bot's voice: the user's choice (`user`), or the default from the plugin that brings it (`bot`). `plugin`: the
 *  provider entry's plugin, when it was named. */
export interface BotVoice { provider: string; plugin?: string; /** Empty: the provider's own. */ voice: string; model?: string; from: "user" | "bot" }

/** MOSS's own bot, whose voice coding sessions answer in while the person chose none for them. */
const MOSS_BOT = "alpha";
/** Any voice of a provider that needs no setting up: its own choice. */
const OWN_VOICE = "default";

let api: HostPluginApi | undefined;
let count = 0;
/** Each session's last reply, as stored (the `message.out` observer), spoken at its turn's end. */
const lastReply = new Map<string, string>();
/** What stops each bot's provider stream now. */
const speaking = new Map<string, Set<AbortController>>();
/** Whose voice sounds now, as the player says: a bot's id or a coding session's. */
let sounding: readonly string[] = [];
/** The player's state: the utterances push-to-talk holds, and each bot's stop count (only goes up). */
const holds = new Set<string>();
const stops: Record<string, number> = {};
interface Readiness { ready: boolean; why?: string; /** All it waits for: the person's key, or another in place of the one the provider refused. */ needs?: "key" | "new-key"; /** What a listener writes down, when it says. */ languages?: string[] }
/** Each provider's last `ready` answer, by its plugin, its entry id and the language it was asked for. */
const readiness = new Map<string, { at: number } & Readiness>();
/** The player said it accepts speech. */
let playerReady: Promise<void> = Promise.resolve();
let readied: (() => void) | undefined;

const need = (): HostPluginApi => {
  if (api === undefined) throw new Error("MOSS Voice hasn't started");
  return api;
};
const reason = (err: unknown): string => (err instanceof Error ? err.message : String(err)).slice(0, 300);
const log = (line: string) => console.error(`voice: ${line}`);
const topOf = (id: string): string => id.split("/")[0]!;

/** The talk that is on, with a session (`talk.ts`). */
const talkHost = new TalkHost({
  api: () => need(), whom: (session) => whomOf({ session }), language: () => spokenLanguage(), wordsLanguage: () => wordsLanguage(), ofMain: (e, session) => ofMain(e, session), playing: () => playerReady,
  voice: async (whom) => ("bot" in whom ? voiceOf(whom.bot) : codeVoice()), log: (line) => log(line),
});
let offTalks: (() => void) | undefined;

export function start(given: HostPluginApi): void {
  api = given;
  talks.clear();
  // The talk button's recordings (its own part's streams).
  try {
    void Promise.resolve(given.streams.accept("talk", (stream, meta) => acceptTalk(stream, meta))).catch(() => undefined);
  } catch {
    /* no streams here (a test's fake) */
  }
  for (const stop of spokenTo.values()) stop();
  spokenTo.clear();
  for (const t of turns.values()) t.over();
  turns.clear();
  lastReply.clear();
  speaking.clear();
  sounding = [];
  holds.clear();
  for (const k of Object.keys(stops)) delete stops[k];
  readiness.clear();
  untold.clear();
  wanted.forget();
  botHold = undefined;
  beginnings.clear();
  playerReady = new Promise<void>((r) => { readied = r; });
  offTalks?.();
  offTalks = talkHost.start();
  // A background part that was there before this start asks for the state anew (`ready`).
  try {
    given.ui.send("fresh", {});
  } catch {
    /* no part to tell */
  }
}

const named = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

/** A bot's voice as chosen, whether or not the user turned the bot's voice off: the user's choice, else the default
 *  from the plugin that brings it. */
export async function voiceChoice(bot: string): Promise<BotVoice | undefined> {
  const a = need();
  const [provider, plugin, voice, model] = await Promise.all([
    a.settings.get<string>("provider", { bot }), a.settings.get<string>("providerPlugin", { bot }), a.settings.get<string>("voice", { bot }), a.settings.get<string>("model", { bot }),
  ]);
  const ownVoice = async (): Promise<boolean> => (await a.points.entries<{ ownVoice?: unknown }>(PROVIDERS).catch(() => [])).some((e) => e.entryId === provider && (named(plugin) === undefined || e.pluginId === plugin) && e.value.ownVoice === true);
  if (named(provider) !== undefined && (named(voice) !== undefined || (await ownVoice()))) {
    // A pick is tied to the plugin whose entry it named, recorded the first time it is read (a settings watch doesn't
    // say which bot changed): later, another plugin's entry of the same id never takes it over.
    let tied = named(plugin);
    if (tied === undefined) {
      const offering = (await a.points.entries(PROVIDERS).catch(() => [])).filter((e) => e.entryId === provider);
      if (offering.length === 1) {
        tied = offering[0]!.pluginId;
        await a.settings.set("providerPlugin", tied, { bot }).catch(() => undefined);
      }
    }
    return { provider: provider!, ...(tied !== undefined ? { plugin: tied } : {}), voice: named(voice) ?? "", ...(named(model) ? { model: model! } : {}), from: "user" };
  }
  // Only the bot's own plugin (its tree) speaks for its default.
  const own = (await a.points.entries<{ provider?: unknown; plugin?: unknown; voice?: unknown; model?: unknown }>(DEFAULTS).catch(() => [])).find((e) => topOf(e.pluginId) === topOf(bot));
  const v = own?.value;
  if (v === undefined || named(v.provider) === undefined || named(v.voice) === undefined) return undefined;
  return { provider: v.provider as string, ...(named(v.plugin) ? { plugin: v.plugin as string } : {}), voice: v.voice as string, ...(named(v.model) ? { model: v.model as string } : {}), from: "bot" };
}

/** Whether the user said "no voice" for this bot. */
export async function silent(bot: string): Promise<boolean> {
  return (await need().settings.get<boolean>("silent", { bot }).catch(() => false)) === true;
}

/** A bot's voice now, or undefined (text-only: none chosen, or the user turned it off for this bot). */
export async function voiceOf(bot: string): Promise<BotVoice | undefined> {
  return (await silent(bot)) ? undefined : voiceChoice(bot);
}

/** The provider entry a voice names: by its plugin when named, else the one entry with that id (two plugins' entries of
 *  the same id and no plugin named: none, so the text never goes to the wrong one). */
export async function providerOf(v: BotVoice): Promise<{ entry?: PointEntry<{ name?: string; speak?: unknown; ready?: unknown; models?: unknown }>; note?: string }> {
  const all = (await need().points.entries<{ name?: string; speak?: unknown; ready?: unknown; models?: unknown }>(PROVIDERS).catch(() => [])).filter((e) => e.entryId === v.provider && (v.plugin === undefined || e.pluginId === v.plugin));
  if (all.length === 1) return { entry: all[0]! };
  if (all.length === 0) return { note: "Its voice plugin isn't installed or is turned off." };
  return { note: `More than one plugin offers a voice provider "${v.provider}"; choose which in the bot's voice.` };
}

const readyKey = (e: PointEntry, language = ""): string => `${e.pluginId}\u0000${e.entryId}\u0000${language}`;

/** Whether a provider is set up (its key or sign-in in its own settings), by its optional `ready` handler; one without
 *  it says nothing, and is taken as set up. `language`: the one it would write down. `again`: a kept no is asked anew (Settings: he may just have added
 *  his key). */
export async function providerReady(entry: PointEntry<{ ready?: unknown }>, language?: string, again = false): Promise<Readiness> {
  // A provider that doesn't say: not set up, for a default (a bot's plugin may not spend the user's account on a guess).
  if (typeof entry.value.ready !== "string") return { ready: false, why: "it doesn't say whether you set it up, so a bot's default voice doesn't use it; choose the voice yourself to use it" };
  const kept = readiness.get(readyKey(entry, language));
  if (kept !== undefined && Date.now() - kept.at < READY_TTL_MS && (kept.ready || !again)) return kept;
  let got: Readiness;
  try {
    const r = (await need().points.call(PROVIDERS, entry, "ready", language !== undefined ? { language } : {})) as { ready?: unknown; why?: unknown; needs?: unknown; languages?: unknown } | undefined;
    got = r?.ready === false ? { ready: false, why: typeof r.why === "string" ? r.why.slice(0, 300) : "its provider isn't set up", ...(r.needs === "key" || r.needs === "new-key" ? { needs: r.needs } : {}) } : { ready: true };
    const languages = Array.isArray(r?.languages) ? r.languages.filter((l): l is string => typeof l === "string" && LANGUAGE.test(l)).slice(0, 200) : [];
    if (languages.length > 0) got.languages = languages;
  } catch (err) {
    got = { ready: false, why: reason(err) };
  }
  readiness.set(readyKey(entry, language), { at: Date.now(), ...got });
  return got;
}

/** The voice the user picked: the active entry of this plugin's modes point (one at a time, Settings' picker; MOSS
 *  Voice's own entry by default). Another plugin's: its entry (`reply` and `hear` are its own to offer). */
async function activeMode(): Promise<{ other: false } | { other: true; mode: PointEntry<{ reply?: unknown; hear?: unknown }> | undefined }> {
  const a = need();
  const active = await a.points.active(MODES).catch(() => undefined);
  if (active === undefined || active.pluginId === a.plugin.id) return { other: false };
  return { other: true, mode: (await a.points.entries<{ reply?: unknown; hear?: unknown }>(MODES).catch(() => [])).find((e) => e.pluginId === active.pluginId && e.entryId === active.entryId) };
}

/** The most a push-to-talk recording may hold: 60 s of 16 kHz 16-bit mono. */
export const TALK_MAX_BYTES = 60 * 16_000 * 2;
type Hearing = { ok: true; text: string } | { ok: false; note: string };

/** Whom the person speaks to: a bot, or a coding session (`code`; also before there is one, in the new session page). */
export type Whom = { bot: string } | { code: true };

/** Whom a button of this plugin's is for: a bot's own conversation, or a coding session. Undefined for anything else (a side thread, an agent's tab). */
export async function whomOf(args: unknown): Promise<Whom | undefined> {
  const p = args as { bot?: unknown; session?: unknown } | null;
  const bot = named(p?.bot);
  const session = named(p?.session);
  if (session === undefined) return bot === undefined ? { code: true } : { bot };
  const a = need();
  const view = await Promise.resolve(a.conversation?.get?.(session)).catch(() => undefined);
  if (view?.kind === "bot") return bot !== undefined ? { bot } : view.bot !== undefined ? { bot: view.bot } : undefined;
  const code = await Promise.resolve(a.sessions?.get?.(session)).catch(() => undefined);
  return code?.kind === "coding" ? { code: true } : undefined;
}

type Provider = PointEntry<{ name?: string; speak?: unknown; ready?: unknown; listen?: unknown; live?: unknown; about?: unknown; price?: unknown; fallback?: unknown }>;
/** A language as a listener or the person names it: `de`, `en-US`, `zh-Hant-TW`. */
/** The languages offered while who writes it down names none, and a language by its own name. */
const LANGUAGES = ["ar", "de", "en", "es", "fr", "it", "ja", "ko", "nl", "pl", "pt", "ru", "sv", "tr", "uk", "zh"];
function languageName(language: string): string {
  try {
    const name = new Intl.DisplayNames([language], { type: "language" }).of(language) ?? language;
    return name.charAt(0).toLocaleUpperCase(language) + name.slice(1);
  } catch {
    return language;
  }
}
const LANGUAGE = /^[A-Za-z]{2,3}(-[A-Za-z0-9]{1,8}){0,3}$/;
/** The language the person said he speaks; undefined: this environment's own. */
const spokenLanguage = async (): Promise<string | undefined> => named(await need().settings.get<string>("language").catch(() => undefined));
/** How a listener is named in the `listener` setting. */
const listenerId = (e: PointEntry): string => `${e.pluginId}#${e.entryId}`;

export interface Listener { id: string; name: string; ready: boolean; why?: string; needs?: "key" | "new-key"; /** The one the person picked. */ chosen?: true; unsaid?: true; languages?: string[]; about?: string; price?: string; /** It writes down what is said now. */ used?: true; entry: Provider }
/** One choice of a setting whose choices this plugin names (`SettingSchema`'s `choices`). */
interface Choice { value: string; title: string; detail?: string; help?: string; off?: string; needsKey?: string; now?: true; family?: ModelFamily["family"]; maker?: string; model?: string; providerName?: string }
/** What decides who writes down what is said: the providers that could, the one the person picked and the language he speaks. */
async function listening(): Promise<{ all: Provider[]; chosen: string | undefined; language: string | undefined }> {
  const a = need();
  const [all, chosen, language] = await Promise.all([a.points.entries<Provider["value"]>(PROVIDERS).catch(() => []), a.settings.get<string>("listener").catch(() => undefined), spokenLanguage()]);
  return { all: all.filter((e) => typeof e.value.listen === "string"), chosen, language };
}

/** One of them, asked whether it can now. One that doesn't say whether it is set up (`unsaid`) is used once he picked it, as a bot's voice is. */
async function listenerOf(entry: Provider, chosen: string | undefined, language: string | undefined, again = false): Promise<Listener> {
  const id = listenerId(entry);
  const { ready, why, needs, languages, ...rest } = typeof entry.value.ready === "string" ? { ...(await providerReady(entry, language, again)) } : { ready: id === chosen, unsaid: true as const, why: undefined, needs: undefined, languages: undefined };
  const said = (v: unknown, most: number): string => (typeof v === "string" ? v.replace(/\s+/g, " ").trim().slice(0, most) : "");
  const about = said(entry.value.about, 200), price = said(entry.value.price, 60);
  return { id, name: entry.value.name ?? entry.entryId, ready, ...(why !== undefined ? { why } : {}), ...(needs !== undefined ? { needs } : {}), ...(id === chosen ? { chosen: true as const } : {}), ...("unsaid" in rest ? { unsaid: true as const } : {}), ...(languages !== undefined ? { languages } : {}), ...(about !== "" ? { about } : {}), ...(price !== "" ? { price } : {}), entry };
}

/** Who writes down what is said to coding sessions, and to a bot whose own voice doesn't listen: the one the person picked, while it can; else the first that needs no setting up. Only these are asked
 *  anything: any other learns nothing of him before he picks it, not even through a check of his key. */
export async function listenerNow(): Promise<Listener | undefined> {
  await wanted.settle();
  const { all, chosen, language } = await listening();
  for (const entry of [...all.filter((e) => listenerId(e) === chosen), ...all.filter((e) => listenerId(e) !== chosen && e.value.fallback === true)]) {
    const l = await listenerOf(entry, chosen, language);
    if (l.ready) return { ...l, used: true };
  }
  return undefined;
}

/** What a choice says of the model it is, where the catalog has it. */
const modelWords = (families: ModelFamilies, id: string | undefined, providerName: string): Partial<Choice> => { const of = id === undefined ? undefined : families.of(id); return of === undefined ? {} : { ...of, providerName }; };

const wanted = new Wanted({
  chosen: async () => need().settings.get<string>("listener").catch(() => undefined),
  look: async (id) => {
    const { all, chosen, language } = await listening();
    const entry = all.find((e) => listenerId(e) === id);
    return entry === undefined ? undefined : listenerOf(entry, chosen, language, true);
  },
  pick: async (id) => { await need().settings.set("listener", id); },
});

/** The model one of MOSS's own providers writes it down with: the one the catalog has of it. Another plugin's entry may have the same id and a model of its own. */
const listensWith = (e: PointEntry): string | undefined => (topOf(e.pluginId) === "moss" ? LISTENERS.only(e.entryId) : undefined);

/** Every provider that could write down what is said, for Settings: each with whether it can now, the one used marked; first those that need
 *  no setting up, then by their models' families, and by name where the catalog doesn't say. */
export async function listeners(): Promise<Listener[]> {
  await wanted.settle();
  const { all, chosen, language } = await listening();
  const read = await Promise.all(all.map((e) => listenerOf(e, chosen, language, true)));
  const used = read.find((l) => l.ready && l.id === chosen) ?? read.find((l) => l.ready && l.entry.value.fallback === true);
  if (used !== undefined) used.used = true;
  const own = (l: Listener): number => (l.entry.value.fallback === true ? 0 : 1);
  return LISTENERS.order(read.sort((p, q) => p.name.localeCompare(q.name)), (l) => listensWith(l.entry)).sort((p, q) => own(p) - own(q));
}

/** Who writes down what is said to `bot`, or to a coding session without one: a bot's own voice where it listens, else the one the person picked for all (without a
 *  pick, the one that needs no setting up); or the voice another plugin brings. `note` says why nobody does. */
async function writerFor(bot: string | undefined): Promise<{ mode: PointEntry } | { entry: Provider } | { note: string }> {
  const picked = await activeMode();
  if (picked.other) return typeof picked.mode?.value.hear === "string" ? { mode: picked.mode } : { note: "The voice picked in Settings doesn't listen." };
  if (bot !== undefined && (await listensFor(bot))) return { entry: (await providerOf((await voiceOf(bot))!)).entry! };
  const used = await listenerNow();
  return used === undefined ? { note: "Nothing can write down what you say here. Settings, Voice says why." } : { entry: used.entry };
}

/** Whether what the person says to `whom` would be written down now. */
export async function hears(whom: Whom): Promise<boolean> {
  const picked = await activeMode();
  if (picked.other) return typeof picked.mode?.value.hear === "string";
  return ("bot" in whom && (await listensFor(whom.bot))) || (await listenerNow()) !== undefined;
}

/** Why nobody writes down what is said, in one sentence of its own: the one the person picked can't, or this environment's own can't, or he
 *  hasn't picked any. */
async function deafWhy(): Promise<string> {
  if ((await activeMode()).other) return "The voice picked in Settings doesn't listen.";
  const chosen = await need().settings.get<string>("listener").catch(() => undefined);
  // Only the one the sentence is about is asked: each other would have to start for it.
  const { all, language } = await listening();
  const entry = all.find((e) => listenerId(e) === chosen) ?? all.find((e) => e.value.fallback === true);
  const by = entry === undefined ? undefined : await listenerOf(entry, chosen, language, true);
  if (by === undefined) return all.length > 0 ? "Pick who writes down what you say." : "Nothing here can write down what you say.";
  return `${by.name} can't write it down: ${by.why ?? "it isn't set up"}.`;
}

/** Whether the bot's own voice would hear push-to-talk now: the voice picked hears (another plugin's mode offers `hear`), or
 *  MOSS Voice's own: the bot has a voice (not turned off) whose provider listens, and a default's provider is set up. */
export async function listensFor(bot: string): Promise<boolean> {
  const picked = await activeMode();
  if (picked.other) return typeof picked.mode?.value.hear === "string";
  const v = await voiceOf(bot);
  if (v === undefined) return false;
  const found = await providerOf(v);
  if (found.entry === undefined || typeof (found.entry.value as { listen?: unknown }).listen !== "string") return false;
  return v.from === "user" || (await providerReady(found.entry)).ready;
}

/** What the user said with push-to-talk, as words: the voice picked writes it down (another plugin's `hear`, or the provider's `listen`: the bot's, or the one for
 *  coding sessions), in the language he said he speaks. Its answer is `{ text }`, or `{ note }`: why not, in a sentence of its own that he is shown. */
export async function transcribe(o: { bot?: string; session?: string; audio: Uint8Array }, writer: Awaited<ReturnType<typeof writerFor>> | Promise<Awaited<ReturnType<typeof writerFor>>> = writerFor(o.bot)): Promise<Hearing> {
  const a = need();
  if (o.audio.length === 0) {
    void Promise.resolve(writer).catch(() => undefined);
    return { ok: false, note: "Nothing was heard." };
  }
  const by = await writer;
  if ("note" in by) return { ok: false, note: by.note };
  const language = await spokenLanguage();
  const args = { audio: o.audio, format: "pcm16-16k", ...(language !== undefined ? { language } : {}) };
  const r = (await ("mode" in by ? a.points.call(MODES, by.mode, "hear", { ...(o.bot !== undefined ? { bot: o.bot } : {}), ...args }, { timeoutMs: LISTEN_MS })
    : a.points.call(PROVIDERS, by.entry, "listen", args, { timeoutMs: LISTEN_MS }))) as { text?: unknown; note?: unknown; costUsd?: unknown } | undefined;
  if (typeof r?.text === "string") {
    charge(a, o, r.costUsd);
    return { ok: true, text: r.text };
  }
  const note = typeof r?.note === "string" ? r.note.replace(/\s+/g, " ").trim().slice(0, 300) : "";
  return { ok: false, note: note !== "" ? note : "The voice heard nothing." };
}

/** How long a provider may take to list its voices, while the person looks at the choice. */
const VOICES_MS = 15_000;
/** The longest a voice may take to write a recording down: a Mac fetches a language from Apple at the first words in it, and Fish Audio may be busy. */
const LISTEN_MS = 180_000;
/** How long `heard` waits before it answers that it is still being written down: the window's own calls end after half a minute. */
let answerWithin = 8_000;
/** How long a listener may take over a piece of a recording still being spoken. */
const LIVE_MS = 10_000;
/** Test seam (undefined: the usual 8 s). */
export function setAnswerWithin(ms: number | undefined): void {
  answerWithin = ms ?? 8_000;
}

/** Push-to-talk's recordings from this plugin's own talk button, by utterance: what each was heard as, once its stream
 *  ended (the button asks `heard` for it). */
const talks = new Map<string, Promise<Hearing>>();

/** A recording from the talk button (`streams.accept("talk")`, meta `{ bot?, session?, utterance }`, `whomOf`): the player holds while it
 *  lasts; its bytes, at most TALK_MAX_BYTES, are written down when it ends. */
function acceptTalk(stream: ReadableStream<Uint8Array>, meta: Record<string, unknown>): void {
  const utterance = typeof meta.utterance === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(meta.utterance) ? meta.utterance : undefined;
  if (utterance === undefined) {
    void stream.cancel("a recording names its utterance").catch(() => undefined);
    return;
  }
  hold(utterance, true);
  beginnings.get(utterance)?.();
  // A whole dictation: nothing is recorded here (its phrases are streams of their own), the player only holds until it ends.
  if (meta.dictating === true) {
    void (async () => {
      const reader = stream.getReader();
      while (!(await reader.read()).done);
    })().catch(() => undefined).finally(() => hold(utterance, false));
    return;
  }
  const whom = whomOf(meta);
  const done = (async (): Promise<Hearing> => {
    const target = { ...(typeof meta.session === "string" ? { session: meta.session } : {}), ...(typeof meta.bot === "string" ? { bot: meta.bot } : {}) };
    const parts: Uint8Array[] = [];
    let size = 0;
    const writer = whom.then((to) => (to === undefined ? { note: "MOSS Voice doesn't listen here." } : writerFor("bot" in to ? to.bot : undefined)));
    // A listener that takes it live gets it from the first word on, once it is known who listens.
    let live: LiveTake | undefined;
    let over = false;
    const started = writer.then(async (by) => {
      if (!("entry" in by) || typeof by.entry.value.live !== "string") return;
      const language = await spokenLanguage();
      if (over) return;
      live = new LiveTake({
        call: async (piece) => {
          const a = need();
          const result = await a.points.call(PROVIDERS, by.entry, "live", { take: utterance, format: "pcm16-16k", ...(language !== undefined ? { language } : {}), ...piece }, { timeoutMs: piece.end === true ? LISTEN_MS : LIVE_MS }) as { text?: unknown; costUsd?: unknown } | undefined;
          if (piece.end && typeof result?.text === "string") charge(a, target, result.costUsd);
          return result;
        },
        said: (text) => sendWords(utterance, text),
        failed: (why) => log(`${by.entry.pluginId} stopped taking a recording live (${reason(why)}); it gets it whole`),
      });
      for (const p of parts) live.push(p);
    }).catch(() => undefined);
    const reader = stream.getReader();
    try {
      for (;;) {
        const { done: end, value } = await reader.read();
        if (end) break;
        size += value.length;
        if (size > TALK_MAX_BYTES) {
          void reader.cancel("too long").catch(() => undefined);
          over = true;
          live?.drop();
          return { ok: false, note: "That was longer than a minute; hold to talk for less." };
        }
        parts.push(value);
        live?.push(value);
      }
    } catch (err) {
      over = true;
      live?.drop();
      return { ok: false, note: `The recording stopped: ${reason(err)}` };
    } finally {
      hold(utterance, false);
    }
    const audio = new Uint8Array(size);
    let at = 0;
    for (const p of parts) {
      audio.set(p, at);
      at += p.length;
    }
    try {
      const to = await whom;
      await started;
      const said = size > 0 ? await live?.end() : (live?.drop(), undefined);
      if (said !== undefined) return { ok: true, text: said };
      return await transcribe({ ...target, ...(to !== undefined && "bot" in to ? { bot: to.bot } : {}), audio }, writer);
    } catch (err) {
      return { ok: false, note: `The voice couldn't write it down: ${reason(err)}` };
    }
  })();
  talks.set(utterance, done);
  // Forgotten a while after it is answered, or if nobody asks.
  void done.then(() => setTimeout(() => { if (talks.get(utterance) === done) talks.delete(utterance); }, 60_000));
}

/** `none`: there is no voice to speak with, which is no trouble. */
type Said = { speaking: true } | { speaking: false; note: string; none?: true };

/** Why each session's last answer couldn't be said aloud, as the person was told. */
const untold = new Map<string, string>();
/** Tells the person, once for each reason until it spoke again. */
function unsaid(session: string, why: string): void {
  if (untold.get(session) === why) return;
  if (api) problem(api, session, why);
  untold.set(session, why);
  try {
    api?.ui.send("unsaid", { session, why });
  } catch {
    /* no part to tell */
  }
}

/** Opens the stream to the player; once more after it says it accepts speech, when its frame was still loading. */
async function openSpeech(meta: Record<string, unknown>, signal: AbortSignal): Promise<WritableStream<Uint8Array>> {
  const a = need();
  try {
    return await a.streams.open(SPEECH, { meta, signal });
  } catch {
    await Promise.race([playerReady, new Promise((r) => setTimeout(r, 10_000))]);
    return await a.streams.open(SPEECH, { meta, signal });
  }
}

/** MOSS's own voice, where it speaks now. */
async function mossVoice(): Promise<BotVoice | undefined> {
  const moss = await voiceOf(MOSS_BOT);
  const entry = moss === undefined ? undefined : (await providerOf(moss)).entry;
  return moss !== undefined && entry !== undefined && (typeof entry.value.ready !== "string" || (await providerReady(entry)).ready) ? moss : undefined;
}

/** The voice coding sessions answer in: the person's choice of a provider that has a voice of its own (`speaker`), else MOSS's own voice where that speaks now,
 *  else the first provider that needs no setting up. */
export async function codeVoice(): Promise<BotVoice | undefined> {
  const a = need();
  const own = (await a.points.entries<Provider["value"]>(PROVIDERS).catch(() => [])).filter((e) => e.value.fallback === true && e.value.speak !== undefined);
  const as = (e: PointEntry): BotVoice => ({ provider: e.entryId, plugin: e.pluginId, voice: OWN_VOICE, from: "user" });
  const chosen = await a.settings.get<string>("speaker").catch(() => undefined);
  const picked = own.find((e) => listenerId(e) === chosen);
  if (picked !== undefined) return as(picked);
  const moss = await mossVoice();
  if (moss !== undefined) return moss;
  for (const e of own) if ((await providerReady(e)).ready) return as(e);
  return undefined;
}

/** The coding sessions whose turn the person began by talking, each with what ends the wait for its answer. */
const spokenTo = new Map<string, () => void>();

/** What an answer's own words are among: the language the person speaks, as he said it, else this environment's. */
const wordsLanguage = async (): Promise<string> => (await spokenLanguage()) ?? Intl.DateTimeFormat().resolvedOptions().locale;
/** Whether this event of a session is its main thread's, and not a sub-agent's. */
const ofMain = (e: Record<string, unknown>, session: string): boolean => typeof e.threadId !== "string" || e.threadId === "main" || e.threadId === session;

/** The voice that says a turn of `bot`'s (or of a coding session, `code`) while it is written; `stop` ends all of it, what waits its turn too. */
function aloud(o: { bot: string; session: string; code?: true; language: string }): { answer: Aloud; stop(): void } {
  const turn = new AbortController();
  const answer = new Aloud({
    language: o.language, ...(o.code === true ? { remarks: true } : {}),
    open: (next) => {
      const text = new Sentences();
      void (async () => {
        const voice = o.code === true ? await codeVoice() : undefined;
        const said = await say({ bot: o.bot, session: o.session, text, asked: false, next, signal: turn.signal, ...(o.code === true ? { code: true as const } : {}), ...(voice !== undefined ? { voice } : {}) });
        if (said.speaking) return;
        log(`${o.bot}'s answer wasn't spoken: ${said.note}`);
      })().catch((err: unknown) => log(`${o.bot}'s answer wasn't spoken: ${reason(err)}`));
      return text;
    },
  });
  return { answer, stop: () => { answer.end(false); turn.abort(); stopBot(o.bot); } };
}

/** The person is about to talk to this session: its answer to that is said aloud, once, while it is written. It is read from the session's own record, the same
 *  for every coding agent. A turn he stops says nothing more. */
export async function talkedTo(session: string): Promise<void> {
  const a = need();
  if (a.sessions === undefined) return;
  // What it still says of the turn before goes.
  spokenTo.get(session)?.();
  const [last, speaks, other, language] = await Promise.all([
    a.sessions.history(session, { limit: 1 }).then((p) => p.events.at(-1)?.seq, () => undefined), a.settings.get<boolean>("speakReplies").catch(() => true), activeMode().then((m) => m.other), wordsLanguage(),
  ]);
  if (speaks === false) return;
  let said = false, begun = false, whole = "";
  const { answer, stop } = aloud({ bot: session, session, code: true, language });
  const off = a.sessions.follow(session, (e) => {
    if (e.type === "follow_ended") return done();
    if (!ofMain(e, session)) return;
    if (e.type === "user_message") {
      // Someone wrote before what he said was sent, or right after: the answer is to that, then.
      if (said && begun) return done();
      said = true;
      return;
    }
    if (!said) return;
    if (e.type === "turn_started") begun = true;
    if (e.type !== "turn_completed" && e.type !== "agent_error") {
      if (!begun) return;
      if (!other) answer.hear(e);
      else if (e.type === "assistant_message" && typeof e.text === "string" && e.text.trim() !== "") whole = e.text;
      return;
    }
    // The turn his words cut short ends before theirs begins.
    if (e.type === "turn_completed" && e.stopReason === "aborted" && !begun) return;
    const answered = e.type === "turn_completed" && e.stopReason === "end_turn";
    if (e.type === "turn_completed" && e.stopReason === "aborted") stop();
    done(answered);
    // A voice another plugin brings is handed the whole answer, once.
    if (answered && other && whole !== "") void say({ bot: session, session, text: spokenAnswer(whole, language), asked: false, code: true }).catch((err: unknown) => log(`${session}'s answer wasn't spoken: ${reason(err)}`));
  }, typeof last === "number" ? { since: last } : {});
  let over = false;
  function done(answered = false): void {
    if (over) return;
    over = true;
    answer.end(answered);
    if (spokenTo.get(session) === drop) spokenTo.delete(session);
    // Not from inside its own call: a follow may answer before it returns.
    queueMicrotask(() => off());
  }
  function drop(): void { stop(); done(); }
  spokenTo.set(session, drop);
}

const cannot = (err: unknown): string => `Its voice couldn't speak this reply: ${reason(err)}`;

/** Says `text` in `bot`'s voice: through the voice mode the user picked, or the provider's audio to the player. `Sentences`: a text that is still being written,
 *  each piece of it asked for as soon as the one before is made. `next`: it waits for what this bot says now. */
export async function say(o: { bot: string; session: string; text: string | Sentences; asked: boolean; next?: boolean; signal?: AbortSignal; code?: true; voice?: BotVoice }): Promise<Said> {
  const result = await speakReply(o).catch((err: unknown): Said => ({ speaking: false, note: cannot(err) }));
  if (!result.speaking && !result.none && !o.signal?.aborted) unsaid(o.session, result.note);
  return result;
}

function spoken(session: string): void {
  untold.delete(session);
  // Clear a notice from before this host started, too.
  if (api) problem(api, session);
}

async function speakReply(o: Parameters<typeof say>[0]): Promise<Said> {
  const a = need();
  if (talkHost.session !== undefined) return { speaking: false, none: true, note: "You are in a talk." };
  const picked = await activeMode();
  if (picked.other) {
    if (typeof picked.mode?.value.reply !== "string") return { speaking: false, note: "The voice picked in Settings doesn't speak replies through MOSS Voice." };
    let text = typeof o.text === "string" ? o.text : "";
    if (typeof o.text !== "string") for await (const t of o.text) text += `${text === "" ? "" : " "}${t}`;
    const reply = await a.points.call(MODES, picked.mode, "reply", { ...(o.code === true ? {} : { bot: o.bot }), session: o.session, text, asked: o.asked }) as { costUsd?: unknown; note?: unknown } | undefined;
    if (typeof reply?.note === "string") return { speaking: false, note: reply.note };
    charge(a, o, reply?.costUsd);
    spoken(o.session);
    return { speaking: true };
  }
  const voice = o.code === true ? o.voice : await voiceOf(o.bot);
  if (voice === undefined) return { speaking: false, none: true, note: o.code === true ? "Nothing speaks here. Settings, Voice says why." : "This bot has no voice. Choose one in its settings to hear its replies." };
  const found = await providerOf(voice);
  const provider = found.entry;
  if (provider === undefined) return { speaking: false, note: `${found.note ?? "Its voice plugin isn't installed or is turned off."} This reply can't be spoken.` };
  if (provider.value.speak === undefined) return { speaking: false, note: `${provider.value.name ?? voice.provider} only listens. Choose another voice for this bot.` };
  // A default voice speaks only with a provider the user set up.
  if (voice.from === "bot") {
    const r = await providerReady(provider);
    if (!r.ready) return { speaking: false, none: true, note: `${provider.value.name ?? voice.provider} isn't set up: ${r.why ?? ""}` };
  }
  const abort = new AbortController();
  if (o.signal?.aborted === true) return { speaking: true };
  o.signal?.addEventListener("abort", () => abort.abort(), { once: true });
  const mine = speaking.get(o.bot) ?? new Set<AbortController>();
  speaking.set(o.bot, mine);
  mine.add(abort);
  const utterance = `cv_${Date.now().toString(36)}_${(++count).toString(36)}`;
  try {
    const soundOf = async (text: string) => (await a.points.stream(PROVIDERS, provider, "speak", { text, ...(voice.voice !== "" ? { voice: voice.voice } : {}), ...(voice.model === undefined ? {} : { model: voice.model }), format: "pcm16-24k" }, { signal: abort.signal })).getReader();
    const texts = typeof o.text === "string" ? undefined : o.text[Symbol.asyncIterator]();
    const first = typeof o.text === "string" ? o.text : (await texts!.next()).value as string | undefined;
    if (first === undefined) { mine.delete(abort); return { speaking: true }; }
    let reader = await soundOf(first);
    const out = await openSpeech({ bot: o.bot, session: o.session, utterance, asked: o.asked, ...(texts !== undefined ? { written: true } : {}), ...(o.next === true ? { next: true } : {}) }, abort.signal);
    // The provider's bytes to the player as they come; the player's own pace holds the provider back (back-pressure).
    const writer = out.getWriter();
    abort.signal.addEventListener("abort", () => {
      void reader.cancel("stopped").catch(() => undefined);
      void writer.abort("stopped").catch(() => undefined);
    }, { once: true });
    void (async () => {
      let bytes = 0;
      /** Whose turn it is: the provider's or the player's. */
      let from: "voice" | "player" = "voice";
      try {
        for (;;) {
          from = "voice";
          const { done, value } = await reader.read();
          if (abort.signal.aborted) break;
          if (done) {
            const more = await texts?.next();
            if (more === undefined || more.done === true || abort.signal.aborted) break;
            reader = await soundOf(more.value);
            continue;
          }
          // A speak stream carries PCM only. Count the use once, even if the person stops playback.
          if (bytes === 0 && value.length > 0) charge(a, o, undefined);
          bytes += value.length;
          from = "player";
          await writer.write(value);
        }
        from = "player";
        if (!abort.signal.aborted) await writer.close();
        if (!abort.signal.aborted) {
          if (bytes > 0) spoken(o.session);
          else unsaid(o.session, "The voice returned no audio.");
        }
        log(`${o.bot}'s ${o.asked ? "asked " : ""}reply spoken by ${voice.provider} (${bytes} bytes)`);
      } catch (err) {
        if (!abort.signal.aborted) {
          log(`${o.bot}'s reply wasn't spoken whole: ${reason(err)}`);
          // Not where the player let go of it: the person hears another reply, or stopped this one.
          if (from === "voice") unsaid(o.session, cannot(err));
        }
        void writer.abort(reason(err)).catch(() => undefined);
        void reader.cancel(reason(err)).catch(() => undefined);
      } finally {
        mine.delete(abort);
      }
    })();
    return { speaking: true };
  } catch (err) {
    mine.delete(abort);
    if (abort.signal.aborted) return { speaking: true };
    abort.abort();
    return { speaking: false, note: cannot(err) };
  }
}

/** The bots' turns that are said while they are written, by their session, each until its end is told; `own`: whether MOSS Voice itself says it. */
const turns = new Map<string, { bot: string; own: Promise<boolean>; over(): void; /** The person stopped the voice: nothing more of this turn is said. */ hush(): void }>();

/** A bot's turn begins: it is followed from its first word, and said in the bot's voice where it has one and "Speak replies" is on. */
function follow(bot: string, session: string): void {
  const a = need();
  if (typeof a.conversation?.follow !== "function") return;
  turns.get(session)?.over();
  let voiced: ReturnType<typeof aloud> | undefined;
  // What comes while the settings are read waits for them.
  const early: Record<string, unknown>[] = [];
  let ended = false;
  const over = (): void => {
    if (ended) return;
    ended = true;
    voiced?.answer.end(false);
    queueMicrotask(() => off());
  };
  const hear = (e: Record<string, unknown>): void => {
    if (ended) return;
    if (e.type === "follow_ended") return over();
    if (e.type === "turn_completed" || e.type === "agent_error") {
      if (e.stopReason === "aborted") voiced!.stop();
      voiced!.answer.end(e.stopReason === "end_turn");
      return over();
    }
    voiced!.answer.hear(e);
  };
  const off = a.conversation.follow(session, (e) => { if (ofMain(e, session) || e.type === "follow_ended") { if (voiced === undefined) early.push(e); else hear(e); } });
  const own = (async () => {
    const [speaks, other, voice, language] = await Promise.all([a.settings.get<boolean>("speakReplies").catch(() => true), activeMode().then((m) => m.other), voiceOf(bot), wordsLanguage()]);
    if (speaks === false || other || voice === undefined) { over(); return false; }
    if (ended) return true;
    voiced = aloud({ bot, session, language });
    for (const e of early.splice(0)) hear(e);
    return true;
  })().catch(() => { over(); return false; });
  turns.set(session, { bot, own, over, hush: () => { if (!ended) voiced?.stop(); over(); } });
}

/** The bots' replies (`hooks` entry `replies`, observe only): a turn is said while it is written (`follow`); where it isn't, the stored reply at the turn's end. */
export async function replies(input: HookInput): Promise<void> {
  const bot = input.bot;
  if (input.session.kind !== "bot" || bot === undefined) return;
  // A talk says what its session answers itself.
  if (input.event === "turn.start") return talkHost.session === input.session.id ? undefined : follow(bot, input.session.id);
  if (input.event === "message.out") {
    if (typeof input.text === "string" && input.text.trim() !== "") lastReply.set(input.session.id, input.text);
    return;
  }
  if (input.event !== "turn.end") return;
  const turn = turns.get(input.session.id);
  turns.delete(input.session.id);
  if (await turn?.own) return void lastReply.delete(input.session.id);
  // The stored reply's observer is never awaited: it may still be on its way.
  let text = lastReply.get(input.session.id);
  if (text === undefined && input.outcome === "completed") {
    await new Promise((r) => setTimeout(r, 100));
    text = lastReply.get(input.session.id) ?? input.text;
  }
  lastReply.delete(input.session.id);
  if (input.outcome !== "completed" || text === undefined || text.trim() === "") return;
  const a = need();
  if ((await a.settings.get<boolean>("speakReplies").catch(() => true)) === false) return;
  const said = await say({ bot, session: input.session.id, text: await words(text), asked: false }).catch((err: unknown) => ({ speaking: false as const, note: reason(err) }));
  if (said.speaking) return;
  log(`${bot}'s reply wasn't spoken: ${said.note}`);
}

/** A whole reply as it is said; another plugin's voice is handed it as it stands. */
async function words(text: string): Promise<string> {
  return (await activeMode()).other ? text : spokenAnswer(text, await wordsLanguage()) || text;
}

/** Tells the button the words so far of what is being said into it. */
function sendWords(utterance: string, text: string): void {
  try {
    api?.ui.send("words", { utterance, text: text.slice(-2_000) });
  } catch {
    /* no part to tell */
  }
}

/** Tells the player the utterances push-to-talk holds now (the whole state, `ui.send`). */
function sendHolds(): void {
  try {
    api?.ui.send("holds", { utterances: [...holds] });
  } catch {
    /* no part to tell */
  }
}

function hold(utterance: string, on: boolean): void {
  if (on) holds.add(utterance);
  else if (!holds.delete(utterance)) return;
  sendHolds();
}

/** The person's stop on a bot or a coding session: what it says ends, and nothing more of the answer that is still being written is said. */
function hush(who: string): void {
  const before = stops[who] ?? 0;
  for (const t of turns.values()) if (t.bot === who) t.hush();
  spokenTo.get(who)?.();
  if ((stops[who] ?? 0) === before) stopBot(who);
}

/** Stops what `bot` says now: its provider streams, and the player (the stage's chip). */
function stopBot(bot: string): void {
  for (const c of speaking.get(bot) ?? []) c.abort();
  speaking.delete(bot);
  stops[bot] = (stops[bot] ?? 0) + 1;
  try {
    api?.ui.send("stops", { ...stops });
  } catch {
    /* no part to tell */
  }
}

/** Its command `push-to-talk`, Ctrl+Shift+Space held anywhere in the window (a held key binding, run only from its key:
 *  `{ key: "down" }` on the press, `{ key: "up" }` on the user's release, `{ key: "cancel" }` for a hold that ended with
 *  none): passed on to its talk buttons (`talk-down`, `talk-up`, `talk-cancel`), which hold to talk exactly as when the
 *  button is held, and drop the recording on a cancel as on a lost pointer. A hold that names its `bot` (MOSS's own microphone and key) is for that bot
 *  alone: no button of a coding session ever hears of it, the background part records it (`holdForBot`). */
export function pushToTalk(args: unknown): { ok: boolean } | Promise<BotHoldAnswer> {
  const { key, bot } = (args ?? {}) as { key?: unknown; bot?: unknown };
  if (key !== "down" && key !== "up" && key !== "cancel") return { ok: false };
  if (bot !== undefined) return typeof bot === "string" && bot !== "" ? holdForBot(key, bot) : { ok: false };
  try {
    api?.ui.send(`talk-${key}`, {});
  } catch {
    /* no part to tell */
  }
  return { ok: true };
}

/** What a hold for a bot answers: `why` it came to nothing, in a sentence he is shown; on its release the words (`text`), which MOSS sends as his message, or
 *  `waiting` while they are still being written down, or while the system still asks him for the microphone (`why` says so): MOSS asks again, with the same key.
 *  `settings`: where he can change it: the system lets MOSS have no microphone (`microphone`), or nobody writes it down (`voice`: MOSS's own Voice page). */
export type BotHoldAnswer = { ok: true; text?: string; waiting?: true; why?: string } | { ok: false; why?: string; settings?: "microphone" | "voice" };
/** The hold that is on, or whose words are being written down: one at a time. `begun`: why it can't be recorded, once that is known;
 *  `mic`: the microphone opened (`open`: while he held), or why it didn't; `words`: what it was heard as, once he let go; `over`: thrown away. */
let botHold: { id: string; bot: string; begun: Promise<{ why: string; settings?: "voice" } | undefined>; mic: Promise<{ why?: string; denied?: true }>; heardOfMic(m: { why?: string; denied?: true }): void; open?: true; told?: true; words?: Promise<BotHoldAnswer>; over: boolean } | undefined;
let holdSeq = 0;
/** Who waits for a hold's recording to begin, by its id. */
const beginnings = new Map<string, () => void>();
/** How long the background part has to begin a recording. */
let beginWithin = 4_000;
/** Test seam (undefined: the usual 4 s). */
export function setBeginWithin(ms: number | undefined): void {
  beginWithin = ms ?? 4_000;
}
const tellHold = (key: "down" | "up" | "cancel", hold: { id: string; bot: string }): void => {
  try {
    need().ui.send(`bot-${key}`, { id: hold.id, bot: hold.bot });
  } catch {
    /* no part to tell */
  }
};

/** The words of a hold he let go of, or why there are none. */
async function wordsOf(hold: NonNullable<typeof botHold>): Promise<BotHoldAnswer> {
  const not = await hold.begun;
  if (not !== undefined) return { ok: false, ...not };
  const held = hold.open === true;
  tellHold("up", hold);
  if (!held) return afterAsking(hold);
  for (;;) {
    const got = await ui.heard({ utterance: hold.id });
    if ("waiting" in got) continue;
    if ("note" in got) return { ok: false, why: got.note };
    const text = spokenText(got.text);
    return text === "" ? { ok: false, why: "Nothing was heard. Hold to talk again." } : { ok: true, text };
  }
}

/** He let go before the microphone was open, most likely to answer the system's question about it: nothing was recorded, and once it is open he is told to hold
 *  again. */
async function afterAsking(hold: NonNullable<typeof botHold>): Promise<BotHoldAnswer> {
  const { why, denied } = await hold.mic;
  return { ok: false, why: why ?? "The microphone is ready now. Hold to talk.", ...(denied ? { settings: "microphone" as const } : {}) };
}

/** `answer`, or `late` when it takes longer than a call may. */
const inTime = (answer: Promise<BotHoldAnswer>, late: BotHoldAnswer, ms = answerWithin): Promise<BotHoldAnswer> => Promise.race([answer, new Promise<BotHoldAnswer>((done) => setTimeout(() => done(late), ms))]);
/** A microphone that isn't open this long after he let go is one the system asks him about. */
const ASKED_MS = 500;

async function holdForBot(key: "down" | "up" | "cancel", bot: string): Promise<BotHoldAnswer> {
  if (key === "down") {
    if (botHold !== undefined && botHold.words === undefined) { botHold.over = true; tellHold("cancel", botHold); }
    let heardOfMic!: (m: { why?: string; denied?: true }) => void;
    const mic = new Promise<{ why?: string; denied?: true }>((r) => { heardOfMic = r; });
    const mine: NonNullable<typeof botHold> = { id: `hold-${Date.now().toString(36)}-${++holdSeq}`, bot, over: false, begun: Promise.resolve(undefined), mic, heardOfMic };
    botHold = mine;
    mine.begun = (async () => {
      const by = await writerFor(bot);
      if ("note" in by) return { why: await deafWhy(), settings: "voice" as const };
      if (mine.over) return { why: "Stopped. Hold to talk again." };
      const begins = new Promise<boolean>((done) => { beginnings.set(mine.id, () => done(true)); setTimeout(() => done(false), beginWithin); });
      tellHold("down", mine);
      const began = await begins;
      beginnings.delete(mine.id);
      if (!began) tellHold("cancel", mine);
      return began ? undefined : { why: "Nothing can record here right now. Try again in a moment." };
    })().catch((err: unknown) => ({ why: `That didn't work: ${reason(err)}` }));
    return inTime(mine.begun.then((not): BotHoldAnswer => (not === undefined ? { ok: true } : { ok: false, ...not })), { ok: true });
  }
  const mine = botHold;
  if (mine === undefined || mine.bot !== bot || mine.over) return { ok: false };
  if (key === "cancel" && (mine.open === true || (await inTime(mine.begun.then((not): BotHoldAnswer => ({ ok: not === undefined })), { ok: false })).ok === false)) {
    if (botHold === mine) botHold = undefined;
    mine.over = true;
    tellHold("cancel", mine);
    talks.delete(mine.id);
    return { ok: true };
  }
  // The window that asks for the microphone takes the focus, which cancels the hold: that isn't his giving up.
  if (key === "cancel" && mine.words === undefined) tellHold("cancel", mine);
  mine.words ??= key === "cancel" ? afterAsking(mine) : wordsOf(mine);
  const answer = mine.open === true ? await inTime(mine.words, { ok: true, waiting: true })
    : await inTime(mine.words, { ok: true, waiting: true, why: "Allow the microphone, then hold to talk." }, mine.told === true ? undefined : ASKED_MS);
  mine.told = true;
  if (!("waiting" in answer) && botHold === mine) botHold = undefined;
  return answer;
}

/** The plugin's ui table (`host.call`): the speak button's `speak`, the chip's `stop`, and a bot's voice for its
 *  parts (`voiceOf`, `forget`): a page reads and changes only its plugin's plain settings, a bot's value is the host
 *  half's. */
export const ui = {
  /** Whether what is said with the button would be written down now: in a bot's own conversation, in a coding session, or in the new session page (neither
   *  `bot` nor `session`). Where nobody does, why: the button stands there dimmed and says it. False: no button (a side thread, an agent's tab). */
  async listens(args: unknown): Promise<boolean | { why: string }> {
    const whom = await whomOf(args).catch(() => undefined);
    if (whom === undefined) return false;
    if (await hears(whom).catch(() => false)) return true;
    return { why: await deafWhy().catch(() => "Nothing here can write down what you say.") };
  },
  /** Who writes down what is said, for Settings, Voice: each provider that could, the one used now, why another can't, the languages it lists
   *  and its own sentence about itself. */
  async listeners(): Promise<Omit<Listener, "entry">[]> {
    return (await listeners()).map(({ entry: _, ...l }) => l);
  },
  /** The person pressed one that waits for his key alone (`id`), and goes to give it: it becomes his pick once it is there. */
  async pickWithKey(args: unknown): Promise<{ ok: boolean }> {
    return { ok: await wanted.want((args as { id?: unknown } | null)?.id) };
  },
  /** The choices of the `listener` setting, for wherever the settings list is shown (MOSS's Settings, the phones, the chat): the same providers. */
  async listenerChoices(): Promise<Choice[]> {
    return (await listeners()).map((l) => ({
      value: l.id, title: l.name, ...(l.price !== undefined ? { detail: l.price } : {}), ...(l.about !== undefined ? { help: l.about } : {}),
      ...(!l.ready && l.unsaid !== true ? { off: l.why ?? "it can't write down what you say now", ...(l.needs !== undefined ? { needsKey: l.entry.pluginId } : {}) } : {}), ...(l.used === true ? { now: true as const } : {}),
      ...modelWords(LISTENERS, listensWith(l.entry), l.name),
    }));
  },
  /** The choices of the `language` setting: this environment's own, then the ones who writes it down says it can, else the usual ones; and the one he has. */
  async languageChoices(): Promise<Choice[]> {
    const [used, has] = await Promise.all([listenerNow(), need().settings.get<string>("language").catch(() => undefined)]);
    const now = typeof has === "string" ? has : "";
    return [
      { value: "", title: "This environment's", ...(now === "" ? { now: true as const } : {}) },
      ...[...new Set([...(used?.languages ?? LANGUAGES), ...(now !== "" ? [now] : [])])].map((l) => ({ value: l, title: languageName(l) })),
    ];
  },
  /** The choices of a bot's `provider` setting: each that speaks. None is asked anything: its own `ready` counts once the bot speaks with it. */
  async providerChoices(): Promise<Choice[]> {
    const all = (await need().points.entries<Provider["value"]>(PROVIDERS).catch(() => [])).filter((e) => e.value.speak !== undefined);
    // Two plugins' entries of one id can't be told apart by it.
    return all.filter((e) => all.filter((x) => x.entryId === e.entryId).length === 1).map((e) => ({ value: e.entryId, title: e.value.name ?? e.entryId }));
  },
  /** The choices of a bot's `voice` setting: what the provider it speaks with lists, and the one it has though it isn't listed. Another can be typed where the
   *  provider has more than it lists, or can't say now. */
  async voiceChoices(args: unknown): Promise<(Choice | { more: true } | { reset: true })[]> {
    const bot = named((args as { bot?: unknown } | null)?.bot);
    if (bot === undefined) return [{ more: true }];
    const a = need();
    const has = named(await a.settings.get<string>("voice", { bot }).catch(() => undefined));
    const [provider, plugin] = await Promise.all([a.settings.get<string>("provider", { bot }), a.settings.get<string>("providerPlugin", { bot })]).then((r) => r.map(named), () => []);
    const v: BotVoice | undefined = provider !== undefined ? { provider, ...(plugin !== undefined ? { plugin } : {}), voice: "", from: "user" } : await voiceChoice(bot);
    const entry = (v === undefined ? undefined : (await providerOf(v)).entry) as PointEntry<{ voices?: unknown; ownVoice?: unknown }> | undefined;
    const [language, model] = await Promise.all([spokenLanguage(), a.settings.get<string>("model", { bot }).then(named, () => undefined)]);
    const said = typeof entry?.value.voices !== "string" ? undefined : ((await a.points.call(PROVIDERS, entry, "voices", { ...(model !== undefined ? { model } : {}), ...(language !== undefined ? { language } : {}) }, { timeoutMs: VOICES_MS }).catch((err: unknown) => {
      log(`${entry.pluginId} didn't list its voices: ${reason(err)}`);
    })) as { voices?: unknown; more?: unknown } | undefined);
    const words = (x: unknown, most: number): string => (typeof x === "string" ? x.replace(/\s+/g, " ").trim().slice(0, most).toWellFormed() : "");
    const listed = (Array.isArray(said?.voices) ? (said.voices as { id?: unknown; name?: unknown; description?: unknown }[]) : []).flatMap((x) => {
      const id = named(x?.id), detail = words(x?.description, 200);
      return id === undefined || id.length > 256 ? [] : [{ value: id, title: words(x.name, 200) || id.slice(0, 200), ...(detail !== "" ? { detail } : {}) }];
    });
    const shown = listed.slice(0, 200);
    return [
      ...(entry === undefined || entry.value.ownVoice === true ? [{ reset: true as const }] : []),
      ...(has !== undefined && !shown.some((c) => c.value === has) ? [{ value: has, title: has.slice(0, 200) }] : []), ...shown,
      // Asked for one language it leaves others out, whatever it says.
      ...(said?.more === false && language === undefined && listed.length === shown.length ? [] : [{ more: true as const }]),
    ];
  },
  /** The choices of a bot's `model` setting: the voice models of the provider that bot speaks with, by family. One it has that isn't among them stays its choice. */
  async modelChoices(args: unknown): Promise<Choice[]> {
    const bot = named((args as { bot?: unknown } | null)?.bot);
    const v = bot === undefined ? undefined : await voiceChoice(bot);
    const entry = v === undefined ? undefined : (await providerOf(v)).entry;
    const models = entry?.value.models, idOf = (model: string): string => `${entry!.entryId}/${model}`;
    const all: Choice[] = VOICES.order((Array.isArray(models) ? models : []).flatMap((m: { id?: unknown; title?: unknown; detail?: unknown; help?: unknown }) => (typeof m?.id === "string" && typeof m.title === "string"
      ? [{ value: m.id, title: m.title, ...(typeof m.detail === "string" ? { detail: m.detail } : {}), ...(typeof m.help === "string" ? { help: m.help } : {}), ...modelWords(VOICES, idOf(m.id), entry!.value.name ?? entry!.entryId) }] : [])), (c) => idOf(c.value));
    const has = v?.from === "user" ? v.model : undefined;
    return [{ value: "", title: "The provider's default" }, ...all, ...(has !== undefined && !all.some((m) => m.value === has) ? [{ value: has, title: has }] : [])];
  },
  /** The voices a coding session can answer in, for Settings, Voice: MOSS's own (`""`) where it speaks, and each provider with a voice of its own; `now` is the one it answers in. */
  async speakers(): Promise<{ now?: string; choices: { id: string; name: string }[] }> {
    const own = (await need().points.entries<Provider["value"]>(PROVIDERS).catch(() => [])).filter((e) => e.value.fallback === true && e.value.speak !== undefined);
    const there = (await Promise.all(own.map(async (e) => ((await providerReady(e)).ready ? [{ id: listenerId(e), name: e.value.name ?? e.entryId }] : [])))).flat();
    const now = await codeVoice();
    return {
      ...(now !== undefined ? { now: there.find((x) => x.id === `${now.plugin}#${now.provider}` && now.voice === OWN_VOICE)?.id ?? "" } : {}),
      choices: [...((await mossVoice()) !== undefined ? [{ id: "", name: "MOSS's own" }] : []), ...there],
    };
  },
  /** The button is about to send what was said to a coding session: that turn's answer is said aloud. */
  async talked(args: unknown): Promise<{ ok: true }> {
    const whom = await whomOf(args).catch(() => undefined);
    if (whom !== undefined && "code" in whom) await talkedTo((args as { session: string }).session).catch((err: unknown) => log(`the answer won't be spoken: ${reason(err)}`));
    return { ok: true };
  },
  /** What a recording the talk button sent was heard as (it asks once its stream ended): `{ text }` or `{ note }`, or `{ waiting }` while it is
   *  still being written down (it asks again). */
  async heard(args: unknown): Promise<{ text: string } | { note: string } | { waiting: true }> {
    const utterance = (args as { utterance?: unknown } | null)?.utterance;
    const r = typeof utterance === "string" ? talks.get(utterance) : undefined;
    if (r === undefined) return { note: "That recording isn't here." };
    const h = await Promise.race([r, new Promise<undefined>((done) => void setTimeout(done, answerWithin))]);
    if (h === undefined) return { waiting: true };
    talks.delete(utterance as string);
    return h.ok ? { text: h.text } : { note: h.note };
  },
  /** The microphone is open for the hold `id`. */
  botHoldOpened(args: unknown): { ok: true } {
    const hold = botHold;
    if (hold !== undefined && hold.id === (args as { id?: unknown } | null)?.id) {
      if (hold.words === undefined) hold.open = true;
      hold.heardOfMic({});
    }
    return { ok: true };
  },
  /** The background part couldn't record the hold `id`: `why`, in place of its words. */
  botHoldFailed(args: unknown): { ok: true } {
    const p = args as { id?: unknown; why?: unknown; denied?: unknown } | null;
    if (typeof p?.id === "string" && p.id === botHold?.id && typeof p.why === "string") {
      const note = p.why.slice(0, 300);
      talks.set(p.id, Promise.resolve({ ok: false, note }));
      botHold.heardOfMic({ why: note, ...(p.denied === true ? { denied: true as const } : {}) });
    }
    beginnings.get(String(p?.id))?.();
    return { ok: true };
  },
  /** A bot's voice, where it comes from, whether the user turned it off for this bot, and why a default can't speak
   *  when its provider isn't set up (or the provider can't be told apart). */
  async voiceOf(args: unknown): Promise<(Partial<BotVoice> & { why?: string; off?: true }) | null> {
    const bot = (args as { bot?: unknown } | null)?.bot;
    if (typeof bot !== "string") return null;
    const off = await silent(bot);
    const v = await voiceChoice(bot);
    if (v === undefined) return off ? { off: true } : null;
    const found = await providerOf(v);
    const why = found.entry === undefined ? found.note
      : v.from === "bot" ? await providerReady(found.entry).then((r) => (r.ready ? undefined : `${found.entry!.value.name ?? v.provider} isn't set up: ${r.why ?? ""}`))
        : undefined;
    return { ...v, ...(why === undefined ? {} : { why }), ...(off ? { off: true as const } : {}) };
  },
  /** The user's "no voice" for one bot (its Voice section's switch), kept as the user's own bot setting. */
  async setOff(args: unknown): Promise<{ ok: true }> {
    const p = args as { bot?: unknown; off?: unknown } | null;
    if (typeof p?.bot === "string" && typeof p.off === "boolean") await need().settings.set("silent", p.off ? true : null, { bot: p.bot });
    return { ok: true };
  },
  /** The player says whose voice sounds now (`who`), which goes on to the talk buttons; asked with nothing, it answers that. */
  async sounding(args: unknown): Promise<{ who: readonly string[] }> {
    const who = (args as { who?: unknown } | null)?.who;
    if (Array.isArray(who)) {
      sounding = who.filter((w): w is string => typeof w === "string");
      need().ui.send("sounding", { who: sounding });
    }
    return { who: sounding };
  },
  /** The player, mounted: it accepts speech now; what it should hold and each bot's stop count so far. */
  async ready(): Promise<{ holds: string[]; stops: Record<string, number>; talk?: Record<string, unknown> }> {
    readied?.();
    const talk = talkHost.state();
    return { holds: [...holds], stops: { ...stops }, ...(talk !== undefined ? { talk } : {}) };
  },
  /** The background part's microphone didn't open for the talk that is on. */
  talkFailed(args: unknown): { ok: true } {
    const p = args as { talk?: unknown; why?: unknown } | null;
    talkHost.failed(p?.talk, typeof p?.why === "string" ? p.why.slice(0, 300) : "The microphone didn't open.");
    return { ok: true };
  },
  /** The talk as it is now, for a part that has just come (`talk` is sent each time it changes); null where there was none. */
  async talkNow(): Promise<Record<string, unknown> | null> { return talkHost.state() ?? null; },
  /** The person's press: the voice stops speaking now. */
  talkHush(args: unknown): { ok: true } { talkHost.hush((args as { talk?: unknown } | null)?.talk); return { ok: true }; },
  /** The person closed the line that says why it ended. */
  talkAway(args: unknown): { ok: true } { talkHost.away((args as { talk?: unknown } | null)?.talk); return { ok: true }; },
  /** The person's press: their microphone off (`on: false`) or on again. The talk goes on. */
  talkMicrophone(args: unknown): { ok: true } {
    const p = args as { talk?: unknown; on?: unknown } | null;
    talkHost.mute(p?.talk, p?.on === false);
    return { ok: true };
  },
  /** The background part's word on a talk that was on before this host half: its microphone was open. */
  talkStays(args: unknown): { ok: true } { talkHost.stays((args as { talk?: unknown } | null)?.talk); return { ok: true }; },
  /** The choices of the `conversation` setting, for wherever the settings list is shown: who holds a talk, with what an hour costs. */
  async conversationChoices(): Promise<Choice[]> {
    return [{ value: "", title: "The first that speaks the agent's own words" }, ...(await talkHost.holders()).map((h) => ({
      value: h.id, title: h.name, ...(h.price !== undefined ? { detail: h.price } : {}), ...(h.about !== undefined ? { help: h.about } : {}),
      ...(!h.ready ? { off: h.why ?? "it isn't set up", ...(h.needs !== undefined ? { needsKey: h.id.slice(0, h.id.indexOf("#")) } : {}) } : {}), ...(h.used === true ? { now: true as const } : {}), ...h.of,
    }))];
  },
  /** The same for Settings, Voice, in its own shape. */
  async talkers(): Promise<TalkHolder[]> { return talkHost.holders(); },
  /** The person pressed one that waits for their key alone (`id`), and goes to give it: they talk through it once it is there. */
  async talkWithKey(args: unknown): Promise<{ ok: boolean }> { return { ok: await talkHost.want((args as { id?: unknown } | null)?.id) }; },
  /** Whether there is somebody to talk through, for the wave: without, a press leads to where one is set up. */
  async talkReady(): Promise<{ ready: boolean }> { return { ready: await talkHost.ready() }; },
  /** The user's reset in a bot's editor: the bot goes text-only. */
  async forget(args: unknown): Promise<{ ok: true }> {
    const bot = (args as { bot?: unknown } | null)?.bot;
    if (typeof bot === "string") for (const key of ["provider", "providerPlugin", "voice", "model"]) await need().settings.set(key, null, { bot });
    return { ok: true };
  },
  /** One past reply, the user's press (`conversation.message.action`: `{ session, seq }`). */
  async speak(args: unknown): Promise<{ ok: true } | { note: string }> {
    const a = need();
    const p = args as { session?: unknown; seq?: unknown } | null;
    const session = p?.session, seq = p?.seq;
    if (typeof session !== "string" || typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 0) return { note: "Nothing to speak." };
    const conv = a.conversation;
    if (conv?.get === undefined || conv.history === undefined) return { note: "MOSS Voice can't read the conversation here." };
    const view = await conv.get(session).catch(() => undefined);
    if (view === undefined || view.kind !== "bot" || view.bot === undefined) return { note: "Only a bot's replies in its conversation are spoken." };
    const page = await conv.history(session, { before: seq + 1, limit: 1 }).catch(() => undefined);
    const record = (page as { events?: Record<string, unknown>[] } | undefined)?.events?.find((e) => e.seq === seq);
    const text = record?.type === "assistant_message" && typeof record.text === "string" ? record.text : undefined;
    if (text === undefined || text.trim() === "") return { note: "That isn't one of the bot's replies." };
    const said = await say({ bot: view.bot, session, text: await words(text), asked: true });
    return said.speaking ? { ok: true } : { note: said.note };
  },
  /** The user's stop on a bot (the stage's chip while it speaks). */
  async stop(args: unknown): Promise<{ ok: true }> {
    const bot = (args as { bot?: unknown } | null)?.bot;
    if (typeof bot === "string") hush(bot);
    return { ok: true };
  },
};

