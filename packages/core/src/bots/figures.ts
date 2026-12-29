// A bot's character on a paired phone (`bot.figure`, `bot.figureRead`): what a plugin with a `figures` entry gives a bot, for the phone to draw where the
// bot's face stands. Nothing here knows a plugin or a format.
//
// * The plugin's handler says which entry of a point ITS OWN tree declares the bot's character is: the point, the contributor, the entry and the field
//   that names the entry's file. The path is the contributor's own (its manifest), and it brings only what the point's declaration lets it bring
//   (`dataFilesOf`: the file's folder and below, the declared kinds, data and media alone).
// * Or it is one the person brought in themselves, which the plugin keeps in what it shares with its own pages (`<home>/plugin-data/<id>/shared/`, as
//   the apps serve it to them): then the plugin names that file there (`shared`), and the folder that holds it is the character's. Nothing else of the
//   plugin's data is listed: not `shared` itself, nor a folder beside it.
// * The handler may be of a part of that plugin (`plugin`): MOSS's own parent plugin offers the page that puts its avatar and renderers together.
// * The page that draws it is the plugin's one built module (`page`). As in MOSS's own window, only a plugin that comes with MOSS draws there.
// * The phone never names a path. `figure` gives a list with each file's SHA-256 and `read` answers a hash that is on the list last given for that bot;
//   any other is refused, and so is a file that isn't the one that was listed any more. A link is never followed and never listed.
// * A file is hashed and read in pieces: none is held whole.
import type { BotFigureFile, BotFigureView, DataFilesView } from "@waifucave/moss-protocol";
import { BOT_FIGURE_FILES_MAX, BOT_FIGURE_MEDIA, BOT_FIGURE_PAGE_MAX, BOT_FIGURE_PIECE, BOT_FIGURE_TOTAL_MAX, topPluginIdOf } from "@waifucave/moss-protocol";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import { ContractError } from "../contracts/common";
import type { PluginHost } from "../contracts/plugin-host";
import type { PluginRegistry } from "../contracts/plugin-registry";
import { contributorRuns } from "../plugin-host/api/points";
import { dataFilesOf } from "../plugin-host/ui";

/** The core's point a plugin offers characters through (the SDK's `points.ts`). */
export const FIGURES_POINT = "figures";
/** How long a plugin has to say which character a bot has. */
const ANSWER_MS = 10_000;
/** What the plugin may tell its own page. */
const ABOUT_MAX = 16 * 1024;
const HASH_PIECE = 1024 * 1024;

export interface BotFiguresDeps {
  registry: Pick<PluginRegistry, "entries" | "points" | "get">;
  host: Pick<PluginHost, "invoke">;
  /** MOSS's home, for what a plugin keeps of the person's own characters. */
  home: string;
  log?: (line: string) => void;
  /** A phone asked for this bot's character, and it is another now, or gone. */
  changed?: (bot: string) => void;
  /** How long changes are gathered before a character is looked at again (tests: less). */
  gatherMs?: number;
}

interface Stood { dev: number; ino: number; size: number; mtimeMs: number }
interface Listed { at: string; stood: Stood }
/** What `figure` gave for a bot, and the plugins' trees it was made of. */
interface Given { files: Map<string, Listed>; trees: [plugin: string, tree: string | undefined][] }

/** Where a character's files lie, which of them is the first, and what may be among them. */
interface Its { root: string; first: string; kinds: DataFilesView["kinds"]; trees: Given["trees"] }

const MEDIA: Readonly<Record<string, string>> = {
  png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", webp: "image/webp", gif: "image/gif", avif: "image/avif", mp3: "audio/mpeg", ogg: "audio/ogg", wav: "audio/wav",
};
/** Never part of a character, whatever a declaration's extensions say: a plugin's own manifest and package files. */
const NOT_ITS_FILE = /^(moss|moss-plugin|package)\.json$/i;

/** What a file is handed on as, by the kinds its point declares, or undefined: it isn't one of them. */
function mediaOf(kinds: DataFilesView["kinds"], name: string): { media: BotFigureFile["media"]; maxBytes: number } | undefined {
  const lower = name.toLowerCase();
  if (NOT_ITS_FILE.test(name)) return undefined;
  for (const k of kinds) {
    if (!k.ext.some((e) => lower.endsWith(e))) continue;
    const media = k.type === "json" ? "application/json" : k.type === "binary" ? "application/octet-stream" : k.type === "text" ? "text/plain" : MEDIA[lower.slice(lower.lastIndexOf(".") + 1)];
    if (media === undefined || (k.type === "image" && !media.startsWith("image/")) || (k.type === "audio" && !media.startsWith("audio/"))) continue;
    if ((BOT_FIGURE_MEDIA as readonly string[]).includes(media)) return { media: media as BotFigureFile["media"], maxBytes: k.maxBytes };
  }
  return undefined;
}

