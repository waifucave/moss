// A plugin's settings (spec §5.4 "Settings", §5.9 `settings`): `settings.get`, `settings.watch` and `settings.set` in
// the plugin API, and `plugin.settings.get` / `plugin.settings.set` for the user's clients.
//
// * A plugin reads and changes only its own values, from its host half or its components alike. The keys are the
//   manifest's `settings`; any other key is `not_found`. A value not set reads as the manifest's `default`.
// * `scope`: `account` (synced with the account; lane H syncs the file), `device` (this computer only), `bot` (one
//   value per bot, so a call names `bot`) and `bot-device` (one per bot, this computer only).
// * Values are checked against the field: `string` (up to 8,192 characters), `number` (finite, within `min`/`max`),
//   `boolean`, `enum` (one of `options`), `color` (`#rrggbb` or `#rrggbbaa`). `null` goes back to the default.
// * A `secret` field never passes through here as a value: the plugin API refuses it (a plugin gets a secret only
//   through the keyed fetch, or `secrets.get` in a process of its own), and the user's `plugin.settings.set` puts it in
//   the credential store (`SecretStore`, owner the plugin, named by the key), so `plugin.settings.get` says only
//   whether one is stored.
// * The values sit in the fenced settings folder (`<home>/settings/plugins/<id>.json`), which no bot writes (§9.1).
import { BEDROCK_PLUGIN, bedrockFields } from "../../runtime-sdk/model-plugins/bedrock";
import { BOT_PORTRAIT, BOT_PORTRAIT_MAX, BotId, PLUGINS_METHODS, type ChangeResult, type PluginSettingView } from "@waifucave/moss-protocol";
import { verbs } from "../../approvals/verbs";
import { join } from "node:path";
import { ContractError, Listeners, type Unsubscribe } from "../../contracts/common";
import type { PluginRegistry } from "../../contracts/plugin-registry";
import type { SecretStore } from "../../contracts/secret-store";
import { settingFeeds, settingHost, settingHostTemplates, settingTemplated, type Setting } from "@waifucave/moss-plugin-sdk";
import type { CardOpener } from "../../devices/rpc";
import { handler, requireUser, type MethodHandler } from "../../rpc/handler";
import { isPhoneCaller } from "../../rpc/phone-door";
import { pluginPath } from "./storage";
import { lastKeptAside, readJsonOrKeepAside, writeJsonFlushed } from "../paths";
import { listenerArg, stringArg, type ApiHandlers } from "./router";
import { blocking } from "../../loop-watch";
import { onCardYes, type CardYesOutput } from "../card-yes";
import { nameInLine, titleWithName } from "../../approvals/title-name";

/** The most a setting's value may hold, as JSON, for a plugin's own layer to read it (a `string` field holds at most
 *  8,192 characters; a default is the manifest's). */
export const LAYER_SETTING_MAX = 8_300;

/** Whether a field has one value per bot: kept for every environment (`bot`), or for this one alone (`bot-device`). */
export const perBot = (f: { scope?: string } | undefined): boolean => f?.scope === "bot" || f?.scope === "bot-device";

/** The most a bot's picture takes as its setting's value: whose picture it is (another setting's value), a line break, and the picture. */
export const PORTRAIT_SETTING_MAX = BOT_PORTRAIT_MAX + 1_024;
/** What such a value holds, or undefined where it isn't one. */
export function portraitOf(value: unknown): { of: string; picture: string } | undefined {
  if (typeof value !== "string" || value.length > PORTRAIT_SETTING_MAX) return undefined;
  const at = value.indexOf("\n"), picture = value.slice(at + 1);
  return at < 1 || picture.length > BOT_PORTRAIT_MAX || !BOT_PORTRAIT.test(picture) ? undefined : { of: value.slice(0, at), picture };
}

/** What one plugin's file holds. */
export interface PluginSettingValues {
  account: Record<string, unknown>;
  device: Record<string, unknown>;
  bot: Record<string, Record<string, unknown>>;
}

export interface PluginSettingsBackend {
  read(pluginId: string): PluginSettingValues;
  write(pluginId: string, values: PluginSettingValues): void;
  /** When the plugin's file was last found damaged and moved aside: what it held then is gone without having been removed. */
  damagedAt?(pluginId: string): number | undefined;
}

