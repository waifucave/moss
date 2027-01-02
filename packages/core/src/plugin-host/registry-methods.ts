// The app's and the CLI's plugin methods (`plugin.*`, spec §5.1, §5.6): the registry's records as the protocol's views,
// the user's switch, restart and logs, the adult confirmation, development folders and removing a plugin.
//
// `plugin.install` installs from a folder on disk (`install-folder.ts`), and `plugin.dev.add` from the app raises its
// sealed card (a sensitive change; in the user's own terminal it applies).
//
// Not served here yet, each refused with why (and listed in the PR): `plugin.install` from an index, npm or a wrapped
// item, `plugin.update` and `plugin.index.*` (no index client or npm installer on main), `plugin.pin`,
// `plugin.setComputers` without the synced plugin list (`registry/synced-list.ts`, given as `pluginList`),
// `plugin.renameFolder` (a found folder is named by its manifest's id today), and `plugin.setEnabled`'s `bots` (a
// plugin's `when.bot` override).
// `plugin.auth.*` are lane A's.
import { CORE_VERSION } from "../version";
import { verbs } from "../approvals/verbs";
import { keptWish, wishNow } from "../approvals/wanted-by";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve, sep } from "node:path";
import { PLUGINS_METHODS, PluginDetail, PluginSummary, topPluginIdOf, type InstallSource, type PluginProvenance } from "@waifucave/moss-protocol";
import { ContractError } from "../contracts/common";
import { isCrashStop, type PluginHost } from "../contracts/plugin-host";
import type { PluginRecord, PluginRegistry } from "../contracts/plugin-registry";
import { placeShown } from "../computers/plugin-place";
import type { SecretStore } from "../contracts/secret-store";
import type { OpenedRegistry } from "../registry/open";
import { toMethodError, handler, requireUser, type MethodHandler } from "../rpc/handler";
import { isPhoneCaller } from "../rpc/phone-door";
import { pluginPath } from "./paths";
import { onCardYes } from "./card-yes";
import { manifestIconOf } from "./ui";
import { installFromFolder, installStagingDir } from "../registry/install-folder";
import { httpsUrl, type IndexClient } from "../registry/indexes/client";
import { installFromIndex } from "../registry/indexes/install";
import { installFromNpm } from "../registry/indexes/npm";
import type { PluginUpdater } from "../registry/indexes/update";
import { readReviewTree, REVIEW_CHANGED, type PluginReviews, type ReviewTree } from "../registry/plugin-review";
import { folderTreeHash } from "../registry/tree";
import { manifestPathIn } from "../old-names";
import { homedir } from "node:os";
import { connectorAt, connectorList, macPart, partList, setUpList } from "../registry/connector-list";
import { installWrapped } from "../registry/wrap";
import { DataFolderBusy, forgetRemovedPlugin, hasRemovingMark, removingMarkIsBound, pendingRemovals, RemovalIncomplete, settleMarkedRemoval } from "../registry/leftovers";
import { redactReadText } from "../computer-use/browser/http-read";
import { namedHere } from "../links/away";
import { REDACTED } from "../computer-use/browser/page-runtime/redact";
import type { CardOpener } from "../devices/rpc";
import { realpathSync, statSync } from "node:fs";
import { PluginSecretFiles } from "../registry/secret-files";
import { nameInLine } from "../approvals/title-name";
import { filePluginSettings } from "./api/settings";

/** The exact address the engine will save and fetch, after the person's answer. */
export function phoneIndexCard(address: string): Parameters<CardOpener>[0] {
  return {
    kind: "change", origin: "user", computers: [], effect: "other", change: "core-setting", options: verbs("Add", "Not now"),
    words: { title: "Add a plugin index?", does: "save this address and check it for plugins on this environment", acts: ["detail"] },
    fields: {
      title: { type: "text", text: "Add this plugin index?" },
      detail: { type: "list", items: [address, "Installing a plugin from this index needs its own approval."] },
    },
  };
}

/** The last `n` lines of a plugin's log (`<home>/logs/plugins/<id>.log`). */
export function pluginLogTail(home: string, pluginId: string, n: number): string[] {
  let text: string;
  try {
    text = readFileSync(`${pluginPath(join(home, "logs", "plugins"), pluginId)}.log`, "utf8");
  } catch {
    return [];
  }
  const lines = text.split("\n").filter((l) => l !== "");
  return lines.slice(Math.max(0, lines.length - n)).map((l) => l.slice(0, 4000));
}

/** What the person does by hand first, as its manifest's `guide` says it, and whether macOS asks. */
function setUpOf(r: PluginRecord): Pick<PluginSummary, "setUp" | "macAsks"> {
  if (macPart(r.id) !== undefined) return process.platform === "darwin" ? { macAsks: true } : {};
  const m = (r.manifest ?? {}) as { guide?: NonNullable<PluginSummary["setUp"]>["steps"]; contributes?: { mcpServers?: Record<string, { oauth?: unknown }>; models?: unknown[] } };
  // A model provider with steps of its own (Claude on Google Cloud) is no connector: no card names it, and it goes by its own id.
  const connector = setUpList([r])[0]?.id ?? (Array.isArray(m.contributes?.models) ? r.id : undefined);
  if (connector === undefined || m.guide === undefined) return {};
  const signIn = Object.values(m.contributes?.mcpServers ?? {}).some((s) => s.oauth !== undefined);
  return { setUp: { steps: m.guide, connector, ...(signIn ? { signIn: true as const } : {}) } };
}

/** A listed description's length, per language. */
const DESCRIPTION_MAX = 500;

export function summaryOf(r: PluginRecord, kept?: string, registry?: Pick<PluginRegistry, "get">): PluginSummary {
  // The bundled `moss` tree is the app itself: its version is the app's (the generated VERSION), not its manifests'
  // unset "0.0.0".
  const app = r.source === "bundled" && topPluginIdOf(r.id) === "moss" && (r.manifest as { version?: unknown } | undefined)?.version === undefined;
  // Its description only when it's text (a string, or a table with `en`), each language cut to DESCRIPTION_MAX: a
  // manifest that isn't valid lists still, and the list stays small (the page shows one line).
  const d = (r.manifest as { description?: unknown } | undefined)?.description;
  const description = typeof d === "string"
    ? d.slice(0, DESCRIPTION_MAX)
    : typeof d === "object" && d !== null && typeof (d as { en?: unknown }).en === "string" && Object.values(d).every((v) => typeof v === "string")
      ? Object.fromEntries(Object.entries(d as Record<string, string>).map(([k, v]) => [k, v.slice(0, DESCRIPTION_MAX)]))
      : undefined;
  // Its own icon (from its manifest, a path inside its folder): the app serves it as a picture only.
  // One with none has the one its server gave, once it is connected (`connector-icons.ts`).
  const icon = pictured(r) ? manifestIconOf(r.manifest) ?? kept : undefined;
  const place = registry === undefined ? undefined : placeShown(registry, r);
  return PluginSummary.parse({ ...r, ...setUpOf(r), ...(place === undefined ? {} : { place }), ...(app ? { version: CORE_VERSION } : {}), ...(description !== undefined ? { description } : {}), ...(icon !== undefined ? { icon } : {}) });
}

/** Whose picture is shown: a top plugin's, and a part's of MOSS's own tree (OpenSky's page has its logo). */
const pictured = (r: Pick<PluginRecord, "parent" | "source">): boolean => r.parent === undefined || r.source === "bundled";

function detailOf(r: PluginRecord, home: string, pinned = false, computers?: Record<string, string[]>, okFrom?: string, kept?: string, phone = false, registry?: Pick<PluginRegistry, "get">): PluginDetail {
  const manifest = (r.manifest ?? {}) as Record<string, unknown>;
  const helper = (manifest.helper ?? {}) as { permissions?: string[] };
  return PluginDetail.parse({
    ...summaryOf(r, kept, registry),
    manifest: phone ? {} : manifest,
    provenance: phone ? { by: r.provenance.by, at: r.provenance.at } : r.provenance,
    capabilities: [...r.granted],
    networkHosts: r.granted.filter((c) => c.startsWith("network:")).map((c) => c.slice("network:".length)).filter((h) => h !== ""),
    helperPermissions: [...(helper.permissions ?? [])],
    issues: phone ? [] : [...r.issues],
    logTail: phone ? [] : pluginLogTail(home, r.id, 200),
    ...(computers !== undefined ? { computers } : {}),
    ...(okFrom !== undefined ? { okFrom } : {}),
    pinned,
  });
}

