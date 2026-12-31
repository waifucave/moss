// The synced plugin list's record and file shapes (`synced-list.ts`), apart so the registry's records (`state.ts`) read
// them without the install code.
import { z } from "zod";
import { AnyPluginId, BotId, ComputerName, DeviceId, PluginPlace, PluginProvenance, Scope, SemverVersion, TopPluginId, TreeHash, WrapKind } from "@waifucave/moss-protocol";

/** The most computers one target names, and the most targets, switches or scopes one record holds. */
const MAX_COMPUTERS = 256;
const MAX_KEYS = 1024;

const bounded = <T extends z.ZodTypeAny>(v: T) => z.record(z.string().max(200), v).refine((r) => Object.keys(r).length <= MAX_KEYS, "too many entries");

/** One plugin's record in the synced list. Loose (the record, its index/npm sources and its OK alike): a field
 *  a newer build adds is kept and passed on unchanged, never a reason to skip the plugin. */
export const SyncedPluginSchema = z.looseObject({
  v: z.literal(1),
  source: z.enum(["bundled", "index", "npm", "local", "wrapped"]),
  /** Absent for a bundled plugin, whose tree is the app's own on each computer. */
  version: SemverVersion.optional(),
  treeHash: TreeHash.optional(),
  index: z.looseObject({ url: z.string().url().max(2048), version: SemverVersion }).optional(),
  npm: z.looseObject({ name: z.string().min(1).max(214), version: SemverVersion }).optional(),
  /** Who installed it, for its OK card's "from" line here. */
  by: z.enum(["user-app", "user-terminal", "bot", "plugin"]).optional(),
  bot: BotId.optional(),
  plugin: AnyPluginId.optional(),
  /** Who asked for it, when it wasn't the person (`PluginProvenance.wanted`), so its card and its page say so on every environment. */
  wanted: PluginProvenance.shape.wanted.catch(undefined),
  /** A wrapped plugin's kind of item (never the paths it reads on the computer that wrapped it). */
  wrappedFrom: WrapKind.optional(),
  enabled: z.boolean(),
  /** Its children's switches, and `<id>#app` for parts beside a bot, by id. */
  switches: bounded(z.boolean()).optional(),
  /** The user's scope overrides (`plugin.setScope`), by plugin id (the top's or a child's). */
  scopes: bounded(Scope).optional(),
  /** The user's choices of where a plugin's servers are used from (`plugin.setPlace`), by plugin id (the top's or a child's). */
  places: bounded(PluginPlace).optional(),
  /** The computers each local server (by its name) or `*` (the host half's `chosen` computers) runs on, by plugin id. */
  computers: bounded(bounded(z.array(ComputerName).max(MAX_COMPUTERS))).optional(),
  /** The person's yes for this exact tree, given on one of their computers: "OK'd for `treeHash` on `device`". The only
   *  thing about an OK that travels (never a refusal, a held card or the OK's snapshot). A computer counts it only when
   *  the files it holds hash to `treeHash` here and `device` is a computer of the person's now (`synced-list.ts`). */
  ok: z.looseObject({ treeHash: TreeHash, device: DeviceId }).optional(),
  /** The devices that opted this plugin out: nothing of it is installed there. */
  optedOut: z.array(DeviceId).max(MAX_COMPUTERS).optional(),
  /** Its place in the list; ties go by id. */
  rank: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
});
export type SyncedPlugin = z.infer<typeof SyncedPluginSchema>;

/** `synced.json` (signed with the registry's records, `state.ts`): each record as this computer last wrote or received
 *  it, and whether it is in place here (`here`: installed here at its tree, or bundled here), and the tree held back (`heldAt`). */
export const SyncedListSchema = z.looseObject({
  v: z.literal(1),
  plugins: z.record(TopPluginId, z.looseObject({
    value: SyncedPluginSchema, here: z.literal(true).optional(),
    /** This computer's tree when it held the record's other tree back (`synced-list.ts`): while its tree is still this
     *  one, it publishes its switches and scopes under the record's tree, never its own older one. */
    heldAt: TreeHash.optional(),
    /** The computer that sent the record here last: where a local plugin is copied from when this computer applies it
     *  on its own (opted back in here). */
    from: DeviceId.optional(),
    /** The computer that wrote the record (it may differ from `from`): where a local plugin's update is copied from first. */
    writer: DeviceId.optional(),
    /** The OK this computer holds for `treeHash` because the record carried it (never one given here): the computer it came
     *  from, for the Plugins page's "OK'd on <computer>". Valid while the plugin's OK here is still for that tree. */
    okFrom: z.looseObject({ treeHash: TreeHash, device: DeviceId }).optional(),
  }))
    .refine((r) => Object.keys(r).length <= 10_000, "too many plugins"),
});
export type SyncedListFile = z.infer<typeof SyncedListSchema>;