const empty = (): PluginSettingValues => ({ account: {}, device: {}, bot: {} });

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

export function filePluginSettings(mossHome: string): PluginSettingsBackend {
  const file = (id: string) => `${pluginPath(join(mossHome, "settings", "plugins"), id)}.json`;
  // An edit writes back the object it read. Keep other versions' sections beside
  // that object without exposing them as settings to a running plugin.
  const sections = new WeakMap<PluginSettingValues, object>();
  return {
    read(id) {
      const f = file(id);
      const v = readJsonOrKeepAside(f, `${id}'s settings`);
      const { account, device, bot, ...other } = v;
      const values = { account: isObject(account) ? account : {}, device: isObject(device) ? device : {}, bot: isObject(bot) ? (bot as PluginSettingValues["bot"]) : {} };
      if (Object.keys(other).length) sections.set(values, other);
      return values;
    },
    write(id, values) {
      writeJsonFlushed(file(id), { ...sections.get(values), ...values });
    },
    damagedAt: (id) => lastKeptAside(file(id)),
  };
}

export function memoryPluginSettings(): PluginSettingsBackend {
  const data = new Map<string, PluginSettingValues>();
  return { read: (id) => structuredClone(data.get(id) ?? empty()), write: (id, v) => void data.set(id, structuredClone(v)) };
}

/** A choice that a different version of the manifest offered stays in storage.
 *  Don't pass it on to this plugin or select it on a page that can't show it. */
function effective(field: Setting, value: unknown): unknown {
  if (field.type === "enum" && !(field.options ?? []).some((o) => (typeof o === "string" ? o : o.value) === value)) return field.default;
  return value;
}

/** Checks a value for a field; returns it as stored. `secret` fields never take one here. */
export function checkSettingValue(key: string, field: Setting, value: unknown): unknown {
  const bad = (why: string) => new ContractError("invalid", `${key}: ${why}`);
  switch (field.type) {
    case "string":
      if (field.about === "portrait") {
        if (value !== "" && portraitOf(value) === undefined) throw bad(`the setting's value it is a picture of, a line break, and a WebP or PNG as a data: URL of up to ${BOT_PORTRAIT_MAX.toLocaleString("en-US")} characters, or ""`);
        return value;
      }
      if (typeof value !== "string" || value.length > 8192) throw bad("a string of up to 8,192 characters");
      return value;
    case "number":
      if (typeof value !== "number" || !Number.isFinite(value)) throw bad("a number");
      if (field.min !== undefined && value < field.min) throw bad(`at least ${field.min}`);
      if (field.max !== undefined && value > field.max) throw bad(`at most ${field.max}`);
      return value;
    case "boolean":
      if (typeof value !== "boolean") throw bad("true or false");
      return value;
    case "enum": {
      const options = (field.options ?? []).map((o) => (typeof o === "string" ? o : o.value));
      if (typeof value !== "string" || !options.includes(value)) throw bad(`one of ${options.join(", ")}`);
      return value;
    }
    case "color":
      if (typeof value !== "string" || !/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(value)) throw bad("a color, #rrggbb or #rrggbbaa");
      return value;
    case "secret":
      throw new ContractError("refused", `${key} is a secret: the user sets it, and the plugin gets it only through the keyed fetch or secrets.get`);
    default:
      throw bad(`a setting of a type this MOSS doesn't know (${String((field as { type?: unknown }).type)})`);
  }
}

export interface PluginSettingsOptions extends CardYesOutput {
  registry: Pick<PluginRegistry, "get"> & Partial<Pick<PluginRegistry, "watch">>;
  backend: PluginSettingsBackend;
  /** The bots that are there, once they are known: a value kept for another counts for nothing. */
  bots?: () => readonly string[] | undefined;
  /** For `secret` fields: the credential store (C's). Absent: a secret can't be set here. */
  secrets?: Pick<SecretStore, "set" | "delete" | "list">;
  /** The sealed card for a change to a setting that feeds a host (`settingHostTemplates`): the old host and the new.
   *  Absent, such a change is refused (nothing may move a plugin's keys to another host without the user's yes). */
  openCard?: CardOpener;
}

/** One change: the plugin and its key (and bot, for a `bot` value). */
export interface SettingChange {
  pluginId: string;
  key: string;
  bot?: string;
}

export class PluginSettings {
  readonly #o: PluginSettingsOptions;
  readonly #changes = new Listeners<SettingChange>();

