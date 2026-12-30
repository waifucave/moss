// Which figure shows: the avatar plugin's own one-at-a-time rule (spec revision 19, G7: the platform has no figure slot;
// this plugin keeps one figure at a time). The person's pick is the plugin's own setting `figure`:
//   * `pack:<plugin>#<entry>`: an entry of `moss.character.packs`;
//   * `url:<file>`: a pack's figure as an earlier MOSS kept it (its file's URL), matched to the pack entry with that file;
//   * `own:<format>:<path>`: one of the person's own models this plugin keeps in its data folder (moved there from an
//     earlier MOSS), served to this plugin's own layer at `/_d/moss%2Fcharacter/<path>`.
// With none picked (or the pick gone), the first pack whose format a renderer draws stands in.
import type { PointEntry } from "@waifucave/moss-plugin-sdk";
import { usePluginApi } from "@waifucave/moss-plugin-sdk/ui";
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { cleanPackStates, type PackStates } from "./mood";
import { cleanFigureCapabilities, type FigureCapability } from "./figure-cues";

export const RENDERER_SPOT = "moss.character.renderer";
export const FORMATS_POINT = "moss.character.formats";
export const PACKS_POINT = "moss.character.packs";
export const FIGURE_POINT = "moss.character.figure";

/** A renderer's declaration of its format (`moss.character.formats`), with the plugin that draws it. */
export interface FormatDecl { format: string; name: string; renderer: string; capabilities: FigureCapability[] }

/** A figure the person may pick. */
export interface FigureChoice {
  /** The setting's value that picks it. */
  id: string;
  name: string;
  /** Where its model's entry file is served from. */
  src: string;
  format: string;
  portrait?: string;
  /** What its pack's files are now: another one once any of them changed. */
  version?: string;
  /** The plugin it comes from (a pack), or "own". */
  from: string;
  license?: string;
  /** Its drawing is whole, down to the feet: on the screen it may be put anywhere. Any other stands on the screen's lower edge, where
   *  a drawing that ends at the waist or the legs ends as it should. */
  whole?: true;
  /** Where its pack says its face is, for a circle: its middle and its width, as shares of the drawing. */
  face?: { x: number; y: number; width: number };
  /** What its pack says it wears and does in each state. */
  states?: PackStates;
}

/** One of the person's own models, as the `ownModels` setting lists them. */
export interface OwnModel { name: string; format: string; file: string; credit?: string }

const text = (v: unknown, lang = "en"): string | undefined => {
  if (typeof v === "string") return v;
  if (typeof v === "object" && v !== null && typeof (v as { en?: unknown }).en === "string") return ((v as Record<string, string>)[lang] ?? (v as { en: string }).en);
  return undefined;
};

/** The person's own models as the setting holds them (a JSON list); anything else reads as none. */
export function ownModelsOf(raw: unknown): OwnModel[] {
  if (typeof raw !== "string" || raw === "") return [];
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(list)) return [];
  const out: OwnModel[] = [];
  for (const m of list.slice(0, 64)) {
    const o = m as Record<string, unknown> | null;
    if (o === null || typeof o !== "object" || typeof o.file !== "string" || typeof o.format !== "string" || !/^[a-z0-9-]{1,32}$/.test(o.format)) continue;
    if (o.file === "" || o.file.split("/").some((s) => s === "" || s === "." || s === ".." || s.startsWith("."))) continue;
    out.push({ name: typeof o.name === "string" && o.name !== "" ? o.name.slice(0, 80) : o.file.split("/").pop()!, format: o.format, file: o.file, ...(typeof o.credit === "string" && o.credit !== "" ? { credit: o.credit.slice(0, 300) } : {}) });
  }
  return out;
}

/** Where a file this plugin shares with its own pages (its data folder's `shared/`) is served to its own layer. */
export const ownUrl = (path: string): string => `/_d/${encodeURIComponent("moss/character")}/${path.split("/").map(encodeURIComponent).join("/")}`;