/** A development folder's real path, checked before its card is raised: the card names what will load. */
function devFolderCheck(path: string): string {
  let real: string;
  try {
    real = realpathSync(path);
  } catch {
    throw new ContractError("invalid", `${path} doesn't exist`);
  }
  if (!statSync(real).isDirectory() || !existsSync(manifestPathIn(real))) throw new ContractError("invalid", `${real} has no moss.json`);
  return real;
}

/** What a renew card's yes says when the folder's 24 hours ended while it waited. */
export const EXPIRED_DEV_FOLDER = "This folder's 24 hours had already ended; add it again from Plugins › Add.";

const notServed = (what: string, why: string): never => {
  throw new ContractError("refused", `${what} isn't served on this environment yet: ${why}`);
};

export { forgetRemovedPlugin } from "../registry/leftovers";

/** A component's install (`plugins.install`): the user's install door, the asking plugin its provenance. */
export type PersonInstallDoor = (source: InstallSource, o: { asks: boolean }) => Promise<{ id: string; card?: string }>;
export type ComponentInstallDoor = (pluginId: string, source: InstallSource) => Promise<{ id: string; state: string; treeHash: string; card?: string; more?: unknown[] }>;

/** How long a plugin removal waits for the plugin's processes to stop. */
const REMOVE_STOP_DEADLINE_MS = 10_000;

/** `p`'s answer, or undefined once the deadline passes or it fails (a stop that can't be waited for never blocks a removal). */
async function within<T>(p: Promise<T>, ms: number): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try { return await Promise.race([p.catch(() => undefined), new Promise<undefined>((r) => { timer = setTimeout(() => r(undefined), ms); })]); } finally { clearTimeout(timer); }
}

/** One removal or completion per plugin id at a time: `plugin.remove` and the start's completion of a half-done removal queue
 *  here, so neither runs its steps over the other's. */
const idQueues = new Map<string, Promise<unknown>>();
async function withIdLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
  const before = idQueues.get(id) ?? Promise.resolve();
  const run = before.then(fn, fn);
  const tail = run.then(() => undefined, () => undefined);
  idQueues.set(id, tail);
  try { return await run; } finally { if (idQueues.get(id) === tail) idQueues.delete(id); }
}

/** What finishing a plugin's removal needs, a subset of what `pluginRegistryMethods` is given. */
type RemovalDeps = Pick<Parameters<typeof pluginRegistryMethods>[0], "opened" | "home" | "secrets" | "stopProcesses" | "indexes" | "updater" | "log" | "onRemoved"> & { host: Partial<Pick<PluginHost, "stop">> };

/** The removal itself, from the plugin's processes to its folder: the one path `plugin.remove` takes once the person has said
 *  yes, and the one the engine takes at start for a removal that stopped part-way (`completePendingRemovals`). Its data
 *  folder is deleted only when `deleteData` says so (the person's choice at that removal); otherwise it is kept (moved
 *  aside), never deleted. Throws a `ContractError` naming what is left when a step fails (the plugin is switched off then). */
async function finishRemoval(o: RemovalDeps, now: PluginRecord, deleteData?: boolean, recheck?: () => void): Promise<void> {
  const { registry, folders } = o.opened;
  const id = now.id;
  const folder = resolve(now.folder);
  const children = registry.list().filter((c) => c.parent === now.id).map((c) => c.id);
  // What it leaves goes first: a secret that can't be deleted stops the removal, so no later plugin under the same
  // id finds it (#332's second review).
  // Its processes stop first, each with a deadline: its module and channels, then its own host process, its supervised
  // processes and its stdio servers (`stopProcesses`). A folder a process still has open can't be moved on Windows.
  const still: string[] = [];
  for (const pid of [now.id, ...children]) {
    if (o.host.stop !== undefined) await within(o.host.stop(pid, "being removed"), REMOVE_STOP_DEADLINE_MS);
    if (o.stopProcesses !== undefined) {
      const left = await within(o.stopProcesses(pid), REMOVE_STOP_DEADLINE_MS);
      if (Array.isArray(left)) still.push(...left);
    }
  }
  try {
    await forgetRemovedPlugin({ home: o.home, ...(o.secrets !== undefined ? { secrets: o.secrets } : {}), record: now, children, folder, ...(recheck !== undefined ? { recheck } : {}), ...(deleteData === true ? { deleteData: true } : {}) });
  } catch (err) {
    if (err instanceof DataFolderBusy) {
      void registry.setEnabled(id, false).catch(() => { /* it stays as it is */ });
      o.log?.(`plugins: removing ${id} stopped: its data folder is still in use (${err.code}); it is switched off and nothing else was removed`);
      throw new ContractError("refused", `${id} couldn't be removed because a file in its data folder is still in use${still.length > 0 ? ` (still running: ${[...new Set(still)].join(", ")})` : ""}. It is switched off and nothing else was removed; try again in a moment.`);
    }
    if (err instanceof RemovalIncomplete) {
      void registry.setEnabled(id, false).catch(() => { /* it stays as it is */ });
      o.log?.(`plugins: removing ${id} stopped part-way: ${err.message}`);
      // (The person reads what the step threw; a tool says the sentence without it.)
      throw new ContractError("refused", `${id} is switched off and only partly removed: ${err.message}`, { said: `${id} is switched off and only partly removed: "${err.step}" failed${err.code === undefined ? "" : ` (${err.code})`}. Removing it again finishes the job.` });
    }
    throw err;
  }
  // This computer's record for the id goes too: a later install under it is never pinned.
  o.indexes?.setPinned(id, false);
  // (The folder itself went inside `forgetRemovedPlugin`, before its mark.)
  await o.opened.folders.refresh(folder);
  // Forgotten above: the folder's going leaves nothing to record, and no update of it comes back.
  o.opened.leftovers?.cleared(id);
  o.opened.updater?.forget(id);
  // The synced plugin list sends the removal to the person's other computers (a removal syncs as a delete).
  o.onRemoved?.(id);
  // The removal's records are on disk before it answers.
  await registry.recorded?.();
}

/** A removal that arrived from another computer (the synced plugin list's delete, `registry/synced-list.ts`): the plugin
 *  goes here as `plugin.remove` removes it, under the same checks (not bundled, not a development folder, its folder in
 *  the plugins directory), and its data folder is kept (moved aside, never deleted). */
export async function removeForSync(o: RemovalDeps, id: string): Promise<void> {
  await withIdLock(id, async () => {
    const r = o.opened.registry.get(id);
    if (r === undefined || r.source === "bundled" || r.dev) return;
    const pluginsDir = resolve(join(o.home, "plugins"));
    const folder = resolve(r.folder);
    if (!folder.startsWith(pluginsDir + sep) || !existsSync(folder)) throw new ContractError("refused", `${id}'s folder isn't in the plugins directory`);
    await finishRemoval(o, r);
  });
}

/** The targets `plugin.setComputers` takes for a plugin: its local servers (a `stdio` one, or one marked `perComputer`,
 *  by name) and `*` when it has a host half that runs on `chosen` computers. */
export function computerTargetsOf(manifest: unknown): { servers: string[]; chosen: boolean } {
  const c = ((manifest ?? {}) as { contributes?: Record<string, unknown> }).contributes ?? {};
  const servers = Object.entries((c.mcpServers ?? {}) as Record<string, unknown>)
    .filter(([, e]) => typeof e === "object" && e !== null && ((e as { type?: unknown }).type === "stdio" || (e as { perComputer?: unknown }).perComputer === true))
    .map(([name]) => name);
  const chosen = ["commands", "services", "relays"].some((k) => {
    const list = c[k];
    const items = Array.isArray(list) ? list : typeof list === "object" && list !== null ? Object.values(list) : [];
    return items.some((x) => typeof x === "object" && x !== null && (x as { runsOn?: unknown }).runsOn === "chosen");
  });
  return { servers, chosen };
}

