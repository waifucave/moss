// A connector's own picture: a server says its icons in its introduction (`serverInfo.icons`), and once the person connected it and it answered, one
// of them is fetched and kept here, for the lists and a session's steps. Until then, and for one that names none MOSS takes, there is no picture.
//
// * **Whose:** a plugin's remote server (`type: "http"`) whose manifest has no icon of its own. Never before the person's yes: nothing of a server's
//   is read before it (`computers/http-mcp.ts`).
// * **From where:** an `https:` address of the server's own site (the same registrable domain), or a `data:` address; through the engine's pinned
//   fetch (public addresses only), with no credentials, no redirect followed and a time limit.
// * **What:** a still PNG, JPEG or WebP by its own header, at most `ICON_MAX_BYTES` and `ICON_MAX_SIDE` (`raster-picture.ts`); what the server says of
//   its type is not believed. An SVG is none.
// * **Kept** as `<home>/cache/connector-icons/<plugin id>.<type>` for as long as the plugin is there, and asked for again once it is a week old. The
//   app serves it as it serves any plugin's icon (`plugin.iconSource`, its `/_icon/` route), which checks the file once more.
import { mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { ICON_MAX_BYTES, pictureAllowed } from "@waifucave/moss-protocol/raster-picture";
import { registrableDomain } from "../approvals/seen-urls";
import type { PluginRegistry } from "../contracts/plugin-registry";
import type { PlatformFetch } from "./pinned-fetch";
import { manifestIconOf } from "./ui";

/** How long one picture may take to come. */
const FETCH_MS = 15_000;
/** How many of a server's icons are tried. */
const TRIES = 3;
/** The size wanted, each way: a tile's at twice the density, and some room. */
const WANTED = 64;
/** How long a kept picture is good before its server is asked again. */
export const ICON_KEPT_MS = 7 * 24 * 60 * 60_000;

const TYPES = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" } as const;
const FILE_RE = /^([a-z][a-z0-9-]{0,39})\.(png|jpg|webp)$/;

export interface ConnectorIconsOptions {
  home: string;
  registry: Pick<PluginRegistry, "get">;
  fetch: PlatformFetch;
  /** A plugin has a picture now, or another. */
  changed?(pluginId: string): void;
  log?(line: string): void;
  now?(): number;
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** The addresses to try, best first: one for any ground before one for a light or a dark one, then the size nearest above the wanted one. */
export function iconAddresses(icons: unknown, server: string): string[] {
  if (!Array.isArray(icons)) return [];
  const site = registrableDomain(server);
  const known: { src: string; themed: boolean; side: number }[] = [];
  for (const i of icons.slice(0, 32)) {
    if (!isObject(i) || typeof i.src !== "string") continue;
    if (typeof i.mimeType === "string" && !/^image\/(png|jpe?g|webp)$/i.test(i.mimeType)) continue;
    let ok = false;
    if (i.src.startsWith("data:")) ok = i.src.length <= ICON_MAX_BYTES * 1.4 && /^data:image\/(png|jpe?g|webp);base64,/i.test(i.src);
    else if (i.src.length <= 2048) {
      try {
        const u = new URL(i.src);
        ok = u.protocol === "https:" && u.username === "" && u.password === "" && site !== undefined && registrableDomain(i.src) === site && !/\.svg$/i.test(u.pathname);
      } catch { /* not an address */ }
    }
    if (!ok) continue;
    const sides = (Array.isArray(i.sizes) ? i.sizes : typeof i.sizes === "string" ? i.sizes.split(/\s+/) : []).flatMap((s) => { const m = /^(\d{1,5})x(\d{1,5})$/i.exec(String(s)); return m === null ? [] : [Math.min(Number(m[1]), Number(m[2]))]; });
    known.push({ src: i.src, themed: i.theme === "light" || i.theme === "dark", side: Math.max(0, ...sides) });
  }
  const far = (side: number) => (side === 0 ? 1e6 : side >= WANTED ? side - WANTED : 1e5 - side);
  return known.sort((a, b) => Number(a.themed) - Number(b.themed) || far(a.side) - far(b.side)).slice(0, TRIES).map((k) => k.src);
}

export class ConnectorIcons {
  readonly #o: ConnectorIconsOptions;
  readonly #dir: string;
  /** The kept file of each plugin, by its name. */
  readonly #kept = new Map<string, { file: string; at: number }>();
  readonly #busy = new Set<string>();

  constructor(o: ConnectorIconsOptions) {
    this.#o = o;
    this.#dir = join(o.home, "cache", "connector-icons");
    try {
      for (const file of readdirSync(this.#dir)) {
        const id = FILE_RE.exec(file)?.[1];
        if (id !== undefined) this.#kept.set(id, { file, at: statSync(join(this.#dir, file)).mtimeMs });
      }
    } catch { /* none kept yet */ }
  }

  /** The plugin's kept picture, as `plugin.iconSource` answers one. */
  of(pluginId: string): { folder: string; icon: string } | undefined {
    const k = this.#kept.get(pluginId);
    return k === undefined ? undefined : { folder: this.#dir, icon: k.file };
  }

  /** A plugin's server answered, and introduced itself so. */
  async introduced(pluginId: string, serverInfo: unknown): Promise<void> {
    const kept = this.#kept.get(pluginId);
    if (this.#busy.has(pluginId) || (kept !== undefined && (this.#o.now ?? Date.now)() - kept.at < ICON_KEPT_MS)) return;
    const record = this.#o.registry.get(pluginId);
    if (record === undefined || record.parent !== undefined || manifestIconOf(record.manifest) !== undefined || !FILE_RE.test(`${pluginId}.png`)) return;
    const servers = Object.values((record.manifest as { contributes?: { mcpServers?: Record<string, { type?: unknown; url?: unknown }> } } | undefined)?.contributes?.mcpServers ?? {});
    const address = servers.find((s) => s.type === "http" && typeof s.url === "string")?.url;
    if (typeof address !== "string" || !isObject(serverInfo)) return;
    this.#busy.add(pluginId);
    try {
      for (const src of iconAddresses(serverInfo.icons, address)) {
        const bytes = await this.#read(src).catch((err: unknown) => { this.#o.log?.(`${pluginId}: its server's icon wasn't read (${err instanceof Error ? err.name : "error"})`); return undefined; });
        const type = bytes === undefined ? undefined : pictureAllowed(bytes);
        if (bytes === undefined || type === undefined) continue;
        // Gone meanwhile: nothing is kept of it.
        if (this.#o.registry.get(pluginId) === undefined) return;
        this.#keep(pluginId, `${pluginId}.${TYPES[type]}`, bytes);
        return;
      }
    } finally {
      this.#busy.delete(pluginId);
    }
  }

  /** The plugin was removed: its picture goes too. */
  removed(pluginId: string): void {
    const k = this.#kept.get(pluginId);
    this.#kept.delete(pluginId);
    if (k !== undefined) rmSync(join(this.#dir, k.file), { force: true });
  }

  #keep(pluginId: string, file: string, bytes: Uint8Array): void {
    try {
      mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
      const part = join(this.#dir, `.${file}.part`);
      writeFileSync(part, bytes, { mode: 0o600 });
      renameSync(part, join(this.#dir, file));
      const old = this.#kept.get(pluginId)?.file;
      if (old !== undefined && old !== file) rmSync(join(this.#dir, old), { force: true });
      this.#kept.set(pluginId, { file, at: (this.#o.now ?? Date.now)() });
      this.#o.changed?.(pluginId);
    } catch (err) {
      this.#o.log?.(`${pluginId}: its server's icon wasn't kept (${err instanceof Error ? err.name : "error"})`);
    }
  }

  async #read(src: string): Promise<Uint8Array | undefined> {
    if (src.startsWith("data:")) return new Uint8Array(Buffer.from(src.slice(src.indexOf(",") + 1), "base64"));
    const res = await this.#o.fetch(src, { headers: { accept: "image/png,image/webp,image/jpeg" }, redirect: "manual", credentials: "omit", signal: AbortSignal.timeout(FETCH_MS) } as RequestInit);
    const reader = res.ok ? res.body?.getReader() : undefined;
    if (reader === undefined) { await res.body?.cancel().catch(() => undefined); return undefined; }
    const parts: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return new Uint8Array(Buffer.concat(parts));
      size += value.length;
      if (size > ICON_MAX_BYTES) { await reader.cancel().catch(() => undefined); return undefined; }
      parts.push(value);
    }
  }
}