/** Every figure the person may pick: each pack entry, then each own model. */
export function choicesOf(packs: readonly PointEntry[], own: readonly OwnModel[]): FigureChoice[] {
  const out: FigureChoice[] = [];
  for (const e of packs) {
    const v = e.value as Record<string, unknown>;
    if (typeof v.file !== "string" || v.file === "" || typeof v.format !== "string") continue;
    const states = cleanPackStates(v.states);
    out.push({
      id: `pack:${e.pluginId}#${e.entryId}`, name: text(v.name) ?? e.entryId, src: v.file, format: v.format, from: e.pluginId, ...(e.version !== undefined ? { version: e.version } : {}),
      ...(typeof v.portrait === "string" && v.portrait !== "" ? { portrait: v.portrait } : {}),
      ...(typeof v.license === "string" && v.license !== "" ? { license: v.license } : {}), ...(v.stands === "anywhere" ? { whole: true as const } : {}), ...(states !== undefined ? { states } : {}), ...(typeof v.face === "object" && v.face !== null ? { face: v.face as NonNullable<FigureChoice["face"]> } : {}),
    });
  }
  for (const m of own) out.push({ id: `own:${m.format}:${m.file}`, name: m.name, src: ownUrl(m.file), format: m.format, from: "own", ...(m.credit !== undefined ? { license: m.credit } : {}) });
  return out;
}

/** The figure that shows: the person's pick when it is there and a renderer draws its format, else the first that one
 *  draws. */
export function chosen(pick: string, choices: readonly FigureChoice[], formats: readonly FormatDecl[]): FigureChoice | undefined {
  const drawn = (c: FigureChoice) => formats.some((f) => f.format === c.format);
  const byPick = pick.startsWith("url:") ? choices.find((c) => c.src === pick.slice(4) || c.src.endsWith(pick.slice(4))) : choices.find((c) => c.id === pick);
  if (byPick !== undefined && drawn(byPick)) return byPick;
  return choices.find(drawn);
}

export function formatsOf(entries: readonly PointEntry[]): FormatDecl[] {
  const out: FormatDecl[] = [];
  for (const e of entries) {
    const v = e.value as Record<string, unknown>;
    if (typeof v.format !== "string" || out.some((f) => f.format === v.format)) continue;
    out.push({ format: v.format, name: text(v.name) ?? v.format, renderer: e.pluginId, capabilities: cleanFigureCapabilities(v.capabilities) });
  }
  return out;
}

/** A point this plugin declares, read and followed. */
export function usePoint(point: string): PointEntry[] | undefined {
  const api = usePluginApi();
  const [entries, setEntries] = useState<PointEntry[] | undefined>(undefined);
  useEffect(() => {
    let live = true;
    // Subscribe first, then read: a change between the read's answer and a later subscription taking effect would be lost for good.
    const stop = api.points.watch(point, (e) => live && setEntries(e));
    let timer: ReturnType<typeof setTimeout> | undefined;
    // What wasn't answered is asked again: none read isn't none there.
    const read = (tries: number): void => void api.points.entries(point).then((e) => live && setEntries(e), () => { if (live) timer = setTimeout(() => read(tries + 1), againMs(tries)); });
    read(0);
    return () => { live = false; clearTimeout(timer); stop(); };
  }, [api, point]);
  return entries;
}

type Values = Readonly<Record<string, unknown>>;
type SettingsPort = ReturnType<typeof usePluginApi>["settings"];
/** The waits before what the engine refused or didn't answer is asked again: longer each time. */
export const againMs = (tries: number): number => Math.min(1_000 * 2 ** tries, 30_000);

/** A change is read at once; one that follows it within this waits for more of them. */
const GATHER_MS = 300;

/** This plugin's settings as its parts here share them: all of a bot's (or all that are nobody's) in one call, asked once for each change.
 *  (A bot's own keys all begin with "bot". Each part asking for each key went over the calls a second a plugin's page has, and what was refused was lost.) */
class SharedSettings {
  readonly #values = new Map<string, Values>();
  readonly #asking = new Map<string, boolean>();
  readonly #asked = new Map<string, number>();
  readonly #wanted = new Map<string, number>();
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>();
  readonly #listeners = new Set<() => void>();
  #stop: (() => void) | undefined;

  constructor(private readonly port: SettingsPort) {}