  constructor(o: PluginSettingsOptions) {
    this.#o = o;
    // A plugin changed (an update may have made a plain field a secret): its plaintext goes at once.
    o.registry.watch?.((c) => {
      if (c.type === "entries" || c.type === "removed") return;
      try {
        if (o.registry.get(c.id) !== undefined) void this.scrubSecrets(c.id).catch(() => {});
      } catch {
        /* not a plugin with settings */
      }
    });
  }

  /** The manifest's field, or `not_found`. */
  field(pluginId: string, key: string): Setting {
    const record = this.#o.registry.get(pluginId);
    if (record === undefined) throw new ContractError("not_installed", `${pluginId} isn't installed`);
    const settings = record.manifest?.settings;
    const f = settings !== undefined && Object.hasOwn(settings, key) ? settings[key] : undefined;
    if (f === undefined) throw new ContractError("not_found", `${pluginId} has no setting ${key}`);
    return f;
  }

  fields(pluginId: string): [string, Setting][] {
    const record = this.#o.registry.get(pluginId);
    if (record === undefined) throw new ContractError("not_installed", `${pluginId} isn't installed`);
    return Object.entries(record.manifest?.settings ?? {});
  }

  #slot(values: PluginSettingValues, field: Setting, key: string, bot: string | undefined, make: boolean): Record<string, unknown> | undefined {
    const scope = field.scope ?? "account";
    if (perBot(field)) {
      if (bot === undefined || !BotId.safeParse(bot).success) throw new ContractError("invalid", `${key} has one value per bot: name the bot`);
      if (values.bot[bot] === undefined && make) values.bot[bot] = {};
      return values.bot[bot];
    }
    return scope === "device" ? values.device : values.account;
  }

  /** The value in effect, or undefined; `secret` fields are refused (see the header). */
  get(pluginId: string, key: string, bot?: string): unknown {
    const field = this.field(pluginId, key);
    if (field.type === "secret") checkSettingValue(key, field, undefined);
    const slot = this.#slot(this.#o.backend.read(pluginId), field, key, bot, false);
    return slot !== undefined && Object.hasOwn(slot, key) ? effective(field, slot[key]) : field.default;
  }

  /** Whether what a bot's field depends on (`dependsOn`, and what that one depends on) holds something else than its default. */
  #useful(slot: Record<string, unknown> | undefined, fields: Record<string, Setting>, key: string, hops = 0): boolean {
    const need = fields[key]?.dependsOn, f = need === undefined || !Object.hasOwn(fields, need) ? undefined : fields[need]!;
    if (need === undefined || f === undefined || hops > 8) return true;
    return (slot !== undefined && Object.hasOwn(slot, need) ? effective(f, slot[need]) : f.default) !== f.default && this.#useful(slot, fields, need, hops + 1);
  }

  /** Whether a bot's switch is on for a bot that is there. */
  #someBot(values: PluginSettingValues, fields: Record<string, Setting>, key: string): boolean {
    const there = this.#o.bots?.(), f = fields[key]!;
    return Object.entries(values.bot).some(([bot, slot]) => (there === undefined || there.includes(bot)) && (Object.hasOwn(slot, key) ? slot[key] : f.default) === true && this.#useful(slot, fields, key));
  }

  /** All its values as they are kept, no secret among them: what a plugin may do its work by. */
  valuesOf(pluginId: string): PluginSettingValues { return this.#o.backend.read(pluginId); }

  /** Sets (or with `null`/undefined resets) a value; `secret` fields are refused (the user's go through `setByUser`). */
  set(pluginId: string, key: string, value: unknown, bot?: string): void {
    const field = this.field(pluginId, key);
    const stored = value === null || value === undefined ? undefined : checkSettingValue(key, field, value);
    if (field.type === "secret") checkSettingValue(key, field, value);
    const values = this.#o.backend.read(pluginId);
    const slot = this.#slot(values, field, key, bot, true)!;
    if (stored === undefined) delete slot[key];
    else slot[key] = stored;
    // Without what it depends on, a switch only the person turns on is off again: a value given later by a tool or another device finds it off.
    const off: string[] = [];
    if (perBot(field) && (stored ?? field.default) === field.default) {
      for (const [k, f] of this.fields(pluginId)) if (f.userOnly === true && f.dependsOn === key && perBot(f) && slot[k] === true) { delete slot[k]; off.push(k); }
    }
    this.#o.backend.write(pluginId, values);
    for (const k of [key, ...off]) this.#changes.emit({ pluginId, key: k, ...(perBot(field) && bot !== undefined ? { bot } : {}) });
  }

  /** The plugin's own change, through the plugin API: a setting that feeds a host its keys or requests go to is
   *  refused (the controller's ruling: only the user moves a host, on the card; a template may be the whole host). */
  setByPlugin(pluginId: string, key: string, value: unknown, bot?: string, byHand = false): void {
    if (settingTemplated(this.#o.registry.get(pluginId)?.manifest, key)) {
      throw new ContractError("refused", `${key} is written into what the plugin runs or reaches: only the user changes it, on a sealed card`);
    }
    if (!byHand) this.#handOnly(pluginId, key, value);
    this.set(pluginId, key, value, bot);
  }

  /** A setting only the person switches on, by hand. */
  #handOnly(pluginId: string, key: string, value: unknown): void {
    const f = this.field(pluginId, key);
    if (f.userOnly === true && value === true) throw new ContractError("refused", `Only the person switches this on, in MOSS on this environment.`);
  }

  /** The user's change (`plugin.settings.set`), from any client: a `secret` goes into the credential store and never
   *  comes back; a setting that feeds a host the plugin's keys or requests go to (`settingHostTemplates`) changes only
   *  after the user's yes on a sealed card naming the old host and the new. */
  async setByUser(pluginId: string, key: string, value: unknown, bot?: string, o: { noSecret?: boolean; byHand?: boolean } = {}): Promise<ChangeResult> {
    const field = this.field(pluginId, key);
    if (o.byHand !== true) this.#handOnly(pluginId, key, value);
    // From the Plugins page (main sets `noSecret`): a secret is never set, replaced or cleared by a page call; the
    // app's own key dialog does it (the controller's ruling, 2026-11-11). The kind is the manifest's, never the page's.
    if (o.noSecret === true && field.type === "secret") throw new ContractError("refused", `${key} is a key: it is entered, replaced or removed only in MOSS's own key dialog`);
    if (field.type !== "secret") {
      const moves = this.#hostsMoved(pluginId, key, value, bot);
      if (moves.length === 0) {
        this.set(pluginId, key, value, bot);
        // The person's own first pick here of what such a switch depends on switches it on.
        if (o.byHand === true && bot !== undefined && perBot(field) && value !== null && value !== undefined && value !== field.default) {
          for (const [k, f] of this.fields(pluginId)) if (f.userOnly === true && f.dependsOn === key && perBot(f) && !Object.hasOwn(this.#o.backend.read(pluginId).bot[bot] ?? {}, k)) this.set(pluginId, k, true, bot);
        }
        return { applied: true };
      }
      // Checked before the card is raised: a value the field refuses never reaches it.
      if (value !== null && value !== undefined) checkSettingValue(key, field, value);
      if (this.#o.openCard === undefined) throw new ContractError("refused", `${key} decides where ${pluginId} sends its requests and keys; changing it needs a sealed card, and this environment's approval broker isn't running`);
      const n = this.#o.registry.get(pluginId)?.name;
      const name = typeof n === "string" ? n : pluginId;
      const opened = await this.#o.openCard({
        kind: "change", origin: "user", computers: [], effect: "other", change: "plugin-setting-host", options: verbs("Change"),
        words: settingHostTemplates(this.#o.registry.get(pluginId)?.manifest).some((t) => t.keys.includes(key))
          ? { title: "Change where it sends?", does: `send ${nameInLine(name) ?? "this plugin"}'s requests to another address`, acts: ["detail", ...(nameInLine(name) === undefined ? ["source"] : [])] }
          : { title: "Change a plugin's setting?", does: `change what ${nameInLine(name) ?? "this plugin"} runs with`, acts: ["detail", "source"] },
        fields: {
          // The plugin's name and its setting's key are the plugin's own text: rows (the name marked as one), never words of the engine's title.
          title: { type: "text", text: settingHostTemplates(this.#o.registry.get(pluginId)?.manifest).some((t) => t.keys.includes(key))
            ? titleWithName({ kind: "plugin", record: this.#o.registry.get(pluginId) }, name, (n) => `Send ${n}'s requests somewhere else?`, "Send a plugin's requests somewhere else?")
            : titleWithName({ kind: "plugin", record: this.#o.registry.get(pluginId) }, name, (n) => `Change what ${n} runs with?`, "Change a setting a plugin passes into the programs it runs?") },
          source: { type: "rows", rows: [{ label: "Plugin", value: name, name: true }, { label: "Setting", value: key }] },
          detail: { type: "list", items: [...moves.map((m) => `${m.from} → ${m.to}`), "The setting is written into where the plugin sends its requests or what it runs, with the keys it uses."] },
        },
      });
      onCardYes(this.#o, opened.card, "plugin-setting-host", opened.allowed, () => {
        this.set(pluginId, key, value, bot);
        return undefined;
      });
      if (opened.card === undefined) {
        if (!(await opened.allowed)) throw new ContractError("refused", `${key} wasn't changed`);
        return { applied: true };
      }
      return { applied: false, card: opened.card };
    }
    if (this.#o.secrets === undefined) throw new ContractError("locked", "the credential store isn't open on this environment");
    const ref = { owner: { kind: "plugin" as const, pluginId }, name: key };
    if (value === null || value === undefined) await this.#o.secrets.delete(ref);
    else if (typeof value !== "string" || value.length === 0 || value.length > 16_384) throw new ContractError("invalid", `${key}: a secret is a string of 1 to 16,384 characters`);
    else await this.#o.secrets.set(ref, value);
    this.#changes.emit({ pluginId, key });
    return { applied: true };
  }

  /** The hosts that change if `key` takes `value`: each template that names the key, rendered with the values in
   *  effect now and with the new one. */
  #hostsMoved(pluginId: string, key: string, value: unknown, bot: string | undefined): { from: string; to: string }[] {
    const manifest = this.#o.registry.get(pluginId)?.manifest;
    if (!settingTemplated(manifest, key)) return [];
    const templates = settingHostTemplates(manifest).filter((t) => t.keys.includes(key));
    if (templates.length === 0) {
      // Written into a program, its arguments or environment, or another field (or a tree with open network): the
      // value itself, old and new, since the core can't tell where it ends up.
      const before = (() => {
        try {
          return this.get(pluginId, key, bot);
        } catch {
          return undefined;
        }
      })();
      const after = value === null || value === undefined ? (this.field(pluginId, key) as { default?: unknown }).default : value;
      const show = (v: unknown) => (v === undefined ? "(not set)" : String(v).slice(0, 200));
      return show(before) === show(after) ? [] : [{ from: `${key}: ${show(before)}`, to: show(after) }];
    }
    const now: Record<string, unknown> = {};
    for (const k of new Set(templates.flatMap((t) => t.keys))) {
      try {
        now[k] = this.get(pluginId, k, bot);
      } catch {
        now[k] = undefined;
      }
    }
    const next = { ...now, [key]: value === null || value === undefined ? (this.field(pluginId, key) as { default?: unknown }).default : value };
    return templates.map((t) => ({ from: settingHost(t.template, now), to: settingHost(t.template, next) })).filter((m) => m.from !== m.to);
  }

  /** A field that is a `secret` now but held a plain value before (an update changed its type, #332's review): the
   *  value moves into the credential store (when there is one, and no secret is stored yet) and is scrubbed from the
   *  settings file either way. Returns the keys moved or scrubbed. */
  async scrubSecrets(pluginId: string): Promise<string[]> {
    const secretKeys = this.fields(pluginId).filter(([, f]) => f.type === "secret").map(([k]) => k);
    if (secretKeys.length === 0) return [];
    const values = this.#o.backend.read(pluginId);
    const slots = [values.account, values.device, ...Object.values(values.bot)];
    const scrubbed: string[] = [];
    for (const key of secretKeys) {
      const found = slots.find((s) => Object.hasOwn(s, key));
      if (found === undefined) continue;
      const plain = found[key];
      if (this.#o.secrets !== undefined && typeof plain === "string" && plain !== "" && plain.length <= 16_384) {
        const ref = { owner: { kind: "plugin" as const, pluginId }, name: key };
        const stored = (await this.#o.secrets.list({ kind: "plugin", pluginId })).some((m) => m.ref.name === key);
        if (!stored) await this.#o.secrets.set(ref, plain);
      }
      for (const s of slots) delete s[key];
      scrubbed.push(key);
    }
    if (scrubbed.length > 0) this.#o.backend.write(pluginId, values);
    return scrubbed;
  }

  /** The fields as Settings shows them; a secret's value never, only whether one is stored. */
  async views(pluginId: string, bot?: string): Promise<PluginSettingView[]> {
    await this.scrubSecrets(pluginId);
    const values = this.#o.backend.read(pluginId);
    const fields = this.fields(pluginId), byKey = Object.fromEntries(fields);
    const stored = new Set((this.#o.secrets && fields.some(([, f]) => f.type === "secret")
      ? await this.#o.secrets.list({ kind: "plugin", pluginId }) : []).map((m) => m.ref.name));
    // The same scan as settingTemplated, once for this view. A later view may have a different manifest.
    let templated: Set<string> | undefined;
    const asks = (key: string) => (templated ??= new Set(settingFeeds(this.#o.registry.get(pluginId)?.manifest).map((feed) => feed.key))).has(key);
    const result = blocking("plugin settings: views", () => fields.map(([key, f]) => {
      const scope: PluginSettingView["scope"] = perBot(f) ? "bot" : (f.scope as "account" | "device" | undefined) ?? "account";
      // Its title and description as the manifest has them (a language map included); an enum's choices and a number's
      // bounds, for a control; `asks` when the value feeds what the plugin runs or reaches (`settingTemplated`), so the
      // user's change to it may ask on a sealed card first.
      const base = {
        key, type: f.type, title: f.title ?? key, ...(f.description !== undefined ? { description: f.description } : {}), scope, required: f.required === true, ...(f.hidden === true && f.type !== "secret" ? { hidden: true as const } : {}),
        ...(f.type === "enum" && f.options !== undefined ? { options: f.options } : {}),
        ...(f.type === "string" && f.choices !== undefined ? { choices: true as const } : {}),
        ...(scope === "bot" && f.about === "look" ? { about: f.about } : {}),
        ...(scope === "bot" && bot !== undefined && !this.#useful(values.bot[bot], byKey, key) ? { idle: true as const } : {}),
        ...(scope === "bot" && bot === undefined && f.type === "boolean" && this.#someBot(values, byKey, key) ? { someBot: true as const } : {}),
        ...(scope !== "bot" && f.page !== undefined && this.#o.registry.get(pluginId)?.source === "bundled" ? { page: f.page } : {}),
        ...(f.type === "number" && f.min !== undefined ? { min: f.min } : {}),
        ...(f.type === "number" && f.max !== undefined ? { max: f.max } : {}),
        ...(f.type !== "secret" && asks(key) ? { asks: true as const } : {}),
      };
      if (f.type === "secret") return { ...base, set: stored.has(key) };
      const slot = scope === "bot" ? (bot === undefined ? undefined : values.bot[bot]) : scope === "device" ? values.device : values.account;
      const set = slot !== undefined && Object.hasOwn(slot, key);
      const value = set ? effective(f, slot[key]) : f.default;
      return { ...base, ...(value === undefined ? {} : { value }), set };
    }));
    return pluginId === BEDROCK_PLUGIN ? bedrockFields(result) : result;
  }

  /** What the plugin's own UI layer reads of its settings (`plugin.layer.call`'s `settings.get`): a field's value in
   *  effect (its stored value or the manifest's default) at its scope, account, device or bot, as the host half reads it
   *  (F2: a `bot` field for the bot the call names, any bot; with no bot named, a `bot` field reads as nothing); a `secret`
   *  field only as `{ set }`, never its value; a value over LAYER_SETTING_MAX characters of JSON nothing. With a key,
   *  that field (an unknown key is `not_found`); without, every field by key. */
  async layerView(pluginId: string, key?: string, bot?: string): Promise<unknown> {
    if (key !== undefined) this.field(pluginId, key);
    if (bot !== undefined && !BotId.safeParse(bot).success) throw new ContractError("invalid", "which bot?");
    const views = await this.views(pluginId, bot), byKey = Object.fromEntries(this.fields(pluginId));
    const seen = (v: PluginSettingView): unknown => {
      if (v.type === "secret") return { set: v.set === true };
      if ((v.scope === "bot" && bot === undefined) || v.value === undefined) return undefined;
      let size = Infinity;
      try { size = JSON.stringify(v.value).length; } catch { /* not JSON: nothing */ }
      return size <= (byKey[v.key]?.about === "portrait" ? PORTRAIT_SETTING_MAX + 16 : LAYER_SETTING_MAX) ? v.value : undefined;
    };
    if (key !== undefined) return seen(views.find((v) => v.key === key)!);
    const out: Record<string, unknown> = {};
    for (const v of views) {
      const value = seen(v);
      if (value !== undefined) out[v.key] = value;
    }
    return out;
  }

  /** The plugin's own page changing one of its settings (`plugin.layer.call`'s `settings.set`), with no card: the
   *  plugin API's own rule (`setByPlugin`: a setting written into what the plugin runs or reaches is refused; a `bot`
   *  field names its bot, any bot, as the host half's does), and besides never a `secret` field (only the app's key
   *  dialog sets one) and nothing over LAYER_SETTING_MAX characters of JSON. The value is checked against the field's
   *  kind; `null` goes back to the default. Its change is the plugin's own `plugin_settings_changed`. `byHand`: the app says that it is
   *  the person's own press in that page, which a setting only they switch on takes. */
  layerSet(pluginId: string, key: string, value: unknown, bot?: string, byHand = false): void {
    const field = this.field(pluginId, key);
    if (field.type === "secret") throw new ContractError("refused", `${key} is a key: it is entered only in MOSS's own key dialog`);
    let size = Infinity;
    try { size = JSON.stringify(value ?? null).length; } catch { /* not JSON */ }
    if (size > (this.field(pluginId, key).about === "portrait" ? PORTRAIT_SETTING_MAX + 16 : LAYER_SETTING_MAX)) throw new ContractError("invalid", `${key}: the value is too large`);
    this.setByPlugin(pluginId, key, value, perBot(field) ? bot : undefined, byHand);
  }

  watch(fn: (change: SettingChange) => void): Unsubscribe {
    return this.#changes.add(fn);
  }
}

const botOpt = (v: unknown): string | undefined => (typeof v === "object" && v !== null && typeof (v as { bot?: unknown }).bot === "string" ? (v as { bot: string }).bot : undefined);

export function settingsApi(settings: PluginSettings): ApiHandlers {
  return {
    "settings.get": (ctx, args) => args[0] === null ? settings.layerView(ctx.pluginId, undefined, botOpt(args[1])) : settings.get(ctx.pluginId, stringArg(args, 0, "a setting key", 128), botOpt(args[1])),
    "settings.set": (ctx, args) => void settings.setByPlugin(ctx.pluginId, stringArg(args, 0, "a setting key", 128), args[1], botOpt(args[2])),
    "settings.watch": (ctx, args): Unsubscribe => {
      const key = args[0] === null ? null : stringArg(args, 0, "a setting key", 128);
      if (key !== null) settings.field(ctx.pluginId, key);
      const listener = listenerArg<string>(args, 1);
      return settings.watch((c) => {
        if (c.pluginId === ctx.pluginId && (key === null || c.key === key)) listener(c.key);
      });
    },
  };
}

/** `plugin.settings.get` and `plugin.settings.set` on the user's connections. */
export function pluginSettingsMethods(settings: PluginSettings): Record<string, MethodHandler> {
  const M = PLUGINS_METHODS;
  return {
    [M.pluginSettingsGet.name]: handler(M.pluginSettingsGet, async (p, ctx) => {
      const fields = await settings.views(p.id, p.bot);
      if (!isPhoneCaller(ctx.caller)) return { settings: fields };
      // The order is the one hidden window preference used on phones. Public fields
      // keep their normal controls. Neither a secret nor a bot field belongs here.
      const shown = fields.filter((f) => f.scope !== "bot" && f.type !== "secret" &&
        (!f.hidden || (p.id === "moss/panel" && f.key === "sections" && f.type === "string" && f.scope === "account")));
      return { settings: shown };
    }),
    [M.pluginSettingsSet.name]: handler(M.pluginSettingsSet, async (p, ctx) => {
      requireUser(ctx, "change a plugin's settings");
      return settings.setByUser(p.id, p.key, p.value, p.bot, { noSecret: p.noSecret === true, byHand: p.byHand === true && ctx.caller.kind === "user" && ctx.caller.client === "app" });
    }),
  };
}
