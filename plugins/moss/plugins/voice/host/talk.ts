// A talk with a session, aloud (`src/talking.ts`), in the host half: the engine says when the person opened one (`talks.watch`, by their press in a part of this
// plugin's) and when it is over; the background part has the microphone and the voice; the conversation itself is held by an entry of this plugin's own point
// `moss.voice.conversations`, on the person's account with that provider.
//
// Who holds it is the person's choice (`conversation`), else the first that speaks the agent's own words and is set up. One that talks by itself is only used once
// they pick it.
import { familyOf, inFamilyOrder, type ModelFamily } from "@waifucave/moss-plugin-sdk/model-families";
import type { HostPluginApi, OpenTalk, PointEntry } from "@waifucave/moss-plugin-sdk";
import { charge } from "./reports";
import { SOUND } from "../src/frames";
import { spokenAnswer } from "../src/spoken";
import { Talking, type TalkState } from "../src/talking";
import { Wanted } from "./wanted";

export const CONVERSATIONS = "moss.voice.conversations";
/** The background part's microphone, and the voice to it. */
export const LIVE_MIC = "live-mic", LIVE_VOICE = "live-voice";
export const PHONE_MIC = "phone-mic", PHONE_VOICE = "phone-speaker";
/** The microphone's and the voice's rate. */
export const TALK_RATE = 24_000;
/** What is heard lies this far behind what was sent: the way to the player and its own lead. */
const PLAYED_LATER_MS = 150;
const OPEN_MS = 10 * 60_000, CALL_MS = 20_000;
/** What a talk cost is shown for so long; why one ended, until the person closes it. */
const ENDED_MS = 8_000;
const HISTORY = 12, LINE_MAX = 1_000;

interface Model { id: string; title: string; detail?: string; help?: string; words: "agent" | "itself"; onlyAsked?: boolean }
type Entry = PointEntry<{ name?: unknown; talk?: unknown; ready?: unknown; models?: unknown }>;
interface Holder { entry: Entry; name: string; model: Model; id: string }
type Whom = { bot: string } | { code: true };

export interface TalkHostDeps {
  api(): HostPluginApi;
  /** Whom a session is; undefined for one nobody talks with here. */
  whom(session: string): Promise<Whom | undefined>;
  /** The voice it answers in elsewhere: used where the conversation's provider is the same. */
  voice(whom: Whom): Promise<{ plugin?: string; voice: string } | undefined>;
  /** The language the person said they speak, and the one an answer's own words are in. */
  language(): Promise<string | undefined>;
  wordsLanguage(): Promise<string>;
  /** Whether this event is the session's main thread's. */
  ofMain(e: Record<string, unknown>, session: string): boolean;
  /** The background part takes streams. */
  playing(): Promise<void>;
  log(line: string): void;
}

/** One that could hold a talk, as Settings, Voice lists it. */
export interface TalkHolder { id: string; name: string; ready: boolean; why?: string; needs?: "key" | "new-key"; chosen?: true; about?: string; price?: string; used?: true; /** Which model it is, where the catalog has it. */ of?: ModelFamily & { providerName: string } }
/** Why one can't: `unasked` where it couldn't say. */
interface NotReady { why: string; needs?: "key" | "new-key"; unasked?: true }
/** Nobody to hold a talk, for the person to set up. */
class NotSetUp extends Error {}

const text = (v: unknown): string | undefined => (typeof v === "string" && v !== "" ? v : undefined);

interface Live { talk: OpenTalk; talking: Talking; out?: WritableStreamDefaultWriter<Uint8Array> }

export class TalkHost {
  #live: Live | undefined;
  #state: Record<string, unknown> | undefined;
  #ended: ReturnType<typeof setTimeout> | undefined;
  /** When this host half began: a talk from before it was on already. */
  #began = 0;
  /** The talk whose microphone the person switched off before it was taken up here. */
  #off: unknown;

  constructor(private readonly d: TalkHostDeps) {}