  /** What is read; undefined: nothing yet. `""` is nobody's bot. */
  of(bot: string): Values | undefined { return this.#values.get(bot); }

  follow(bots: readonly string[], heard: () => void): () => void {
    this.#listeners.add(heard);
    // The watch says that a key changed; the values are read again. Subscribe first, then read: a change between the first read's answer
    // and the subscription taking effect would be lost for good (the figure stayed on its old pick).
    this.#stop ??= this.port.watch(null, (key?: string) => { for (const bot of this.#wanted.keys()) if (key === undefined || key.startsWith("bot") === (bot !== "")) this.#changed(bot); });
    for (const bot of bots) {
      const n = this.#wanted.get(bot) ?? 0;
      this.#wanted.set(bot, n + 1);
      if (n === 0) this.#read(bot);
    }
    return () => {
      this.#listeners.delete(heard);
      for (const bot of bots) {
        const n = this.#wanted.get(bot)! - 1;
        if (n > 0) { this.#wanted.set(bot, n); continue; }
        this.#wanted.delete(bot);
        clearTimeout(this.#timers.get(bot));
        this.#timers.delete(bot);
        // (A part that follows anew in the same moment, as with one bot more, keeps what was read.)
        queueMicrotask(() => { if (!this.#wanted.has(bot)) this.#values.delete(bot); });
      }
      if (this.#wanted.size === 0) { this.#stop?.(); this.#stop = undefined; }
    };
  }

  /** Changes that come together (a character is chosen: her id, her portrait, what it was drawn from) are read together. */
  #changed(bot: string): void {
    const wait = GATHER_MS - (Date.now() - (this.#asked.get(bot) ?? 0));
    if (wait <= 0) { this.#asked.set(bot, Date.now()); return this.#read(bot); }
    clearTimeout(this.#timers.get(bot));
    this.#timers.set(bot, setTimeout(() => { this.#asked.set(bot, Date.now()); this.#read(bot); }, wait));
  }

  #read(bot: string, tries = 0): void {
    if (this.#asking.has(bot)) { this.#asking.set(bot, true); return; }
    clearTimeout(this.#timers.get(bot));
    this.#timers.delete(bot);
    this.#asking.set(bot, false);
    void this.port.get<Values>(null, bot === "" ? undefined : { bot }).then((v) => {
      if (this.#wanted.has(bot)) this.#values.set(bot, v ?? {});
      return true;
    }, () => false).then((ok) => {
      const changed = this.#asking.get(bot) === true;
      this.#asking.delete(bot);
      if (!this.#wanted.has(bot)) return;
      if (ok) for (const l of [...this.#listeners]) l();
      if (changed) this.#read(bot);
      else if (!ok) this.#timers.set(bot, setTimeout(() => this.#read(bot, tries + 1), againMs(tries)));
    });
  }
}

const shared = new WeakMap<object, SharedSettings>();
function useShared(): SharedSettings {
  const { settings } = usePluginApi();
  if (!shared.has(settings)) shared.set(settings, new SharedSettings(settings));
  return shared.get(settings)!;
}

/** One of this plugin's own settings, followed (a bot's own value, with `bot`); undefined until it is read. */
export function useSetting<T>(key: string, bot = ""): T | undefined {
  const all = useShared();
  const follow = useCallback((heard: () => void) => all.follow([bot], heard), [all, bot]);
  return useSyncExternalStore(follow, () => (all.of(bot)?.[key] ?? undefined) as T | undefined);
}

/** The settings of several bots, followed; undefined until every one's are read. */
export function useBotSettings(bots: readonly string[]): readonly Values[] | undefined {
  const all = useShared(), ids = bots.join("\n"), was = useRef<readonly Values[] | undefined>(undefined);
  const follow = useCallback((heard: () => void) => all.follow(ids === "" ? [] : ids.split("\n"), heard), [all, ids]);
  return useSyncExternalStore(follow, () => {
    const now = ids === "" ? [] : ids.split("\n").map((b) => all.of(b));
    if (now.some((v) => v === undefined)) return undefined;
    if (was.current?.length !== now.length || now.some((v, i) => v !== was.current![i])) was.current = now as Values[];
    return was.current;
  });
}

/** What the figure is now: the choices, the renderers' formats, and the one that shows (`own`: a bot's own pick, before the person's). */
export function useFigure(own_?: string): { choices: FigureChoice[]; formats: FormatDecl[]; shown: FigureChoice | undefined; pick: string; ready: boolean } {
  const packs = usePoint(PACKS_POINT);
  const formatEntries = usePoint(FORMATS_POINT);
  const general = useSetting<string>("figure") ?? "";
  const pick = own_ !== undefined && own_ !== "" ? own_ : general;
  const ownRaw = useSetting<string>("ownModels");
  // Made again only when what they come from changes: a new list at every render made everything keyed by them run again.
  const own = useMemo(() => ownModelsOf(ownRaw), [ownRaw]);
  const formats = useMemo(() => formatsOf(formatEntries ?? []), [formatEntries]);
  const choices = useMemo(() => choicesOf(packs ?? [], own), [packs, own]);
  const shown = useMemo(() => chosen(pick, choices, formats), [pick, choices, formats]);
  return { choices, formats, shown, pick, ready: packs !== undefined && formatEntries !== undefined };
}
