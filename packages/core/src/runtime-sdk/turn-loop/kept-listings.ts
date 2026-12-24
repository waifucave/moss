// What each plugin's tool server last answered to "which tools have you", kept across the engine's starts, so a start wakes no plugin only to
// ask it again: `<home>/run/plugins/kept-listings.json`, in the engine's own run folder, signed with the registry's key under a tag of its own.
//
// * An answer counts for the same files alone: its key is the plugin, its version and installed tree (the hash of its files), the server's entry, what
//   the plugin was granted, this engine's version and this environment. A plugin in a development folder, or with no tree hash, is never kept.
// * It is what a plugin that doesn't run is listed by. Once the plugin runs, for whatever reason, it is asked, and its own answer stands
//   (`PluginMcp`); a call to one of its tools waits for that.
// * A file that fails its signature, its parse or its format holds nothing, and every plugin is asked as at a first start.
import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { topPluginIdOf } from "@waifucave/moss-protocol";
import type { Contribution, PluginRegistry } from "../../contracts/plugin-registry";
import { errorCode, queueFileWrite } from "../../file-writes";
import { envelopeMac, envelopeMacMatches, type Envelope } from "../../registry/state";
import { CORE_VERSION } from "../../version";
import type { McpToolDef } from "../../computers/mcp";

const FILE = "kept-listings.json", TAG = "moss/plugin-mcp/kept-listings/1", FORMAT = 1;
/** A larger file is not read: the bundled plugins' listings are some hundred kilobytes. */
const MAX_BYTES = 16 * 1024 * 1024;

export interface KeptListing { tools: McpToolDef[]; instructions?: string; resources?: true }
interface Held { plugin: string; key: string; listing: KeptListing }

/** What an answer of this server is kept under; undefined for one that is never kept. */
export function listingKey(registry: Pick<PluginRegistry, "get">, c: Contribution, environment: string, version: string = CORE_VERSION): string | undefined {
  const record = registry.get(c.pluginId), topId = topPluginIdOf(c.pluginId), top = topId === c.pluginId ? record : registry.get(topId);
  const tree = record?.treeHash || top?.treeHash;
  if (record === undefined || record.dev === true || top?.dev === true || typeof tree !== "string" || tree === "") return undefined;
  return createHash("sha256").update(JSON.stringify([FORMAT, version, environment, c.pluginId, record.version ?? null, tree, c.value, [...(record.granted ?? [])].sort()])).digest("hex");
}

export class KeptListings {
  private constructor(private readonly o: { home: string; macKey: Uint8Array; log?(line: string): void }, private readonly held: Map<string, Held>) {}

  static async open(o: { home: string; macKey: Uint8Array; log?(line: string): void }): Promise<KeptListings> {
    const held = new Map<string, Held>();
    try {
      const path = join(o.home, "run", "plugins", FILE);
      if ((await stat(path)).size <= MAX_BYTES) {
        const env = JSON.parse(await readFile(path, "utf8")) as Envelope;
        if (env !== null && typeof env === "object" && envelopeMacMatches(o.macKey, TAG, FILE, env)) {
          const body = JSON.parse(env.body) as { v?: unknown; servers?: unknown };
          if (body.v === FORMAT && Array.isArray(body.servers)) for (const [server, h] of body.servers as [string, Held][]) held.set(server, h);
        }
      }
    } catch { /* none yet, or none that can be read: each plugin is asked */ }
    return new KeptListings(o, held);
  }

  get(server: string, key: string): KeptListing | undefined {
    const h = this.held.get(server);
    return h?.key === key ? h.listing : undefined;
  }

  /** Keeps an answer; `installed` says which plugins are here still: the others' answers go. */
  put(server: string, plugin: string, key: string, listing: KeptListing, installed: (plugin: string) => boolean): void {
    const { held } = this, had = held.get(server);
    if (had?.key === key && JSON.stringify(had.listing) === JSON.stringify(listing)) return;
    held.set(server, { plugin, key, listing });
    for (const [s, h] of [...held]) if (!installed(h.plugin)) held.delete(s);
    const body = JSON.stringify({ v: FORMAT, servers: [...held] });
    const env: Envelope = { body, gen: 1, mac: envelopeMac(this.o.macKey, TAG, FILE, 1, body) };
    queueFileWrite(join(this.o.home, "run", "plugins", FILE), JSON.stringify(env), { tmp: (p) => `${p}.${process.pid}.tmp`, mode: 0o600, dirMode: 0o700, what: "plugin MCP: the kept listings" })
      .catch((err: unknown) => this.o.log?.(`plugin MCP: what the plugins listed couldn't be kept yet (${errorCode(err)}); it is tried again`));
  }
}

/** The kept listings of `home`, opened once, when they are first asked for. */
export function keptListings(home: string, macKey: () => Promise<Uint8Array>, log?: (line: string) => void): () => Promise<KeptListings> {
  let open: Promise<KeptListings> | undefined;
  return () => open ??= macKey().then((key) => KeptListings.open({ home, macKey: key, ...(log === undefined ? {} : { log }) }));
}