/** At the engine's start: each removal that stopped part-way (its "removing" mark is still there) is finished, under the
 *  checks `plugin.remove` makes and no others: the plugin must still be in the registry, not bundled or a development
 *  folder, its folder in the plugins directory, and the mark must be for THIS install (`hasRemovingMark` drops a mark
 *  whose tree is not the one installed now: a plugin put in again since is never removed by an old mark). The data folder
 *  is kept (`deleteData` is never set here: only a person's own choice at a removal deletes it). One that still can't be
 *  finished stays switched off and marked, and the Plugins page says so (`partlyRemoved`). Returns the ids finished. */
export async function completePendingRemovals(o: RemovalDeps): Promise<string[]> {
  const { registry } = o.opened;
  const done: string[] = [];
  for (const id of pendingRemovals(o.home)) {
    // Whether this is still the install the mark was made for, read from the registry and the disk each time it is asked.
    const stillThis = (): PluginRecord | undefined => {
      const r = registry.get(id);
      // No plugin under the id (its folder went by other means): nothing to finish here; the mark waits for the id's next install, which clears what it left.
      if (r === undefined) return undefined;
      if (r.source === "bundled" || r.dev) return undefined;
      const pluginsDir = resolve(join(o.home, "plugins"));
      const folder = resolve(r.folder);
      if (!folder.startsWith(pluginsDir + sep) || !existsSync(folder)) return undefined;
      // A mark with no binding to an install can't tell this install from a reinstall of the same version: it is left in place, never grounds for a
      // removal at start. The Plugins page still says "partly removed", and the person's own Remove (the on-demand path, an explicit act on what they see) finishes it.
      if (!removingMarkIsBound(o.home, id)) return undefined;
      // A mark for another tree or another folder than the install now is dropped by this check: the plugin was installed again since.
      return hasRemovingMark(o.home, id, r) ? r : undefined;
    };
    await withIdLock(id, async () => {
      const r = stillThis();
      if (r === undefined) return;
      try {
        await finishRemoval(o, r, undefined, () => { if (stillThis() === undefined) throw new ContractError("refused", `${id} changed while its removal was being finished`); });
        o.log?.(`plugins: finished removing ${id}, which an earlier removal left part-way`);
        done.push(id);
      } catch (err) {
        o.log?.(`plugins: ${id} is still only partly removed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });
  }
  return done;
}

/** The ids whose removal stopped part-way and is still marked for the install in the registry now (the Plugins page's "partly removed"). */
export function partlyRemovedIds(home: string, records: readonly Pick<PluginRecord, "id" | "treeHash" | "okHash">[]): Set<string> {
  const out = new Set<string>();
  const pending = new Set(pendingRemovals(home));
  if (pending.size === 0) return out;
  for (const r of records) if (pending.has(r.id) && hasRemovingMark(home, r.id, r)) out.add(r.id);
  return out;
}

export function pluginRegistryMethods(o: {
  opened: OpenedRegistry;
  host: Pick<PluginHost, "restart"> & Partial<Pick<PluginHost, "stop" | "status">>;
  home: string;
  /** The user's home (tests pass a temp one): a pasted server's own folders in it are opened to it (`wrap-reads.ts`). */
  userHome?: string;
  /** `set`: where a wrapped MCP config's keys go (absent, a config with keys isn't wrapped). */
  secrets?: Pick<SecretStore, "list" | "delete"> & Partial<Pick<SecretStore, "set">>;
  /** Raises a sensitive change's sealed card (lane C's broker, `brokerCardOpener`): a development folder added from
   *  the app waits for it. Absent until the daemon's broker is wired, when adding one from the app is refused. */
  openCard?: CardOpener;
  /** The kept picture of a connector whose server gave one (`connector-icons.ts`). */
  /** The picture of one of the person's own apps, as this Mac has it (`part-pictures.ts`). */
  partPicture?: (plugin: string) => string | undefined;
  connectorIcon?: (pluginId: string) => { folder: string; icon: string } | undefined;
  /** Raises the card of one of the person's own apps on this computer (`part-connect.ts`). */
  connectPart?: (plugin: string) => Promise<string>;
  /** "Connect" was pressed for a connector of the list, and its card is up. */
  connecting?: (pluginId: string, card: string) => void;
  /** Asked before a plugin is removed, after the checks and before its card: a part of the core that holds something the
   *  plugin runs (a cloud computer provider's machines, `CloudPoint.guardRemoval`) asks the person what to do with it, and
   *  throws to stop the removal. It may return what to do once the removal is confirmed (run just before the plugin's keys
   *  and folder go, and a failure of it stops the removal). Absent: nothing is asked. */
  /** Told as removed once what went with it (the files it was given) is gone from the drive too. */
  afterRemove?: () => Promise<void>;
  beforeRemove?: (pluginId: string) => Promise<{ commit: () => Promise<void>; note?: string } | undefined>;
  /** The same for switching a plugin off (`plugin.setEnabled` with `enabled: false`, the whole plugin): asked first; what
   *  the answer means is done at once, before it is switched off, and a failure of it stops the switch. */
  /** Ends what a plugin runs outside its module before its removal moves its data folder: its own host process, its supervised
   *  processes and its stdio MCP servers. Answers the names of what is still alive afterwards (named on a "still in use" card). */
  stopProcesses?: (pluginId: string) => Promise<string[]>;
  beforeDisable?: (pluginId: string) => Promise<{ commit: () => Promise<void>; note?: string } | undefined>;
  os?: "macos" | "windows" | "linux";
  /** The plugin indexes (§5.1); absent, there are none (the lists are empty and adding one is refused). */
  indexes?: IndexClient;
  /** Plugin updates (`registry/indexes/update.ts`), with the index client. */
  updater?: PluginUpdater;
  /** The Review on OK and update cards (`registry/plugin-review.ts`); absent, `plugin.review` isn't served. */
  reviews?: PluginReviews;
  /** The core's events (`plugin_card_note`). */
  emit?: (event: { type: string; [k: string]: unknown }) => void;
  log?: (line: string) => void;
  /** The user restarted a plugin (`plugin.restart`): its builder may be told of its crash-stops again (crash-notice.ts). */
  onRestart?: (id: string) => void;
  /** Hands out the install door for a component's `plugins.install` (api/install.ts): the same door, its provenance
   *  the plugin that asked. */
  componentInstalls?: (door: ComponentInstallDoor) => void;
  /** The person's own install door, for what they take over from another agent (take-over/service.ts); `asks`: `WrapOptions.asks`. */
  personInstalls?: (door: PersonInstallDoor) => void;
  /** The synced plugin list (`registry/synced-list.ts`): where `plugin.setComputers` keeps the user's computers, and
   *  `plugin.get` reads them. Absent, `plugin.setComputers` isn't served. */
  pluginList?: {
    setComputers(pluginId: string, target: string, computers: readonly string[]): void;
    computersOf(pluginId: string): Record<string, string[]> | undefined;
    setOptedOut(id: string, device: string, out: boolean): void;
    /** The computer the OK this computer holds for a plugin's tree came from, when it was carried (not given here). */
    okFromOf?(id: string): string | undefined;
    /** The local plugins held back from another computer's tree, and the update that copies it (`plugin.update`). */
    heldLocal?(): { id: string; from: string; to: string }[];
    updateHeld?(id: string): Promise<{ from: string; to: string }>;
  };
  /** The device id of one of the person's computers, by its name in the folder tree (`plugin.setOptedOut`). */
  deviceOfComputer?: (name: string) => string | undefined;
  /** The names of the person's computers in the folder tree, for `plugin.setComputers`' check. */
  computerNames?: () => readonly string[];
  /** This environment's name. */
  self?: () => string;
  /** A plugin was removed here (`plugin.remove`, or a removal finished at start): the synced list sends the delete. */
  onRemoved?: (id: string) => void;
}): Record<string, MethodHandler> {
  const M = PLUGINS_METHODS;
  /** The plugins whose update card (from the Plugins page) is up, with the versions it names. */
  const updateCards = new Map<string, { from: string; to: string }>();
  /** The trees an update card is about, by card, as read when it was raised (the staged folder goes after): its Review
   *  reads this. */
  const updateTrees = new Map<string, { pluginId: string; treeHash: string; tree: ReviewTree }>();
  const { registry, folders } = o.opened;
  const onYes = (card: string | undefined, change: string, allowed: Promise<boolean>, apply: () => Promise<string | undefined> | string | undefined) =>
    onCardYes({ ...(o.emit ? { emit: o.emit } : {}), ...(o.log ? { log: o.log } : {}) }, card, change, allowed, apply);
  /** The one install door (`plugin.install` from the user, `plugins.install` from a component): whatever the source,
   *  the folder lands found and waits behind its sealed OK card; `who` is its provenance (the card's "from" line). */
  const installDoor = async (source: InstallSource, who: { by: "user-app" | "user-terminal" } | { by: "plugin"; plugin: string }, asks = false) => {
      if (source.from === "part") throw new ContractError("refused", "an app of this environment is connected by the person's own press");
      if (source.from === "npm" && o.indexes === undefined) notServed("installing from npm", "this environment has no index client");
      if (source.from === "index" && o.indexes === undefined) notServed("installing from a plugin index", "this environment has no index client");
      const by = who.by;
      // Somebody asked for it through the person's own door: the record says who, so nothing says the person added it.
      const wish = who.by === "plugin" ? undefined : wishNow();
      const asker = who.by === "plugin" ? { plugin: who.plugin } : wish !== undefined ? { wanted: keptWish(wish) } : {};
      const leftovers = o.opened.leftovers;
      const target = {
        pluginsDir: join(o.home, "plugins"), stagingDir: installStagingDir(o.home),
        ...(o.os ? { os: o.os } : {}),
        taken: (pluginId: string) => registry.get(pluginId) !== undefined,
        // What an earlier plugin under the id left, settled before the folder lands (`leftovers.ts`).
        // An earlier removal under the id that stopped part-way is finished first, from its mark (the old install's keys and settings cleared,
        // its data kept aside), and its mark goes: the new install is never finished off by it. (The mark was once kept through an install
        // so a plugin half removed couldn't be switched on; that plugin is no longer in the registry when an install can land.)
        leftovers: async (pluginId: string, treeHash: string | undefined, from: Partial<PluginProvenance>) => {
          await withIdLock(pluginId, () => settleMarkedRemoval({ home: o.home, ...(o.secrets !== undefined ? { secrets: o.secrets } : {}), id: pluginId }));
          if (leftovers !== undefined) await leftovers.settle(pluginId, { ...(treeHash !== undefined ? { treeHash } : {}), provenance: { by, at: 0, ...asker, ...from } });
        },
      };
      const raise = async (id: string, treeHash: string) => {
        if (registry.get(id) === undefined) throw new ContractError("failed", `${id} was copied in but isn't found; its folder is ${join(o.home, "plugins", id)}`);
        const raised = await registry.installed(id, who.by === "user-terminal" ? "cli" : "app");
        // The install's records are on disk before it answers.
        await registry.recorded?.();
        return { id: id as never, state: raised.state, treeHash, ...(raised.card !== undefined ? { card: raised.card } : {}) };
      };
      if (source.from === "index") {
        // From an index (§5.1): its id and tree hash as the index lists them; its OK card decides.
        const src = source as { from: "index"; id: string; version?: string; index?: string };
        const done = await installFromIndex({
          ...target, client: o.indexes!,
          id: src.id, ...(src.version !== undefined ? { version: src.version } : {}), ...(src.index !== undefined ? { index: src.index } : {}),
          adultConfirmed: registry.adultConfirmed,
        });
        await folders.installed(done.id, by, { ...asker, index: done.index });
        return raise(done.id, done.treeHash);
      }
      if (source.from === "npm") {
        // From npm (§5.1): unpacked as it is, its bytes checked against npm's integrity record; its OK card decides.
        const src = source as { from: "npm"; name: string; version?: string };
        const done = await installFromNpm({
          ...target, client: o.indexes!,
          name: src.name, ...(src.version !== undefined ? { version: src.version } : {}),
        });
        await folders.installed(done.id, by, { ...asker, npm: done.npm });
        return raise(done.id, done.treeHash);
      }
      if (source.from === "wrap") {
        // A bare item (§5.1): the core generates a plugin around it (one per server for an MCP config), and records what
        // it was made from. Each gets its own OK card.
        const made = await installWrapped({
          ...target, kind: source.kind, value: source.value, by: "user", ...(asks ? { asks } : {}),
          homes: { user: o.userHome ?? homedir(), moss: o.home, os: target.os ?? (process.platform === "win32" ? "windows" : process.platform === "linux" ? "linux" : "macos") },
          ...(o.secrets?.set !== undefined ? { secrets: { set: o.secrets.set.bind(o.secrets), delete: o.secrets.delete.bind(o.secrets) } } : {}),
        });
        const results = [];
        for (const w of made) {
          await folders.installed(w.id, by, {
            ...asker,
            wrapped: {
              from: source.kind, ...(w.unused.length > 0 ? { unused: w.unused.slice(0, 64) } : {}), ...(w.network !== undefined ? { network: w.network } : {}),
              ...(w.reads !== undefined ? { reads: w.reads } : {}), ...(w.unreadable !== undefined ? { unreadable: w.unreadable } : {}),
            },
          });
          results.push(await raise(w.id, w.treeHash));
        }
        const [first, ...more] = results;
        return { ...first!, ...(more.length > 0 ? { more } : {}) };
      }
      const { id, treeHash } = await installFromFolder({ ...target, source: (source as { from: "folder"; path: string }).path });
      await folders.installed(id, by, asker);
      return raise(id, treeHash);
  };
  o.personInstalls?.((source, { asks }) => installDoor(source, { by: "user-app" }, asks));
  o.componentInstalls?.((pluginId, source) => installDoor(source, { by: "plugin", plugin: pluginId }));
  const keptIcon = (id: string): string | undefined => o.connectorIcon?.(id)?.icon;
  const must = (id: string): PluginRecord => {
    const r = registry.get(id);
    if (r === undefined) throw new ContractError("not_found", `${id} isn't installed`);
    return r;
  };
  const devView = (d: { path: string; addedAt: number; expiresAt: number; lastReloadAt?: number }): { path: string; addedAt: number; expiresAt: number; pluginId?: string; lastReloadAt?: number } => {
    const plugin = registry.list().find((r) => r.dev && resolve(r.folder) === resolve(d.path));
    return { path: d.path, addedAt: d.addedAt, expiresAt: d.expiresAt, ...(plugin !== undefined ? { pluginId: plugin.id } : {}), ...(d.lastReloadAt !== undefined ? { lastReloadAt: d.lastReloadAt } : {}) };
  };
  /** As the Plugins page says it: one whose program the host stopped, after it crashed or didn't come to run, is stopped, and why. Its tools and
   *  parts stay as the registry has them. */
  const asItIs = (r: PluginRecord): PluginRecord => {
    const s = r.state === "running" ? o.host.status?.(r.id) : undefined;
    return s?.state === "stopped" && isCrashStop(s.reason) ? { ...r, state: "stopped", reason: s.reason! } : r;
  };
  return {
    [M.pluginList.name]: handler(M.pluginList, ({ computer }) => {
      namedHere(computer, o.self);
      const all = registry.list().map(asItIs);
      const partly = partlyRemovedIds(o.home, all);
      return { plugins: all.map((r) => (partly.has(r.id) ? { ...summaryOf(r, keptIcon(r.id), registry), partlyRemoved: true as const } : summaryOf(r, keptIcon(r.id), registry))), adultConfirmed: registry.adultConfirmed, ...(computer !== undefined && o.self !== undefined ? { computer: o.self() } : {}) };
    }),
    [M.pluginConnectorList.name]: handler(M.pluginConnectorList, () => { const parts = [...partList(registry.list()).map(({ finds: _, ...p }) => { const picture = o.partPicture?.(p.plugin); return picture === undefined ? p : { ...p, picture }; }), ...setUpList(registry.list())]; return { connectors: connectorList(registry.list()), ...(parts.length > 0 ? { parts } : {}) }; }),
    [M.pluginGet.name]: handler(M.pluginGet, ({ id, logTail }, ctx) => {
      const r = asItIs(must(id));
      const d = detailOf(r, o.home, o.indexes?.isPinned(id) ?? false, o.pluginList?.computersOf(id), o.pluginList?.okFromOf?.(id), keptIcon(id), isPhoneCaller(ctx.caller), registry);
      // Phone details normally omit the log. Only the Log page asks for its last lines, with the same redaction as plugin.logs.
      if (logTail && isPhoneCaller(ctx.caller)) d.logTail = pluginLogTail(o.home, id, 100).map((line) => redactReadText(line).split(REDACTED).join("…"));
      return { plugin: partlyRemovedIds(o.home, [r]).has(id) ? { ...d, partlyRemoved: true as const } : d };
    }),
    [M.pluginSetEnabled.name]: handler(M.pluginSetEnabled, async ({ id, enabled, bots, part, computer }, ctx) => {
      namedHere(computer, o.self);
      requireUser(ctx, "switch a plugin on or off");
      if (bots !== undefined) notServed("choosing the bots a plugin dresses", "a plugin's `when.bot` override isn't kept yet");
      const held = must(id);
      // A removal that stopped part-way (its data moved, its keys or settings maybe gone) can't be switched on: it runs again, or is removed.
      if (enabled === true && hasRemovingMark(o.home, id, held)) throw new ContractError("refused", `${id} is only partly removed: finish removing it first (Remove it again)`);
      // One of MOSS's own that the person sets up by hand stays off until it is: on, it would only lead to a refusal.
      if (enabled === true && part === undefined && setUpList([held]).length > 0) {
        const values = filePluginSettings(o.home).read(id), kept = new Set((await o.secrets?.list({ kind: "plugin", pluginId: id }) ?? []).map((m) => m.ref.name));
        const missing = Object.entries((held.manifest?.settings ?? {}) as Record<string, { type?: string; title?: unknown; required?: boolean }>)
          .find(([k, f]) => f.required === true && !(f.type === "secret" ? kept.has(k) : String(values.device[k] ?? values.account[k] ?? "").trim() !== ""));
        if (missing !== undefined) throw new ContractError("refused", `Fill in ${typeof missing[1].title === "string" ? missing[1].title : missing[0]} first: the steps on ${held.name}'s page say where it comes from.`);
      }
      // Switching a plugin off with machines it runs (a cloud computer provider) asks first, and does what the answer says.
      if (enabled === false && part === undefined) await (await o.beforeDisable?.(id))?.commit();
      // `part: "app"`: only its parts beside its bot (§5.5), the bot kept.
      return part === undefined ? registry.setEnabled(id, enabled) : registry.setEnabled(id, enabled, { part });
    }),
    [M.pluginRestart.name]: handler(M.pluginRestart, async ({ id }, ctx) => {
      requireUser(ctx, "restart a plugin");
      const r = must(id);
      // Only a plugin that may run: waiting for its OK, refused or off, a restart starts nothing (the host's
      // start already finds no startable record for it; this says so instead of marking it stopped).
      if (!["running", "waiting", "stopped"].includes(r.state)) throw new ContractError("refused", `${id} isn't running (${r.state}${r.reason !== undefined ? `: ${r.reason}` : ""}), so there's nothing to restart`);
      o.onRestart?.(id);
      await o.host.restart(id);
      return { ok: true as const };
    }),
    [M.pluginLogs.name]: handler(M.pluginLogs, ({ id, lines, computer }) => {
      namedHere(computer, o.self);
      must(id);
      // Only this plugin's own file; a line that carries a key or a token (a URL's secret parts, a key-looking run) is
      // shown with it cut out ("…"), for every client.
      return { lines: pluginLogTail(o.home, id, lines ?? 200).map((l) => redactReadText(l).split(REDACTED).join("…")) };
    }),
    [M.pluginConfirmAdult.name]: handler(M.pluginConfirmAdult, async ({ card }, ctx) => {
      requireUser(ctx, "confirm their age");
      // From a part (main sets `card`, F2): a sealed card asks; only the user's yes there declares their age.
      if (card !== true || registry.adultConfirmed) {
        registry.confirmAdult();
        return { ok: true as const };
      }
      if (o.openCard === undefined) throw new ContractError("refused", "confirming your age from this page needs a sealed card, and this environment's approval broker isn't running");
      const opened = await o.openCard({
        kind: "change", origin: "user", computers: [], effect: "other", change: "plugin-confirm-adult", options: verbs("Yes, I am", "No"),
        words: { title: "Are you 18 or older?", does: "let plugins marked for adults be switched on here" },
        fields: {
          title: { type: "text", text: "Are you 18 or older?" },
          detail: { type: "list", items: ["Yes lets plugins marked for adults be switched on, on this environment."] },
        },
      });
      onYes(opened.card, "plugin-confirm-adult", opened.allowed, () => {
        registry.confirmAdult();
        return undefined;
      });
      if (opened.card === undefined) {
        if (!(await opened.allowed)) throw new ContractError("refused", "your age wasn't confirmed");
        return { ok: true as const };
      }
      return { applied: false as const, card: opened.card };
    }),
    // Removing deletes a plugin's folder from the plugins directory; a bundled or development plugin isn't removed here.
    [M.pluginRemove.name]: handler(M.pluginRemove, async ({ id, card, deleteData }, ctx) => {
      requireUser(ctx, "remove a plugin");
      const r = must(id);
      if (r.source === "bundled") throw new ContractError("refused", `${id} comes with MOSS; switch it off instead`);
      if (r.dev) throw new ContractError("refused", `${id} is a development folder; remove the folder from development instead`);
      const pluginsDir = resolve(join(o.home, "plugins"));
      const folder = resolve(r.folder);
      if (!folder.startsWith(pluginsDir + sep) || !existsSync(folder)) throw new ContractError("refused", `${id}'s folder isn't in the plugins directory`);
      // What the plugin holds is asked about first (its cloud computers keep billing once it is gone): the person's answer
      // to that question, then the removal's own card.
      // The question's answer is DONE only once the removal itself is confirmed (`commit`, below): a removal the person
      // declines changes nothing the question was about.
      const guard = await o.beforeRemove?.(id);
      const commit = guard?.commit;
      const remove = (): Promise<string | undefined> => withIdLock(id, async (): Promise<string | undefined> => {
        // The tree as it is when the user says yes (a card may wait).
        const now = registry.get(id);
        if (now === undefined) return "It was already removed.";
        await commit?.();
        await finishRemoval(o, now, deleteData);
        await o.afterRemove?.();
        return undefined;
      });
      if (card !== true) {
        await remove();
        return { ok: true as const };
      }
      // From a part of the app's own tree (the controller's ruling): a part's page shows plugin-supplied text, so a click
      // there never deletes a plugin's keys by itself; only the yes on this sealed card does.
      if (o.openCard === undefined) notServed("removing a plugin from this page", "this environment's approval broker isn't running");
      const opened = await o.openCard!({
        kind: "change", origin: "user", computers: [], effect: "other", change: "plugin-remove", options: verbs("Remove", "Keep"),
        words: { title: "Remove a plugin?", does: `remove ${nameInLine(typeof r.name === "string" ? r.name : id) ?? "this plugin"} and ${deleteData === true ? "everything it keeps here, for good" : "its saved keys and settings here"}`, acts: nameInLine(typeof r.name === "string" ? r.name : id) === undefined ? ["source"] : [] },
        fields: {
          // The plugin's name is its own text: a row of its own (a name), never a word of the engine's title.
          // Always the fixed title: a bundled plugin is never removed here (refused above), so the name is always a third party's.
          title: { type: "text", text: "Remove this plugin?" },
          source: { type: "rows", rows: [{ label: "Plugin", value: typeof r.name === "string" ? r.name : id, name: true }, { label: "Id", value: id }] },
          detail: { type: "list", items: [
            deleteData === true ? "Its saved keys, settings and data on this environment are deleted, for good." : "Its saved keys and settings on this environment are deleted. Its data is set aside.",
            folders.okText(id, o.os ?? "macos").source,
            // What the question before this card decided, said here too: the machines go (or stay) when this is confirmed.
            ...(guard?.note !== undefined ? [guard.note] : []),
          ] },
        },
      });
      onYes(opened.card, "plugin-remove", opened.allowed, remove);
      if (opened.card === undefined) {
        if (!(await opened.allowed)) throw new ContractError("refused", `${id} wasn't removed`);
        return { ok: true as const };
      }
      return { applied: false as const, card: opened.card };
    }),
    // Where a plugin's icon is, for the app's main process alone (it reads the file itself, as a picture only).
    [M.pluginIconSource.name]: handler(M.pluginIconSource, ({ id }, ctx) => {
      requireUser(ctx, "read a plugin's icon");
      const r = registry.get(id);
      if (r === undefined || !pictured(r)) return {};
      const icon = manifestIconOf(r.manifest);
      return icon === undefined ? o.connectorIcon?.(id) ?? {} : { folder: r.folder, icon };
    }),
    [M.pluginDevList.name]: handler(M.pluginDevList, () => ({ folders: folders.devFolders().map(devView) })),
    [M.pluginDevAdd.name]: handler(M.pluginDevAdd, async ({ path }, ctx) => {
      const user = requireUser(ctx, "add a development folder");
      // In the user's own terminal it applies (§5.6); from the app it's a sensitive change, behind its sealed card.
      if (user.client === "cli") {
        await folders.addDevFolder(path, "cli");
        return { applied: true as const };
      }
      if (o.openCard === undefined) notServed("adding a development folder from the app", "this environment's approval broker isn't running; `moss plugin dev <folder>` in your terminal adds it");
      const checked = devFolderCheck(path);
      const opened = await o.openCard!({
        kind: "change", origin: "user", computers: [], effect: "other", change: "dev-folder", options: verbs("Load"),
        words: { title: "Load a plugin?", does: "run the plugin in this folder as it is, for 24 hours", acts: ["detail"] },
        fields: {
          title: { type: "text", text: "Load a plugin you're developing?" },
          detail: { type: "list", items: [checked, "Its code runs on this environment as it is, reloading when it changes, for 24 hours unless you renew it."] },
        },
      });
      onYes(opened.card, "dev-folder", opened.allowed, async () => {
        await folders.addDevFolder(checked, "app");
        return undefined;
      });
      if (opened.card === undefined) {
        if (!(await opened.allowed)) throw new ContractError("refused", "the development folder wasn't added");
        return { applied: true as const };
      }
      return { applied: false as const, card: opened.card };
    }),
    [M.pluginDevRemove.name]: handler(M.pluginDevRemove, async ({ path }, ctx) => {
      requireUser(ctx, "remove a development folder");
      await folders.removeDevFolder(path);
      return { ok: true as const };
    }),
    [M.pluginDevRenew.name]: handler(M.pluginDevRenew, async ({ path, card }, ctx) => {
      requireUser(ctx, "renew a development folder");
      if (card !== true) return { expiresAt: await folders.renewDevFolder(path) };
      // From the Plugins page (main sets `card`): another 24 hours of code that reloads when it changes is the same
      // kind of yes as adding it.
      const d = folders.devFolders().find((x) => x.path === path);
      if (d === undefined) throw new ContractError("not_found", `${path} isn't a development folder`);
      if (o.openCard === undefined) notServed("renewing a development folder from the app", "this environment's approval broker isn't running; `moss plugin dev renew <folder>` in your terminal renews it");
      const opened = await o.openCard!({
        kind: "change", origin: "user", computers: [], effect: "other", change: "dev-folder", options: verbs("Keep loading", "Let it end"),
        words: { title: "Keep loading a plugin?", does: "go on running the plugin in this folder for another 24 hours", acts: ["source"] },
        fields: {
          title: { type: "text", text: "Keep loading a plugin you're developing for another 24 hours?" },
          source: { type: "rows", rows: [{ label: "Its folder", value: d.path }] },
          detail: { type: "list", items: ["Its code runs on this environment as it is, reloading when it changes."] },
        },
      });
      if (opened.card === undefined) {
        if (!(await opened.allowed)) throw new ContractError("refused", "the development folder wasn't renewed");
        return { expiresAt: await folders.renewDevFolder(d.path) };
      }
      onYes(opened.card, "dev-folder", opened.allowed, async () => {
        // Its 24 hours may have ended while the card waited: the folder is gone, and nothing is renewed.
        if (!folders.devFolders().some((x) => x.path === d.path)) return EXPIRED_DEV_FOLDER;
        try {
          await folders.renewDevFolder(d.path);
        } catch (err) {
          if ((err as { code?: unknown } | null)?.code === "not_found") return EXPIRED_DEV_FOLDER;
          throw err;
        }
        return undefined;
      });
      return { applied: false as const, card: opened.card };
    }),
    // From a folder on disk (the app's "install from folder", the terminal): copied in, validated, found, and its sealed
    // OK card raised at once (§5.1). The index and npm wait for their clients.
    [M.pluginInstall.name]: handler(M.pluginInstall, async ({ source, connect }, ctx) => {
      const user = requireUser(ctx, "install a plugin");
      if (source.from === "part") {
        if (o.connectPart === undefined) notServed("connecting an app of this environment", "it isn't up yet");
        const card = await o.connectPart!(source.id);
        return { id: source.id, state: registry.get(source.id)!.state, card };
      }
      // A half-done removal's mark is dealt with where the folder lands (`target.leftovers`): the old removal's leftovers are cleared and its mark goes.
      const done = await installDoor(source, user.client === "cli" ? { by: "user-terminal" } : { by: "user-app" });
      // "Connect" on one of the list: its maker's sign-in follows the person's yes (`agent/mcp/connect-through.ts`).
      if (connect === true && user.client === "app" && source.from === "wrap" && source.kind === "mcp-url" && done.state === "found" && done.card !== undefined && connectorAt(source.value)?.access === "sign-in") o.connecting?.(done.id, done.card);
      return done;
    }),
    [M.pluginUpdate.name]: handler(M.pluginUpdate, async ({ id, list, card }, ctx) => {
      const user = requireUser(ctx, "update a plugin");
      if (o.updater === undefined || o.indexes === undefined) notServed("plugin.update", "this environment has no index client");
      // A local plugin held back from another computer's version (no index or npm to update from): the tree is copied from
      // the computer that changed it, hash-checked, and asked on this computer's own OK card.
      const heldLocal = o.pluginList?.heldLocal?.() ?? [];
      if (id !== undefined && list !== true) {
        const h = heldLocal.find((x) => x.id === id);
        if (h !== undefined) {
          await o.pluginList!.updateHeld!(id);
          return { updated: [{ id, from: h.from, to: h.to }] };
        }
      }
      // The indexes now, then the updates: without an id (or with `list`), what is newer, each offered with why, nothing
      // applied; with an id, the user's click on that plugin's update, which applies it.
      // One update card per plugin: while one waits, asking again raises nothing.
      const waiting = id !== undefined && card === true && list !== true ? updateCards.get(id) : undefined;
      if (waiting !== undefined) return { updated: [], offered: [{ id: id!, ...waiting, why: "already waiting for your yes on its card" }] };
      await o.indexes!.refresh();
      // From the Plugins page (main sets `card`): an update that runs on the old OK asks on a sealed card first. The call answers at once (offered, "waiting for your yes on its card"); the yes applies that
      // tree, and only that one, by a check of its own, so an unanswered card never holds the updater's turn.
      const confirm = card === true
        ? async (c: { id: string; from: string; to: string; source: string; via: "npm" | "index"; treeHash: string; root: string; changed: string }): Promise<boolean | "asked" | "pending"> => {
          if (updateCards.has(c.id)) return "pending";
          if (o.openCard === undefined) throw new ContractError("refused", "applying this update from this page needs a sealed card, and this environment's approval broker isn't running");
          const n = registry.get(c.id)?.name;
          // Read now, for its Review: the staged folder goes once this answers.
          const tree = o.reviews !== undefined ? readReviewTree(c.root, { pluginId: c.id, treeHash: c.treeHash, okLines: folders.okText(c.id, o.os ?? "macos").lines }) : undefined;
          const opened = await o.openCard({
            kind: "change", origin: "user", computers: [], effect: "other", change: "plugin-update", options: verbs("Update", "Not now"),
            words: { title: "Update a plugin?", does: `update ${nameInLine(typeof n === "string" ? n : c.id) ?? "this plugin"} to ${nameInLine(c.to) ?? "a newer version"}`, acts: nameInLine(typeof n === "string" ? n : c.id) === undefined || nameInLine(c.to) === undefined ? ["source"] : [] },
            fields: {
              // The name, the versions and the source's name are the plugin's or its index's own text: rows, never words of the engine's title.
              // Where it comes from is said in the engine's own words (npm, or a plugin index); the name the index or package gives is a row.
              // Always the fixed title: an update comes from an index or npm (a third party's text), and a bundled plugin updates with the app.
              title: { type: "text", text: "Update this plugin?" },
              what: { type: "text", text: c.via === "npm" ? "A newer version of this plugin is on npm." : "A newer version of this plugin is in a plugin index." },
              source: { type: "rows", rows: [
                { label: "Plugin", value: typeof n === "string" ? n : c.id, name: true },
                { label: "Now", value: c.from },
                { label: "Update to", value: c.to },
                { label: c.via === "npm" ? "From npm" : "From the index", value: c.source },
              ] },
              detail: { type: "list", items: ["Its new code runs on the OK you gave before.", c.changed] },
            },
          });
          if (opened.card === undefined) return opened.allowed;
          const card = opened.card;
          updateCards.set(c.id, { from: c.from, to: c.to });
          if (tree !== undefined) updateTrees.set(card, { pluginId: c.id, treeHash: c.treeHash, tree });
          onYes(opened.card, "plugin-update", opened.allowed.finally(() => {
            updateCards.delete(c.id);
            updateTrees.delete(card);
            o.reviews?.forget(card);
          }), async () => {
            const again = await o.updater!.check({ only: c.id, confirm: async (now) => now.treeHash === c.treeHash && now.from === c.from && now.to === c.to });
            for (const u of again.updated) if (registry.get(u.id)?.state === "found") await registry.installed(u.id, "app");
            if (again.updated.some((u) => u.id === c.id)) return undefined;
            const failed = again.failed.find((u) => u.id === c.id);
            return failed !== undefined ? `It wasn't updated: ${failed.why}` : `The update on the card (${c.from} → ${c.to}) isn't the one offered now, so nothing changed; look at Updates again.`;
          });
          return "asked";
        }
        : undefined;
      const r = await o.updater!.check({ ...(id !== undefined ? { only: id } : {}), ...(list === true ? { listOnly: true } : {}), ...(confirm ? { confirm } : {}) });
      // One the user named that asks for the OK again: its sealed card now, as an install's (the previous version
      // stays beside it until this one runs, and comes back if it's refused).
      for (const u of r.updated) if (registry.get(u.id)?.state === "found") await registry.installed(u.id, user.client === "cli" ? "cli" : "app");
      const offered = id === undefined || list === true ? [...r.offered, ...heldLocal.filter((h) => id === undefined || h.id === id).map((h) => ({ ...h, why: "copy it from the environment that changed it, then OK it here" }))] : r.offered;
      return { updated: r.updated, ...(offered.length > 0 ? { offered } : {}), ...(r.failed.length > 0 ? { failed: r.failed } : {}) };
    }),
    // The Review on a waiting OK card or update card (the owner's ruling, 2026-11-13): advice for the user's side of
    // the card, from the `reviewer.model` role; it never answers, pre-selects or delays the card.
    [M.pluginReview.name]: handler(M.pluginReview, async ({ card, peek }, ctx) => {
      requireUser(ctx, "review a plugin");
      if (o.reviews === undefined) notServed("plugin.review", "this environment runs no internal jobs");
      const reviews = o.reviews!;
      const ok = registry.okCards().find((x) => x.card === card);
      const u = ok === undefined ? updateTrees.get(card) : undefined;
      const pluginId = ok?.id ?? u?.pluginId;
      if (pluginId === undefined) throw new ContractError("not_found", `${card} isn't a plugin's OK card or update card waiting for an answer`);
      const answer = (v: { state: string; report?: string; why?: string; model?: string }) => ({
        state: v.state as never, pluginId: pluginId as never,
        ...(v.model !== undefined ? { model: v.model } : {}), ...(v.report !== undefined ? { report: v.report } : {}), ...(v.why !== undefined ? { why: v.why } : {}),
      });
      if (peek === true) {
        const had = reviews.get(card);
        if (had !== undefined) return answer(had);
        const model = reviews.model();
        return answer(model === undefined ? { state: "unavailable", why: "No review could be run: no model can be used for it on this environment. Choose one in Settings › Models (the reviewer role)." } : { state: "idle", model });
      }
      const had = reviews.get(card);
      if (had !== undefined && (had.state === "running" || had.state === "done")) return answer(had);
      let target: { treeHash: string; tree: () => ReviewTree };
      if (ok !== undefined) {
        // An OK card is about the tree it was made for: the folder as it is now must still be that tree, before and
        // after it is read (a bot's edit since the card was raised is a tree the card doesn't approve).
        const r = registry.get(ok.id);
        const hashNow = async () => (r === undefined ? undefined : await folderTreeHash(r.folder).catch(() => undefined));
        if (r === undefined || (await hashNow()) !== ok.treeHash) return answer({ state: "changed", why: REVIEW_CHANGED });
        const read = readReviewTree(r.folder, { pluginId: ok.id, treeHash: ok.treeHash, okLines: folders.okText(ok.id, o.os ?? "macos").lines });
        if ((await hashNow()) !== ok.treeHash) return answer({ state: "changed", why: REVIEW_CHANGED });
        target = { treeHash: ok.treeHash, tree: () => read };
      } else target = { treeHash: u!.treeHash, tree: () => u!.tree };
      return answer(reviews.start(card, target.tree, { pluginId, treeHash: target.treeHash }));
    }),
    [M.pluginIndexList.name]: handler(M.pluginIndexList, () => ({ indexes: o.indexes?.list() ?? [] })),
    [M.pluginIndexSearch.name]: handler(M.pluginIndexSearch, ({ query, limit }) => {
      if (o.indexes === undefined) return { entries: [] };
      const entries = o.indexes.search({ ...(query !== undefined ? { query } : {}), ...(limit !== undefined ? { limit } : {}), adultConfirmed: registry.adultConfirmed });
      return {
        entries: entries.map((e) => {
          const installed = (registry.get(e.id)?.manifest as { version?: string } | undefined)?.version;
          return {
            id: e.id as never, index: e.index,
            ...(e.name !== undefined ? { name: e.name } : {}),
            ...(e.description !== undefined ? { description: e.description } : {}),
            versions: e.versions.slice(0, 1000).map((v) => ({ version: v.version, hash: v.hash as never })),
            ...(installed !== undefined ? { installed } : {}),
            ...(e.adult === true ? { adult: true } : {}),
          };
        }),
      };
    }),
    // The local app and terminal add a plain list directly. On a paired phone, the person confirms the
    // address before the first change or request. Installing anything from it still needs its own approval.
    [M.pluginIndexAdd.name]: handler(M.pluginIndexAdd, async ({ url }, ctx) => {
      requireUser(ctx, "add a plugin index");
      const indexes = o.indexes;
      if (indexes === undefined) notServed("plugin.index.add", "this environment has no index client");
      const checked = httpsUrl(url);
      const add = async () => {
        await indexes!.refresh(indexes!.add(checked));
        return undefined;
      };
      if (isPhoneCaller(ctx.caller)) {
        if (o.openCard === undefined) throw new ContractError("refused", "Adding this index needs an approval card on the linked environment.");
        const opened = await o.openCard(phoneIndexCard(checked));
        if (opened.card === undefined) throw new ContractError("refused", "The index wasn't added. No approval card was opened.");
        onYes(opened.card, "plugin-index-add", opened.allowed, add);
        return { applied: false as const, card: opened.card };
      }
      await add();
      return { applied: true as const };
    }),
    [M.pluginIndexRemove.name]: handler(M.pluginIndexRemove, async ({ url, card }, ctx) => {
      requireUser(ctx, "remove a plugin index");
      if (o.indexes === undefined) throw new ContractError("not_found", `${url} isn't one of your indexes`);
      const checked = httpsUrl(url);
      const plainName = (r: PluginRecord) => (typeof r.name === "string" ? r.name : r.id);
      const remove = () => o.indexes!.remove(checked);
      // From the Plugins page (main sets `card`): when plugins installed from it are here, a sealed card says they get no
      // more updates from it.
      const from = registry.list().filter((r) => r.parent === undefined && r.provenance.index?.url === checked);
      if (card !== true || from.length === 0) {
        remove();
        return { ok: true as const };
      }
      if (o.openCard === undefined) throw new ContractError("refused", "removing this index from this page needs a sealed card, and this environment's approval broker isn't running");
      const names = from.map(plainName).join(", ");
      const opened = await o.openCard({
        kind: "change", origin: "user", computers: [], effect: "other", change: "plugin-index-remove", options: verbs("Remove", "Keep"),
        words: { title: "Remove a plugin index?", does: "remove this index. The plugins from it get no more updates", acts: ["detail"] },
        fields: {
          title: { type: "text", text: "Remove this index?" },
          detail: { type: "list", items: [checked, `${from.length} installed plugin${from.length === 1 ? "" : "s"} came from it and will get no more updates from it: ${names.length > 1000 ? `${names.slice(0, 999)}…` : names}.`] },
        },
      });
      onYes(opened.card, "plugin-index-remove", opened.allowed, () => {
        if (!o.indexes!.list().some((i) => i.url === checked)) return "It was already removed.";
        remove();
        return undefined;
      });
      if (opened.card === undefined) {
        if (!(await opened.allowed)) throw new ContractError("refused", "the index wasn't removed");
        return { ok: true as const };
      }
      return { applied: false as const, card: opened.card };
    }),
    [M.pluginPin.name]: handler(M.pluginPin, ({ id, pinned }, ctx) => {
      // The user's alone: a layer reaches this as a plugin (its `change` passes the gate for the handler to decide). A
      // pinned plugin isn't offered updates (the owner's ruling, 2026-11-13: nothing updates on its own).
      requireUser(ctx, "pin a plugin");
      if (o.indexes === undefined) notServed("plugin.pin", "this environment has no index client");
      const r = must(id);
      if (r.provenance.index === undefined && r.provenance.npm === undefined) throw new ContractError("refused", `${id} isn't from a plugin index or npm, so nothing updates it`);
      // Local (the controller's ruling): this computer's record, never synced.
      o.indexes!.setPinned(id, pinned);
      return { applied: true as const };
    }),
    // The user's alone, whenever they are served (a layer's `change` call reaches the handler as a plugin).
    // The user's override of a plugin's scope (§5.1), null back to the manifest's: kept in the registry's records, read
    // wherever a plugin's scope is (its record's `scope`, the sessions it serves), and synced with the plugin list.
    [M.pluginSetScope.name]: handler(M.pluginSetScope, ({ id, scope }, ctx) => {
      requireUser(ctx, "change a plugin's scope");
      const r = must(id);
      if (r.dev) throw new ContractError("refused", `${id} is a development folder; its scope is its manifest's`);
      registry.setScopeOverride(id, scope);
      return { applied: true as const };
    }),
    // The user's choice of where a plugin's servers are used from while a session is attached elsewhere (`computers/plugin-place.ts`), null back to the
    // plugin's own: kept and synced as the scope is, and read at every listing and call.
    [M.pluginSetPlace.name]: handler(M.pluginSetPlace, ({ id, place }, ctx) => {
      requireUser(ctx, "choose where a plugin is used from");
      const r = must(id);
      if (r.dev) throw new ContractError("refused", `${id} is a development folder; where it is used from is its manifest's`);
      if (placeShown(registry, r) === undefined) throw new ContractError("invalid", `${id} has nothing that runs on one of your environments, so there is nothing to choose`);
      registry.setPlaceChoice(id, place);
      return { applied: true as const };
    }),
    // The computers a local server (by name) or the host half's `chosen` side (`*`) runs on (§9.1); Mirror ticks every
    // computer. Kept in the synced plugin list: each computer ticks its own servers from it, a server named for a computer
    // only once the plugin is OK'd there.
    [M.pluginSetComputers.name]: handler(M.pluginSetComputers, ({ id, target, computers }, ctx) => {
      requireUser(ctx, "choose a plugin's environments");
      if (o.pluginList === undefined) notServed("plugin.setComputers", "the synced plugin list isn't running on this environment");
      const r = must(id);
      if (r.dev) throw new ContractError("refused", `${id} is a development folder; it runs only on this environment`);
      const t = computerTargetsOf(r.manifest);
      if (target === "*" ? !t.chosen : !t.servers.includes(target)) {
        throw new ContractError("invalid", target === "*" ? `${id} has no part that runs on chosen environments` : `${id} has no local server named ${JSON.stringify(target)}`);
      }
      const known = o.computerNames?.();
      const unknown = known === undefined ? [] : computers.filter((c) => !known.includes(c));
      if (unknown.length > 0) throw new ContractError("invalid", `not one of your environments: ${unknown.slice(0, 8).join(", ")}`);
      o.pluginList!.setComputers(id, target, computers);
      return { applied: true as const };
    }),
    // Leaves a plugin off one computer, or brings it back (§8.5: "A device can opt a plugin out"): kept in the synced
    // plugin list, which that computer applies (it removes the plugin there, its data kept, and doesn't install it).
    [M.pluginSetOptedOut.name]: handler(M.pluginSetOptedOut, ({ id, computer, out }, ctx) => {
      requireUser(ctx, "leave a plugin off an environment");
      if (o.pluginList === undefined) notServed("plugin.setOptedOut", "the synced plugin list isn't running on this environment");
      const top = topPluginIdOf(id);
      if (top !== id) throw new ContractError("invalid", `${id} is part of ${top}; a whole plugin is left off an environment`);
      const device = o.deviceOfComputer?.(computer);
      if (device === undefined) throw new ContractError("invalid", `not one of your environments: ${computer}`);
      o.pluginList!.setOptedOut(top, device, out);
      return { applied: true as const };
    }),
    [M.pluginRenameFolder.name]: handler(M.pluginRenameFolder, () => notServed("plugin.renameFolder", "a found folder is named by its manifest's id")),
  };
}

/** The plugin methods' names, registered from the daemon's start so a call before the registry opens gets an answer:
 *  the lists are empty until then, and anything else is refused while it opens. */
export const PLUGIN_METHOD_NAMES: readonly string[] = [
  "plugin.list", "plugin.get", "plugin.setEnabled", "plugin.setScope", "plugin.setPlace", "plugin.setComputers", "plugin.setOptedOut", "plugin.restart", "plugin.logs",
  "plugin.settings.get", "plugin.settings.set", "plugin.install", "plugin.remove", "plugin.update", "plugin.pin",
  "plugin.renameFolder", "plugin.confirmAdult", "plugin.dev.list", "plugin.dev.add", "plugin.dev.remove", "plugin.dev.renew",
  "plugin.index.list", "plugin.index.add", "plugin.index.remove", "plugin.index.search", "point.list", "point.active.list", "point.active.set", "command.list",
  "command.run", "glossary.query", "plugin.ui", "plugin.shown", "plugin.layer.api", "plugin.layer.call", "plugin.layer.watch", "plugin.layer.unwatch", "notify.send", "plugin.iconSource",
  "plugin.review", "plugin.connector.list",
];

/** What a method answers before the registry opens. */
export function beforePluginsOpen(method: string): unknown {
  if (method === "plugin.list") return { plugins: [], adultConfirmed: false };
  // The app re-reads `plugin.ui` on the nudge the registry's opening sends.
  if (method === "plugin.ui") return { plugins: [] };
  if (method === "plugin.iconSource") return {};
  if (method === "plugin.dev.list") return { folders: [] };
  if (method === "plugin.index.list") return { indexes: [] };
  if (method === "plugin.index.search") return { entries: [] };
  if (method === "plugin.connector.list") return { connectors: connectorList([]) };
  if (method === "point.list") return { points: [] };
  if (method === "point.active.list") return { points: [] };
  if (method === "command.list") return { commands: [] };
  // Thrown past the methods' own mapping (`handler`), so mapped here: a client reads the code in the error's data.
  throw toMethodError(new ContractError("not_yet", "the plugin registry is still opening; try again in a moment"));
}