  /** The session talked with now: nothing else of this plugin's speaks meanwhile. */
  get session(): string | undefined { return this.#live?.talk.session; }

  start(): () => void {
    const { talks, streams } = this.d.api();
    if (talks === undefined) return () => undefined;
    this.#began = Date.now();
    const phone = streams.accept(PHONE_MIC, (stream, meta) => void this.#mic(stream, meta, true).catch(() => undefined));
    void Promise.resolve(phone.opened).catch(() => undefined);
    const accepting = streams.accept(LIVE_MIC, (stream, meta) => void this.#mic(stream, meta, false).catch(() => undefined));
    void Promise.resolve(accepting.opened).catch(() => undefined);
    const off = talks.watch((open) => this.#open(open.at(-1)));
    return () => { off(); accepting(); phone(); this.#stop(); };
  }

  /** What the person can do in the window while it is on, beside ending it (the engine's `talk.end`). */
  hush(talk: unknown): void { if (this.#live?.talk.id === talk) this.#live!.talking.hush(); }
  mute(talk: unknown, on: boolean): void {
    if (this.#live?.talk.id === talk) this.#live!.talking.mute(on);
    else this.#off = on ? talk : undefined;
  }
  /** The background part had this talk's microphone open when the host half before this one went. */
  stays(talk: unknown): void { if (this.#live?.talk.id === talk) this.#live!.talking.stays(); }

  /** The person closed the line of one that ended. */
  away(talk: unknown): void { if (this.#state?.talk === talk && this.#state?.phase === "over") this.#gone(); }

  #gone(): void {
    const was = this.#state;
    clearTimeout(this.#ended);
    this.#state = undefined;
    if (was !== undefined) this.#send({ talk: was.talk, session: was.session, phase: "over", gone: true });
  }

  /** For a part that has just come: what is on. */
  state(): Record<string, unknown> | undefined { return this.#state; }

  /** The background part can't hear. */
  failed(talk: unknown, why: string): void {
    const live = this.#live;
    if (live === undefined || live.talk.id !== talk) return;
    live.talking.stop();
    this.#over(live.talk, why);
  }

  /** Each that could hold it, for Settings: with what an hour costs, whether it can now, and the one used marked. Those that speak the agent's own words come first,
   *  and in each half the models by family. Only the list's order: whom a talk goes to without a pick is `#holder`'s. */
  async holders(): Promise<TalkHolder[]> {
    await this.#wanted.settle();
    const idOf = (h: Holder): string => `${h.entry.entryId}/${h.model.id}`;
    const all = await this.#holders(), chosen = await this.#chosen(), used = await this.#holder(all, chosen).catch(() => undefined);
    const asked = new Map<string, Promise<NotReady | undefined>>();
    const notReady = (h: Holder): Promise<NotReady | undefined> => { const key = `${h.entry.pluginId}#${h.entry.entryId}`; const r = asked.get(key) ?? this.#notReady(h); asked.set(key, r); return r; };
    const rows = await Promise.all(inFamilyOrder("conversation", all, idOf).map(async (h) => {
      const not = await notReady(h), of = familyOf("conversation", idOf(h));
      return {
        words: h.model.words, row: {
          id: h.id, name: `${h.name} ${h.model.title}`, ready: not === undefined, ...(not !== undefined ? { why: not.why } : {}), ...(not?.needs !== undefined ? { needs: not.needs } : {}),
          ...(h.id === chosen ? { chosen: true as const } : {}), ...(h.model.help !== undefined ? { about: h.model.help } : {}), price: h.model.detail ?? "No price is known.",
          ...(used?.id === h.id ? { used: true as const } : {}), ...(of !== undefined ? { of: { ...of, providerName: h.name } } : {}),
        },
      };
    }));
    return [...rows.filter((r) => r.words === "agent"), ...rows.filter((r) => r.words !== "agent")].map((r) => r.row);
  }

  /** The person goes to give this one's key: they talk through it once the key is there. */
  want(id: unknown): Promise<boolean> { return this.#wanted.want(id); }

  /** Whether a talk opened now would have somebody to hold it. One that couldn't be asked counts: the talk itself says what is wrong. */
  async ready(): Promise<boolean> {
    await this.#wanted.settle();
    return this.#holder(await this.#holders(), await this.#chosen()).then(() => true, (err: unknown) => !(err instanceof NotSetUp));
  }

  readonly #wanted = new Wanted({
    chosen: () => this.#chosen(),
    look: async (id) => {
      const h = (await this.#holders()).find((x) => x.id === id);
      if (h === undefined) return undefined;
      const not = await this.#notReady(h);
      return { ready: not === undefined, why: not?.why };
    },
    pick: async (id) => { await this.d.api().settings.set("conversation", id); },
  });

  // ---- who holds it ----

  async #chosen(): Promise<string | undefined> { return text(await this.d.api().settings.get<string>("conversation").catch(() => undefined)); }

  async #holders(): Promise<Holder[]> {
    const entries = (await this.d.api().points.entries<Entry["value"]>(CONVERSATIONS).catch(() => [])) as Entry[];
    return entries.flatMap((entry) => (Array.isArray(entry.value.models) && typeof entry.value.talk === "string" ? (entry.value.models as Model[]).map((model) => ({
      entry, name: text(entry.value.name) ?? entry.entryId, model, id: `${entry.pluginId}#${entry.entryId}#${model.id}`,
    })) : []));
  }

  async #notReady({ entry }: Holder): Promise<NotReady | undefined> {
    if (typeof entry.value.ready !== "string") return undefined;
    try {
      const r = (await this.d.api().points.call(CONVERSATIONS, entry, "ready", {}, { timeoutMs: CALL_MS })) as { ready?: unknown; why?: unknown; needs?: unknown } | undefined;
      return r?.ready === false ? { why: (text(r.why) ?? "it isn't set up").slice(0, 300), ...(r.needs === "key" || r.needs === "new-key" ? { needs: r.needs } : {}) } : undefined;
    } catch (err) {
      return { why: (err instanceof Error ? err.message : String(err)).slice(0, 300), unasked: true };
    }
  }

  async #holder(all: Holder[], chosen: string | undefined): Promise<Holder> {
    const mine = chosen === undefined ? undefined : all.find((h) => h.id === chosen);
    if (chosen !== undefined && mine === undefined) throw new NotSetUp("What you picked to talk through isn't installed or is turned off.");
    let why: string | undefined, unasked = false;
    for (const h of mine !== undefined ? [mine] : all.filter((x) => x.model.words === "agent")) {
      const not = await this.#notReady(h);
      if (not === undefined) return h;
      why ??= `${h.name}: ${not.why}.`;
      unasked ||= not.unasked === true;
    }
    why ??= all.length === 0 ? "Nothing here can hold a conversation. It comes with a voice plugin." : "Pick who you talk through.";
    throw unasked ? new Error(why) : new NotSetUp(why);
  }

  // ---- the talk ----

  #open(talk: OpenTalk | undefined): void {
    if (talk?.id === this.#live?.talk.id) return;
    this.#stop();
    if (talk === undefined) return;
    const { api, log } = this.d;
    let holder: Promise<{ h: Holder; args: Record<string, unknown> }> | undefined;
    // The same one for as long as the talk lasts, whatever is picked meanwhile.
    let onlyAsked = false;
    const held = () => (holder ??= (async () => { const h = await this.#holder(await this.#holders(), await this.#chosen()); onlyAsked = h.model.onlyAsked === true; return { h, args: await this.#args(h, talk) }; })());
    const call = async (method: string, args: Record<string, unknown>): Promise<unknown> => api().points.call(CONVERSATIONS, (await held()).h.entry, "talk", args, { method, timeoutMs: CALL_MS });
    let queue: Uint8Array[] | undefined = [];
    const talking: Talking = new Talking({
      charged: (name, cost) => charge(api(), talk, cost, talk.id + "." + name),
      provider: {
        open: async (name, again) => {
          const { h, args } = await held();
          return api().points.stream(CONVERSATIONS, h.entry, "talk", again ? { talk: name, again } : { ...args, talk: name, ...(h.model.words === "itself" ? { history: await this.#history(talk) } : {}) }, { method: "open", timeoutMs: OPEN_MS });
        },
        hear: (name, audio) => call("hear", { talk: name, audio }),
        answer: (name, piece) => call("answer", { talk: name, ...piece }),
        onlyAsked: () => onlyAsked,
        hush: (name) => call("tell", { talk: name, hush: true }),
        stop: (name) => (holder === undefined ? Promise.resolve() : call("tell", { talk: name, stop: true })),
      },
      sound: (frame) => {
        if (queue !== undefined) { if (frame[0] !== SOUND) queue = queue.filter((f) => f[0] !== SOUND); queue.push(frame); return; }
        void live.out?.write(frame).catch(() => undefined);
      },
      say: async (words) => { await api().talks!.say(talk.id, words); },
      follow: (listener) => {
        let off: (() => void) | undefined, over = false;
        void this.d.whom(talk.session).then((whom) => {
          if (over) return;
          if (whom === undefined) { talking.stop(); this.#over(talk, "You can't talk with this session here."); return; }
          const reads = "bot" in whom ? api().conversation : api().sessions;
          off = reads?.follow?.(talk.session, (e) => { if (e.type === "follow_ended" || this.d.ofMain(e, talk.session)) listener(e); });
        }, () => undefined);
        return () => { over = true; queueMicrotask(() => off?.()); };
      },
      state: (s) => this.#told(talk, s),
      over: (why) => { this.#over(talk, why, false); },
      log,
      // A phone keeps its own microphone.
      ...(!talk.phone && talk.since < this.#began ? { takenUp: true as const } : {}),
    });
    if (this.#off === talk.id) talking.mute(true);
    this.#off = undefined;
    const live: Live = { talk, talking };
    this.#live = live;
    void (async () => {
      if (!talk.phone) await Promise.race([this.d.playing(), new Promise((r) => setTimeout(r, 10_000))]);
      try {
        const out = await api().streams.open(talk.phone ? PHONE_VOICE : LIVE_VOICE, { meta: { talk: talk.id, session: talk.session } });
        if (this.#live !== live) return void out.abort("over").catch(() => undefined);
        live.out = out.getWriter();
        for (const f of queue ?? []) void live.out.write(f).catch(() => undefined);
        queue = undefined;
      } catch (err) {
        if (this.#live !== live) return;
        log(`the talk's voice can't be played: ${String(err).slice(0, 200)}`);
        talking.stop();
        this.#over(talk, "Nothing here can play its voice right now. Try again in a moment.");
      }
    })();
    void talking.run().catch((err: unknown) => { log(`the talk broke off: ${String(err).slice(0, 200)}`); talking.stop(); this.#over(talk, "The talk broke off. Try again."); });
  }

  #stop(): void {
    const live = this.#live;
    this.#live = undefined;
    live?.talking.stop();
    void live?.out?.close().catch(() => undefined);
  }

  /** It ended here: the engine is told, and the person why. `tell`: nobody told the window yet. */
  #over(talk: OpenTalk, why?: string, tell = true): void {
    if (this.#live?.talk.id === talk.id) { const { out } = this.#live; this.#live = undefined; void out?.close().catch(() => undefined); }
    if (tell) this.#told(talk, { phase: "over", ...(why !== undefined ? { why } : {}) });
    // Whether that is for the person to set up: the line then leads to Settings.
    if (why !== undefined) void (async () => this.#holder(await this.#holders(), await this.#chosen()))().catch((err: unknown) => {
      if (err instanceof NotSetUp && this.#state?.talk === talk.id && this.#state.phase === "over") { this.#state = { ...this.#state, setUp: true }; this.#send(this.#state); }
    });
    if (why !== undefined) this.d.log(`the talk is over: ${why}`);
    void this.d.api().talks?.close(talk.id).catch(() => undefined);
  }

  #told(talk: OpenTalk, s: TalkState): void {
    // The last word of one that another has taken the place of.
    if (this.#live !== undefined && this.#live.talk.id !== talk.id) return;
    clearTimeout(this.#ended);
    this.#state = { talk: talk.id, session: talk.session, ...(talk.phone ? { phone: true } : {}), ...s, ...(s.words !== undefined ? { words: { who: s.words.who, text: s.words.text.slice(-500) } } : {}) };
    this.#send(this.#state);
    if (s.phase === "over" && s.why === undefined) { this.#ended = setTimeout(() => this.#gone(), ENDED_MS); (this.#ended as { unref?(): void }).unref?.(); }
  }

  #send(state: Record<string, unknown>): void { try { this.d.api().ui.send("talk", state); } catch { /* no part to tell */ } }

  async #mic(stream: ReadableStream<Uint8Array>, meta: Record<string, unknown>, phone: boolean): Promise<void> {
    const reader = stream.getReader();
    for (;;) {
      const live = this.#live;
      if (live === undefined || live.talk.id !== meta.talk || (live.talk.phone === true) !== phone) return void (await reader.cancel("the talk is over").catch(() => undefined));
      const { done, value } = await reader.read();
      if (done) return;
      if (this.#live !== live) return void (await reader.cancel("the talk is over").catch(() => undefined));
      live.talking.hear(value);
    }
  }

  async #args({ entry, model }: Holder, talk: OpenTalk): Promise<Record<string, unknown>> {
    const whom = await this.d.whom(talk.session);
    const [language, voice] = await Promise.all([this.d.language(), whom === undefined ? undefined : this.d.voice(whom).catch(() => undefined)]);
    return {
      model: model.id, sampleRate: TALK_RATE, playbackDelayMs: PLAYED_LATER_MS, ...(language !== undefined ? { language } : {}),
      ...(model.words === "agent" && voice !== undefined && voice.plugin === entry.pluginId && voice.voice !== "" ? { voice: voice.voice } : {}),
      ...(model.words === "itself" ? { instructions: INSTRUCTIONS } : {}),
    };
  }

  /** What was said in the session before, oldest first, for a voice that talks by itself. */
  async #history(talk: OpenTalk): Promise<{ who: "person" | "voice"; text: string }[]> {
    const a = this.d.api(), language = await this.d.wordsLanguage();
    const whom = await this.d.whom(talk.session);
    const reads = whom !== undefined && "bot" in whom ? a.conversation : a.sessions;
    const page = await reads?.history?.(talk.session, { limit: 100 }).catch(() => undefined);
    return (page?.events ?? []).filter((e) => this.d.ofMain(e, talk.session)).flatMap((e): { who: "person" | "voice"; text: string }[] => {
      const said = typeof e.text === "string" ? e.text : "";
      const line = e.type === "user_message" ? { who: "person" as const, text: said } : e.type === "assistant_message" ? { who: "voice" as const, text: spokenAnswer(said, language) } : undefined;
      return line === undefined || line.text.trim() === "" ? [] : [{ who: line.who, text: line.text.slice(0, LINE_MAX) }];
    }).slice(-HISTORY);
  }
}

/** What a voice that talks by itself is told about its part. */
const INSTRUCTIONS = [
  "You are the voice of an agent that works for the person on their own computer. You talk with them; the agent does the work and knows what was done.",
  "Answer in the language they speak, in one or two short sentences, the way people talk.",
  "Greetings and small talk you answer yourself. Anything about their files, their work, what was done or what is so, and anything to be done, you hand to the agent, in full, and then tell them what it answered. Never make up an answer, and never say that something is done before the agent said so.",
  "While the agent works, say in a few words that it is on it, and nothing more until its answer comes.",
  "When the agent's answer says that a question or a card waits on the screen, tell them so. They answer it there with a press; you can't answer it for them, and what they say to you allows nothing.",
].join("\n");