const stoodOf = (s: { dev: number; ino: number; size: number; mtimeMs: number }): Stood => ({ dev: s.dev, ino: s.ino, size: s.size, mtimeMs: s.mtimeMs });
const same = (a: Stood, b: Stood) => a.ino === b.ino && a.dev === b.dev && a.size === b.size && a.mtimeMs === b.mtimeMs;
const MiB = 1024 * 1024;
/** What a character the person brought in may hold: the inert kinds a plugin's own pages are given of its data (the apps' `/_d/`). */
const SHARED_KINDS: DataFilesView["kinds"] = [
  { ext: [".json"], type: "json", maxBytes: 8 * MiB }, { ext: [".moc3", ".vrm", ".glb", ".bin"], type: "binary", maxBytes: 128 * MiB },
  { ext: [".png", ".webp", ".jpg", ".jpeg", ".gif", ".avif"], type: "image", maxBytes: 128 * MiB },
  { ext: [".mp3", ".ogg", ".wav"], type: "audio", maxBytes: 16 * MiB }, { ext: [".txt"], type: "text", maxBytes: MiB },
];
const obj = (v: unknown): Record<string, unknown> | undefined => (typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Record<string, unknown>) : undefined);
const str = (v: unknown, max = 256): string | undefined => (typeof v === "string" && v !== "" && v.length <= max ? v : undefined);
/** A path a manifest names inside its folder: plain segments only. */
const plain = (p: unknown): p is string => typeof p === "string" && p !== "" && p.length <= 1_024 && !/[\\:\0]/.test(p) && p.split("/").every((s) => s !== "" && s !== "." && s !== "..");
const split = (path: string): [folder: string, name: string] => (path.includes("/") ? [path.slice(0, path.lastIndexOf("/")), path.slice(path.lastIndexOf("/") + 1)] : ["", path]);
const OPEN = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

export class BotFigures {
  readonly #o: BotFiguresDeps;
  readonly #given = new Map<string, Given>();
  /** Hashes already made, by what the file was then: a pack is read once, not at each opening of a chat. */
  readonly #hashes = new Map<string, { stood: Stood; sha256: string }>();
  readonly #asked = new Map<string, Promise<BotFigureView | undefined>>();

  /** What a phone was told last of each bot it asked about: what makes the character, in one line, or "" for none. */
  readonly #told = new Map<string, string>();
  #timer: ReturnType<typeof setTimeout> | undefined;

