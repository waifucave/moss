// What stands in for the engine in the phone's page: the avatar plugin's part and the renderers ask it as they ask the engine in MOSS's own window
// (`plugin.layer.call`, `plugin.layer.watch`), and it answers from what the app says: one character, its bot's mood and the voice's loudness. Nothing
// leaves the page: the messages between the avatar plugin and a renderer go from one to the other here.
import live2d from "../plugins/live2d/moss.json";
import vrm from "../plugins/vrm/moss.json";

export const AVATAR = "moss/character";
const VOICE = "moss/voice", SPEECH = "moss.voice.speech", PACKS = "moss.character.packs", FORMATS = "moss.character.formats";
/** The renderers built into the page, each by what its manifest says of its format. */
export const RENDERERS = [
  { plugin: "moss/live2d", manifest: live2d }, { plugin: "moss/vrm", manifest: vrm },
].flatMap(({ plugin, manifest }) => {
  const format = manifest.contributes["moss.character.formats"][0], ui = manifest.contributes.ui.find((u) => u.spot === "moss.character.renderer");
  return format === undefined || ui === undefined ? [] : [{ plugin, format, component: ui.component }];
});

/** The character as the app was told of it (`bot.figure`), with where the page reads its first file. */
export interface PhoneFigure { bot: string; name: string; format: string; src: string; /** Where its pack says its face is. */ face?: Record<string, unknown>; /** What its pack says it wears and does in each state. */ states?: Record<string, unknown> }
const MOODS = ["idle", "listening", "thinking", "working", "asking", "stuck", "done", "asleep"] as const;
export type Mood = (typeof MOODS)[number];
export const moodOf = (v: unknown): Mood => (MOODS as readonly unknown[]).includes(v) ? (v as Mood) : "idle";

const ENTRY = { pluginId: "phone", entryId: "figure" };
/** The pick of the one character there is, as the avatar plugin's setting holds one. */
export const PICK = `pack:${ENTRY.pluginId}#${ENTRY.entryId}`;

type Tell = (plugin: string, method: string, params: unknown) => void;

export class PhoneEngine {
  readonly #watches = new Map<string, { plugin: string; call: string; of: string }>();
  #next = 0;
  #mood: Mood = "idle";
  #since = Date.now();
  /** `heard`: what a renderer said of her: that her model can't be shown, or where she stands in what it drew. */
  constructor(private readonly figure: PhoneFigure, private readonly tell: Tell, private readonly heard: (now: "failed" | "drawn") => void = () => {}) {}

  api(plugin: string, method: string, params: unknown): Promise<unknown> {
    const p = (params ?? {}) as { call?: string; args?: unknown[]; watch?: string }, args = p.args ?? [];
    switch (method) {
      case "plugin.layer.call": return Promise.resolve({ result: this.#call(plugin, p.call ?? "", args) });
      case "plugin.layer.watch": {
        const watch = `w${++this.#next}`;
        this.#watches.set(watch, { plugin, call: p.call ?? "", of: String(args[0]) });
        return Promise.resolve({ watch });
      }
      case "plugin.layer.unwatch": this.#watches.delete(p.watch ?? ""); return Promise.resolve({});
      default: return Promise.resolve({});
    }
  }

  #call(plugin: string, call: string, args: unknown[]): unknown {
    switch (call) {
      // (With no key: every one that is set.)
      case "settings.get": return args[0] == null ? { botFigure: PICK } : args[0] === "botFigure" ? PICK : undefined;
      case "points.entries":
        if (args[0] === PACKS) return [{ ...ENTRY, value: { id: ENTRY.entryId, name: this.figure.name, file: this.figure.src, format: this.figure.format, ...(this.figure.face !== undefined ? { face: this.figure.face } : {}), ...(this.figure.states !== undefined ? { states: this.figure.states } : {}) } }];
        return args[0] === FORMATS ? RENDERERS.map((r) => ({ pluginId: r.plugin, entryId: r.format.id, value: r.format })) : [];
      case "points.send": if (plugin !== AVATAR) this.#listen(args[1] as { failed?: unknown; box?: { figure?: unknown } | null } | null); this.#send(plugin, String(args[0]), args[1], (args[2] as { to?: string } | null | undefined)?.to); return undefined;
      case "activity.list": return args[0] === "bots" ? [this.#activity()] : [];
      default: return undefined;
    }
  }

  #listen(said: { failed?: unknown; box?: { figure?: unknown } | null } | null): void {
    if (typeof said?.failed === "string") this.heard("failed");
    else if (typeof said?.box?.figure === "object" && said.box.figure !== null) this.heard("drawn");
  }

  #activity() { return { subject: { kind: "bots", id: this.figure.bot }, state: this.#mood, since: this.#since }; }

  #say(w: { plugin: string }, watch: string, value: unknown): void {
    this.tell(w.plugin, "core.event", { type: "plugin_api_event", pluginId: w.plugin, watch, value });
  }
  #send(from: string, point: string, value: unknown, to?: string): void {
    for (const [id, w] of [...this.#watches]) {
      if (w.call === "points.onMessage" && w.of === point && w.plugin !== from && (to === undefined || w.plugin === to)) this.#say(w, id, { point, from, value });
    }
  }

  /** The mood that moves the bot's face moves her. */
  mood(mood: Mood): void {
    if (mood === this.#mood) return;
    this.#mood = mood;
    this.#since = Date.now();
    for (const [id, w] of [...this.#watches]) if (w.call === "activity.watch" && w.of === "bots") this.#say(w, id, this.#activity());
  }

  /** The loudness of the bot's voice as the app plays it, stamped in epoch milliseconds. */
  speech(frames: unknown, cut: boolean): void {
    this.#send(VOICE, SPEECH, { bot: this.figure.bot, frames: Array.isArray(frames) ? frames : [], ...(cut ? { cut: true } : {}) });
  }
}