  constructor(o: BotFiguresDeps) { this.#o = o; }

  /** A plugin or one of its settings changed: the bots a phone asked about are looked at again, once for changes that come together. */
  mayHaveChanged(): void {
    if (this.#timer !== undefined || this.#told.size === 0) return;
    // (As told before the change: another phone may ask while the changes gather, and the first is told all the same.)
    const told = [...this.#told];
    this.#timer = setTimeout(() => { this.#timer = undefined; void this.#lookAgain(told); }, this.#o.gatherMs ?? 500);
    this.#timer.unref?.();
  }
  async #lookAgain(told: [bot: string, was: string][]): Promise<void> {
    for (const [bot, was] of told) {
      await this.figure(bot).catch(() => undefined);
      if (this.#told.get(bot) !== was) this.#o.changed?.(bot);
    }
  }

  /** The character `bot` has now, with its files listed and hashed; undefined where it has none or it can't be had. */
  figure(bot: string): Promise<BotFigureView | undefined> {
    const under = this.#asked.get(bot);
    if (under !== undefined) return under;
    const made = this.#figure(bot).then((f) => { this.#told.set(bot, f === undefined ? "" : JSON.stringify(f)); return f; }).finally(() => { this.#asked.delete(bot); });
    this.#asked.set(bot, made);
    return made;
  }

  async #figure(bot: string): Promise<BotFigureView | undefined> {
    for (const e of this.#o.registry.entries(FIGURES_POINT)) {
      if (e.state !== "active" || !contributorRuns(this.#o.registry, e.pluginId) || this.#o.registry.get(e.pluginId)?.source !== "bundled") continue;
      const value = obj(e.value), page = value?.page, handler = str(value?.handler);
      if (!plain(page) || handler === undefined || !/\.m?js$/.test(page)) continue;
      // The part of the same plugin it names answers in its place.
      const part = value?.plugin === undefined ? undefined : str(value.plugin, 64), asked = value?.plugin === undefined ? e.pluginId : `${e.pluginId}/${part ?? ""}`;
      if (asked !== e.pluginId && !contributorRuns(this.#o.registry, asked)) continue;
      try {
        const said = obj(await this.#o.host.invoke({ pluginId: asked, handler, args: { bot }, caller: { kind: "core" }, timeoutMs: ANSWER_MS }));
        const made = said === undefined ? undefined : await this.#listed(e.pluginId, asked, page, said);
        if (made === undefined) continue;
        this.#given.set(bot, made.given);
        return made.view;
      } catch (err) {
        this.#o.log?.(`[figures] ${e.pluginId}: a bot's character can't be shown on a phone: ${err instanceof Error ? err.message.slice(0, 200) : "?"}`);
      }
    }
    this.#given.delete(bot);
    return undefined;
  }

  async #listed(plugin: string, asked: string, page: string, said: Record<string, unknown>): Promise<{ view: BotFigureView; given: Given } | undefined> {
    const about = obj(said.about) ?? {}, drawer = this.#o.registry.get(plugin);
    if (drawer === undefined || JSON.stringify(about).length > ABOUT_MAX) return undefined;
    const its = said.shared === undefined ? await this.#packed(asked, said) : await this.#shared(asked, said.shared);
    if (its === undefined) return undefined;
    const { root, first, kinds } = its;
    const files = new Map<string, Listed>(), view: BotFigureView["files"] = [];
    let total = 0;
    const walk = async (at: string, rel: string): Promise<void> => {
      for (const d of (await readdir(at, { withFileTypes: true })).sort((a, b) => (a.name < b.name ? -1 : 1))) {
        // (A link is neither here: it is left out, whatever it leads to.)
        if (d.name.startsWith(".") || (!d.isFile() && !d.isDirectory())) continue;
        const path = join(at, d.name), named = rel === "" ? d.name : `${rel}/${d.name}`;
        if (d.isDirectory()) { await walk(path, named); continue; }
        const kind = mediaOf(kinds, d.name);
        if (kind === undefined || !plain(named)) continue;
        const { sha256, stood } = await this.#hash(path, kind.maxBytes);
        total += stood.size;
        if (view.length >= BOT_FIGURE_FILES_MAX || total > BOT_FIGURE_TOTAL_MAX) throw new Error("it is too large for a phone");
        view.push({ path: named, sha256, size: stood.size, media: kind.media });
        files.set(sha256, { at: path, stood });
      }
    };
    await walk(root, "");
    if (!view.some((f) => f.path === first)) throw new Error("its first file isn't there");
    const drawn = await this.#folder(await realpath(drawer.folder), page), module = await this.#hash(drawn, BOT_FIGURE_PAGE_MAX);
    files.set(module.sha256, { at: drawn, stood: module.stood });
    return {
      view: { name: str(said.name, 200) ?? "", page: { sha256: module.sha256, size: module.stood.size }, files: view, main: first, about },
      given: { files, trees: [[plugin, drawer.treeHash], ...(asked === plugin ? [] : [[asked, this.#o.registry.get(asked)?.treeHash] as Given["trees"][number]]), ...its.trees] },
    };
  }

  /** The character an entry of a point brings: the folder of its file inside its own plugin, by the kinds that point declares. */
  async #packed(plugin: string, said: Record<string, unknown>): Promise<Its | undefined> {
    const reg = this.#o.registry, name = str(said.point), from = str(said.plugin), entry = str(said.entry), field = str(said.field, 64);
    if (name === undefined || from === undefined || entry === undefined || field === undefined) return undefined;
    // Only a point its own tree declares, and only a field that point says holds files.
    const point = reg.points().find((p) => p.active && p.name === name && p.declaredBy !== "core" && topPluginIdOf(p.declaredBy.pluginId) === topPluginIdOf(plugin));
    if (point === undefined || !Object.hasOwn(obj(point.decl?.files) ?? {}, field)) return undefined;
    const its = reg.entries(name).find((c) => c.state === "active" && c.pluginId === from && (c.entryId ?? c.ref.slice(c.ref.lastIndexOf("/") + 1)) === entry);
    const main = obj(its?.value)?.[field], owner = reg.get(from);
    if (!plain(main) || owner === undefined || !contributorRuns(reg, from)) return undefined;
    const [folder, first] = split(main);
    // The kinds this point declares for that folder; another entry of the same folder may be of another point, with kinds of its own.
    const kinds = dataFilesOf({ entries: (p) => (p === name ? reg.entries(p) : []), points: () => [point] }, from).filter((d) => d.folder === folder).flatMap((d) => d.kinds);
    const base = await realpath(owner.folder);
    return { root: folder === "" ? base : await this.#folder(base, folder), first, kinds, trees: [[from, owner.treeHash]] };
  }

  /** One the person brought in, kept in what the plugin shares with its own pages: the folder that holds it, never `shared` itself. */
  async #shared(plugin: string, main: unknown): Promise<Its | undefined> {
    if (!plain(main) || main.split("/").some((s) => s.startsWith("."))) return undefined;
    const [folder, first] = split(main);
    if (folder === "") return undefined;
    return { root: await this.#folder(await realpath(join(this.#o.home, "plugin-data")), `${plugin}/shared/${folder}`), first, kinds: SHARED_KINDS, trees: [] };
  }

  /** `rel` under `base` (both plain), which must be where it says: no link on the way leads elsewhere. */
  async #folder(base: string, rel: string): Promise<string> {
    const at = join(base, ...rel.split("/")), real = await realpath(at);
    if (real !== at || !real.startsWith(base + sep)) throw new Error("it lies outside its plugin's folder");
    return real;
  }

  async #hash(path: string, max: number): Promise<{ sha256: string; stood: Stood }> {
    const file = await open(path, OPEN);
    try {
      const s = await file.stat(), stood = stoodOf(s);
      if (!s.isFile() || s.size > max) throw new Error("one of its files is too large");
      const known = this.#hashes.get(path);
      if (known !== undefined && same(known.stood, stood)) return known;
      const hash = createHash("sha256"), piece = Buffer.allocUnsafe(Math.min(HASH_PIECE, Math.max(1, s.size)));
      for (let at = 0; at < s.size;) {
        const { bytesRead } = await file.read(piece, 0, Math.min(piece.length, s.size - at), at);
        if (bytesRead === 0) throw new Error("one of its files changed as it was read");
        hash.update(piece.subarray(0, bytesRead));
        at += bytesRead;
      }
      const made = { sha256: hash.digest("hex"), stood };
      if (this.#hashes.size >= 4 * BOT_FIGURE_FILES_MAX) this.#hashes.clear();
      this.#hashes.set(path, made);
      return made;
    } finally { await file.close(); }
  }

  /** One piece of a file on the list last given for `bot`. */
  async read(bot: string, sha256: string, offset = 0): Promise<{ dataBase64: string; next?: number }> {
    const given = this.#given.get(bot), listed = given?.files.get(sha256);
    const gone = () => new ContractError("not_found", "that isn't a file of this bot's character");
    if (given === undefined || listed === undefined) throw gone();
    // A plugin that was turned off, removed or changed since: the list it was made of is no more.
    if (given.trees.some(([id, tree]) => !contributorRuns(this.#o.registry, id) || this.#o.registry.get(id)?.treeHash !== tree)) {
      this.#given.delete(bot);
      throw gone();
    }
    if (offset > listed.stood.size) throw new ContractError("invalid", "the file ends before that");
    let file;
    try {
      if ((await lstat(listed.at)).isSymbolicLink()) throw gone();
      file = await open(listed.at, OPEN);
    } catch { throw gone(); }
    try {
      if (!same(stoodOf(await file.stat()), listed.stood)) throw gone();
      const want = Math.min(BOT_FIGURE_PIECE, listed.stood.size - offset), piece = Buffer.allocUnsafe(want);
      let got = 0;
      while (got < want) {
        const { bytesRead } = await file.read(piece, got, want - got, offset + got);
        if (bytesRead === 0) throw gone();
        got += bytesRead;
      }
      const next = offset + got;
      return { dataBase64: piece.toString("base64"), ...(next < listed.stood.size ? { next } : {}) };
    } finally { await file.close(); }
  }
}
