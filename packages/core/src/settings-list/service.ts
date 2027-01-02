// The one settings list's engine side (G1): this environment's own list, the other environments' last records, and the
// one change call.
//
// * Read (`list`): this environment's current record, and every other environment's from its last record on the stream
//   (`settings-list:`, one record per environment, its id the device id). Each entry's `change` is worked out here for
//   the caller (who.ts), from the owner's rule in the record. Where the record doesn't hold the whole list, that
//   environment is asked for it while it can be reached (whole.ts), and the record is what is shown until then.
// * Change (`set`): on this environment, the entry's rule for the caller (who.ts), the value against its kind, then the
//   setter, which calls the handler that owns the value. On another environment, the same call there by the one door (an older
//   MOSS: a link request, served by one that names `settings-1`): refused at once when it is off, and with the
//   older-MOSS line when its MOSS doesn't name the feature. A phone's change for an environment it isn't paired with goes
//   through here the same way.
// * Publish: after a change here or a heard change of a handler's value (`heard`), the list is built
//   again; when it differs from the last one published, its record is told to the stream and `settings_changed` goes out.
//   A record that arrives for another environment is told the same way.
// * A record about environment X that X didn't write is not applied. A record never holds a secret: an entry of kind
//   `secret` carries only `set`.
import { LINK_FEATURE_SETTINGS, LINK_FEATURE_SETTINGS_ICON, SETTINGS_ENTRIES_MAX, SETTINGS_LIST_METHODS, SETTINGS_WHOLE_MAX, SettingsEntry, SettingsRecordEntry, type SettingChange, type SettingsComputerList, type SettingValue, SETTING_RULES, type SettingChoice, settingChoiceList, type SettingChoiceList } from "@waifucave/moss-protocol";
import { activeCatalog } from "../runtime-sdk/model-plugins/catalog-source";
import { bedrockModelName, bedrockPrice } from "../runtime-sdk/model-plugins/bedrock";
import { CLAUDE_ON_GOOGLE, claudeOnGoogleName, claudeOnGooglePrice } from "../runtime-sdk/model-plugins/google-cloud";
import { placeRefusal } from "../runtime-sdk/model-plugins/place-refusal";
import { changePolicy, isReviewSetting, needsTheirYes } from "./change-policy";
import { z } from "zod";
import { ContractError } from "../contracts/common";
import { blocking, during } from "../loop-watch";
import type { RecordFrom, RecordSource } from "../sync/record-stream";
import { JOB_MODELS, gatherSettings, readSettingsState, settingsEntries, checkValue, plainText, pluginOfChoiceList, type OwnSetting, type SettingsParts, type SettingsSources } from "./entries";
import { botLevel } from "../bots/level";
import { holdsAll, limited, PARTIAL_ID, WholeLists } from "./whole";
import { changeFor, refusalOf, type EntryClass, type SettingsCaller } from "./who";

/** One environment as the list knows it: from the device list and the environments' registry. */
export interface SettingsComputer {
  name: string;
  device: string;
  self: boolean;
  online: boolean;
}

export interface SettingsListOptions {
  sources: SettingsSources;
  /** Every environment of the person's, this one included. */
  computers(): SettingsComputer[];
  /** The link features a live link to this device named, or undefined with no live link. */
  peerFeatures(device: string): readonly string[] | undefined;
  /** The call made on another environment, as the person's, by the one door (`KeptThere.carry`), once the sessions are up. */
  carry?(computer: string, method: string, params: Record<string, unknown>, older: () => Promise<unknown>): Promise<unknown> | undefined;
  /** What an environment is called by its own device's record: the person may have renamed it here. */
  linkName?(device: string): string | undefined;
  /** Says to another environment, which asked for this one's list, that it changed (`SettingsChangedThere`). */
  tell?(computer: string): Promise<unknown> | undefined;
  /** One request over the link to another environment whose MOSS is older. */
  request(device: string, method: string, params: unknown): Promise<unknown>;
  /** When each environment's record was last written (the stream's own time), when the stream runs. */
  recordTime?(device: string): number | undefined;
  /** The other environments' last records, kept across restarts (the values; the stream keeps only their versions). */
  store: SettingsRecordStore;
  /** Tells the stream this environment's record changed. */
  published?(device: string): void;
  emit(event: { type: "settings_changed"; ts: number; computer: string; ids: string[] }): void;
  now(): number;
  log?(line: string): void;
}

/** One other environment's last record: its text, and when it was taken here. */
export interface StoredSettingsRecord {
  text: string;
  at: number;
}

/** Where the records' texts are kept: one per environment, by device id. */
export interface SettingsRecordStore {
  read(): Record<string, StoredSettingsRecord>;
  /** Awaited before the stream says this environment holds the record. A read right after sees it. */
  write(all: Record<string, StoredSettingsRecord>): void | Promise<void>;
}

/** The most bytes a record's text may have (the stream's own cap is 64 KiB). */
export const SETTINGS_RECORD_MAX_BYTES = 60 * 1024;

/** The most the other environments' whole lists may have in one answer to a phone. */
const PHONE_WHOLES_MAX_BYTES = 2 * 1024 * 1024;
/** And how much of its own environment's list, past the first entries. */
const PHONE_OWN_MAX_BYTES = 1024 * 1024;

/** Changes come several at a time, and a phone's Settings read again at each: the reads just after the one that was theirs are theirs too. */
const PHONE_AGAIN_MS = 3_000;

/** A phone's Settings read the list again at once when they hear of a change: a read later than this is no answer to it. */
const PHONE_DUE_MS = 15_000;
/** A touch reads the list while Settings are open too, so a read that `reads.list` doesn't follow ends them only after this long. */
const PHONE_LOOKS_MS = 60_000;

/** What is known of a phone that reads the list. */
interface PhoneLook {
  /** It says itself when a page of settings is open: the rest here is for one that doesn't. */
  says: boolean;
  /** Its Settings are open, as far as can be told. */
  looks: boolean;
  /** Its first read since they last showed to be. */
  unfollowed?: number;
  /** When they were last told of something: the next read is for them. */
  dueAt?: number;
  /** When such a read was last made. */
  at?: number;
  /** Its last read was given what there is. */
  served: boolean;
  /** The environments it has whole. */
  whole: Set<string>;
}

const RecordText = z.array(z.unknown()).max(512);
/** A record's rule as a class. The rule is an open string: one this MOSS doesn't know (a newer MOSS's) is read as
 *  `here`, changeable only on its own environment (shown, not editable from elsewhere), never as free to change. */
export const toRule = (r: string): EntryClass => ((SETTING_RULES as readonly string[]).includes(r) ? (r as EntryClass) : "here");
const bytes = (s: string) => new TextEncoder().encode(s).length;

// Keep the ordinary settings and each bot's own controls ahead of repeating
// plugin fields when space is tight. The selected rows retain their page order.
function priority(id: string): number {
  if (id.startsWith("plugin:") || id.includes(".plugin:")) return 3;
  if (/^(tools:|opensky:com\.|push\.session\.)/.test(id)) return 2;
  return id.startsWith("bot:") ? 1 : 0;
}

/** The entries that go to who takes no more than `most`, in their order, under the line that there are more. */
function firstSettings<T extends { id: string }>(own: readonly T[], line: T, most = SETTINGS_ENTRIES_MAX): readonly T[] {
  if (own.length <= most) return own;
  const all = own.filter((e) => e.id !== PARTIAL_ID);
  const kept = new Set([...all].sort((a, b) => priority(a.id) - priority(b.id)).slice(0, most - 1));
  return [line, ...all.filter((e) => kept.has(e))];
}
/** That line as a caller reads it. */
const cutLine = (asOf: number): SettingsEntry => { const { rule: _rule, ...line } = limited(false); return { ...line, change: "no", asOf }; };

/** A record's entries, each that parses; one that doesn't (a newer MOSS's) is skipped, never the whole record. */
export function recordEntries(text: string): SettingsRecordEntry[] {
  let raw: unknown;
  try { raw = JSON.parse(text); } catch { return []; }
  const list = RecordText.safeParse(raw);
  if (!list.success) return [];
  const out: SettingsRecordEntry[] = [];
  for (const e of list.data) {
    const p = SettingsRecordEntry.safeParse(e);
    if (p.success) out.push(p.data);
  }
  return out;
}

/** The entry as this caller reads it. */
export function entryFor(e: SettingsRecordEntry, caller: SettingsCaller, asOf: number): SettingsEntry {
  const { rule, ...rest } = e;
  const change: SettingChange = changeFor(toRule(rule), caller);
  if (e.id === "model.localFiles" && caller.kind !== "app" && rest.choices) {
    // The local app alone offers to remove the working copy before the download.
    rest.choices = rest.choices.map((c) => c.value === "again" && c.confirm ? { value: "again", title: "Download again" } : c);
  }
  // Older engines send their five real choices. They have not adopted the new bot policy.
  if (e.id === "computer.level" && e.choices?.length === 2 && e.choices.some(c => c.value === "ask-risky") && e.choices.some(c => c.value === "automatic")) {
    return { ...rest, value: botLevel(e.value), change, asOf };
  }
  return { ...rest, change, asOf };
}

const PeerSetParams = z.object({ id: z.string().min(1).max(300), value: z.union([z.boolean(), z.number().finite(), z.string().max(8192), z.null()]), confirmed: z.boolean().optional(), byBot: z.boolean().optional() });
const PeerChoicesParams = z.object({ list: z.string().min(1).max(64) });
const PeerIconParams = z.object({ id: z.string().min(1).max(300) });

/** How long a burst of `heard` events settles before the background rebuild: listings answer one after another
 *  at start-up, and rebuilding the whole list (every plugin's fields, every bot's entries) behind each answer
 *  chained build after build for tens of seconds. A read in the settle window still builds at once. */
const HEARD_SETTLE_MS = 250;

export class SettingsList {
  readonly #o: SettingsListOptions;
  #ownText: string | undefined;
  #publishedAt = 0;
  #building: Promise<OwnSetting[]> | undefined;
  #again = false;
  /** The parts read last, until an event says one may have moved (or a read of one failed). */
  #parts: SettingsParts | undefined;
  /** What the list was built from last, and the list: the same again builds nothing. */
  #builtFrom: string | undefined;
  #own: OwnSetting[] = [];
  /** The record's entries as another environment reads them, each by its text: checked once, when it first appears. */
  #shown = new Map<string, { text: string; entry: SettingsRecordEntry }>();
  #heardTimer: ReturnType<typeof setTimeout> | undefined;
  /** The other environments' whole lists, where a record doesn't hold one. */
  readonly #wholes: WholeLists;
  /** The environments that asked for this one's list since it last changed. */
  readonly #askers = new Set<string>();
  /** The phones that read the list for their Settings (`phoneLooks`). */
  readonly #phones = new Map<string, PhoneLook>();

  invalidate(): void {
    this.#parts = undefined;
    if (this.#building) this.#again = true;
  }

  /** Stops the settled background rebuild (the wiring's stop). An explicit read still builds. */
  stop(): void {
    if (this.#heardTimer !== undefined) { clearTimeout(this.#heardTimer); this.#heardTimer = undefined; }
  }

  constructor(o: SettingsListOptions) {
    this.#o = o;
    this.#wholes = new WholeLists({
      ...(o.carry ? { carry: (...of) => o.carry!(...of) } : {}), ...(o.log ? { log: (line) => o.log!(line) } : {}),
      changed: (computer, ids) => this.#changedThere(computer, ids),
    });
  }

  #changedThere(computer: string, ids: string[]): void { this.changeSaid(); this.#o.emit({ type: "settings_changed", ts: this.#o.now(), computer, ids: ids.slice(0, 512) }); }

  /** `settings_changed` goes out: a phone whose Settings are open reads the list again on it, and that read is for them. */
  changeSaid(): void {
    const now = this.#o.now();
    for (const p of this.#phones.values()) {
      if (p.unfollowed !== undefined && now - p.unfollowed >= PHONE_LOOKS_MS) p.looks = false;
      if (p.looks) p.dueAt = now;
    }
  }

  /** For the phone apps that don't say that a page of settings is open (`look`): they read `reads.list` after most of the times their Settings
   *  read the list, and after none of its other readers (the time zone on a touch, a card, a routine). What Settings just read was the copies,
   *  so the others are asked now, and `settings_changed` has them read again. */
  phoneLooks(device: string): void {
    const p = this.#phones.get(device);
    if (p === undefined || p.says) return;
    p.looks = true;
    delete p.unfollowed;
    if (p.served) return;
    p.dueAt = this.#o.now();
    const { others } = this.#others();
    for (const { c, row } of others) void this.#wholes.read(c, row.entries, false).then((held) => { if (held !== undefined && p.dueAt !== undefined) this.#changedThere(c.name, []); });
    // (Nothing is missing from what it has.)
    if (others.length === 0) { p.served = true; delete p.dueAt; }
  }

  /** `computer` says that its list changed, or a change was made there from here: what is open reads it again. */
  changedThere(computer: string): void {
    const want = computer.toLowerCase();
    const c = this.#o.computers().find((x) => !x.self && (x.name.toLowerCase() === want || this.#linkName(x).toLowerCase() === want));
    if (c !== undefined && this.#wholes.moved(c.device)) this.#changedThere(c.name, []);
  }

  #linkName(c: SettingsComputer): string { return this.#o.linkName?.(c.device) ?? c.name; }

  /** The link to another environment went: its record's copy is what there is of it. */
  away(device: string): void {
    this.#askers.delete(device);
    const c = this.#o.computers().find((x) => x.device === device);
    if (this.#wholes.drop(device) && c !== undefined) this.#changedThere(c.name, []);
  }

  /** This environment's own list, for another of the person's (`settings.list` from there): its own alone, and a word when it changes. `cut`: that one
   *  didn't say that it takes all of a long one. */
  async listFor(device: string, cut = false): Promise<SettingsComputerList[]> {
    // (Built first: what was still to be taken is in the answer, and no change after it.)
    await this.#read();
    this.#askers.add(device);
    return this.list({ kind: "peer", device }, this.#self().name, false, cut);
  }

  #tellAskers(): void {
    for (const device of [...this.#askers]) {
      this.#askers.delete(device);
      const c = this.#o.computers().find((x) => x.device === device);
      if (c === undefined) continue;
      // (It didn't take it: the next change is told again, or its link is gone and it asks anew.)
      this.#o.tell?.(this.#linkName(c))?.catch(() => { if (this.#o.peerFeatures(device) !== undefined) this.#askers.add(device); });
    }
  }

  #self(): SettingsComputer {
    const self = this.#o.computers().find((c) => c.self);
    if (self === undefined) throw new ContractError("not_found", "this environment isn't known yet");
    return self;
  }

  /** Reads every part again, and builds and publishes the list when something in it changed. One at a time; a call during one looks once
   *  more after it. An explicit refresh supersedes a settled `heard` look still pending. */
  refresh(): Promise<OwnSetting[]> {
    this.stop();
    this.invalidate();
    return this.#read();
  }

  // Readers share work. Only an invalidation during a look schedules another pass.
  #read(): Promise<OwnSetting[]> {
    if (this.#building) return this.#building;
    this.stop();
    this.#building = during("settings list: look", async () => {
      try {
        const s = this.#o.sources;
        do {
          this.#again = false;
          let complete = true;
          const failed = () => { complete = false; };
          const state = await readSettingsState(s, failed);
          const parts = this.#parts ?? await gatherSettings(s, state, failed);
          // The default model is asked with the state: a part kept from before takes the one asked now.
          if (s.defaultModel) parts.model = state.model;
          // Kept only when every part answered and nothing moved meanwhile.
          this.#parts = complete && !this.#again ? parts : undefined;
          const from = JSON.stringify([state, parts]);
          if (from === this.#builtFrom) continue;
          this.#own = blocking("settings list: build", () => settingsEntries(s, state, parts));
          blocking("settings list: publish", () => this.#take(this.#own));
          this.#builtFrom = from;
        } while (this.#again);
        return this.#own;
      } finally {
        this.#building = undefined;
      }
    });
    return this.#building;
  }

  /** A handler's value may have changed (one of its events): the parts are read again at once by a reader, else once the
   *  burst has settled — one look per burst of answers, not one chained behind each — and the list is built only when
   *  something it shows is not as it was. While a look runs the settle restarts instead of queueing another behind it. */
  heard(): void {
    this.#parts = undefined;
    if (this.#heardTimer !== undefined) clearTimeout(this.#heardTimer);
    this.#heardTimer = setTimeout(() => {
      this.#heardTimer = undefined;
      if (this.#building !== undefined) { this.heard(); return; }
      void this.refresh().catch((e: unknown) => this.#o.log?.(`[settings list] build: ${e instanceof Error ? e.message : String(e)}`));
    }, HEARD_SETTLE_MS);
    this.#heardTimer.unref?.();
  }

  #take(own: OwnSetting[]): void {
    const shown = new Map<string, { text: string; entry: SettingsRecordEntry }>();
    const ids: string[] = [];
    // This environment's own apps and phones read every entry, and another environment that asks for them. The caps are the record's, which goes to the others.
    for (const o of own.length > SETTINGS_WHOLE_MAX ? [{ entry: limited(false) }, ...own.slice(0, SETTINGS_WHOLE_MAX - 1)] : own) {
      const t = JSON.stringify(o.entry);
      // As the record reads back; one unchanged since last time was checked then.
      const before = this.#shown.get(o.entry.id);
      const entry = before?.text === t ? before.entry : SettingsRecordEntry.safeParse(JSON.parse(t)).data;
      if (entry === undefined) continue;
      shown.set(entry.id, { text: t, entry });
      if (before?.text !== t) ids.push(entry.id);
    }
    for (const id of this.#shown.keys()) if (!shown.has(id)) ids.push(id);
    this.#shown = shown;
    const texts = this.#fitting(firstSettings(own.map((o) => o.entry), limited(false)));
    const text = `[${texts.join(",")}]`;
    const changed = text !== this.#ownText;
    // A local value can change outside the part that fits in the record.
    if (!changed && ids.length === 0) return;
    this.#ownText = text;
    this.#publishedAt = this.#o.now();
    const self = this.#self();
    if (changed) this.#o.published?.(self.device);
    this.changeSaid();
    this.#o.emit({ type: "settings_changed", ts: this.#o.now(), computer: self.name, ids: ids.slice(0, 512) });
    this.#tellAskers();
  }

  /** Old readers take the same array of ordinary entries, including a read-only notice if the list still doesn't fit without help. */
  #fitting(own: readonly SettingsRecordEntry[]): string[] {
    const all = own.map((e) => JSON.stringify(e));
    const sizeOf = (texts: readonly string[]): number => texts.reduce((n, t) => n + bytes(t) + 1, 2);
    if (sizeOf(all) <= SETTINGS_RECORD_MAX_BYTES) return all;
    const short = all.map((_, i) => { const { help: _help, ...rest } = own[i]!; return JSON.stringify(rest); });
    if (sizeOf(short) <= SETTINGS_RECORD_MAX_BYTES) return short;
    const notice = JSON.stringify(limited(true));
    let remaining = SETTINGS_RECORD_MAX_BYTES - 2 - bytes(notice);
    const rows = short.map((t, i) => ({ t, i, cost: bytes(t) + 1, id: own[i]!.id })).filter(r => r.id !== PARTIAL_ID);
    const kept = rows.sort((a, b) => priority(a.id) - priority(b.id) || a.cost - b.cost).filter(r => {
      if (r.cost > remaining) return false;
      remaining -= r.cost;
      return true;
    });
    this.#o.log?.(`[settings list] ${rows.length - kept.length} entries don't fit this environment's record for the other environments`);
    return [notice, ...kept.sort((a, b) => a.i - b.i).map(r => r.t)];
  }

  /** The other environments (or the one named), each as its record shows it, and those of them that can be asked for more than it holds. */
  #others(only?: string): { rows: SettingsComputerList[]; others: { c: SettingsComputer & { linkName: string }; row: SettingsComputerList }[] } {
    const computers = this.#o.computers().filter((c) => !c.self && (only === undefined || c.device === only));
    const records: Record<string, StoredSettingsRecord> = computers.length > 0 ? this.#o.store.read() : {};
    const rows: SettingsComputerList[] = [], others: { c: SettingsComputer & { linkName: string }; row: SettingsComputerList }[] = [];
    for (const c of computers) {
      const text = records[c.device]?.text;
      // When the record was written (the stream's time), else when it was taken here.
      const asOf = this.#o.recordTime?.(c.device) ?? records[c.device]?.at;
      // An environment that is off can't be changed; one that is on but older takes no change from here either.
      const features = this.#o.peerFeatures(c.device);
      const older = c.online && features !== undefined && !features.includes(LINK_FEATURE_SETTINGS);
      const blocked = !c.online || older;
      // A change for another environment reaches it over the link, from whichever of the person's places it was made, so
      // that environment judges it as another environment's (`peer`): the terminal's exemption is its own environment's
      // only. An environment it can't reach takes none.
      const record = text === undefined ? [] : recordEntries(text);
      const entries = record.map((e) => {
        const r = entryFor(e, { kind: "peer", device: c.device }, asOf ?? 0);
        return blocked ? { ...r, change: "no" as const } : r;
      });
      const row: SettingsComputerList = { computer: c.name, device: c.device, self: false, online: c.online, ...(older ? { older: true as const } : {}), ...(asOf !== undefined ? { asOf } : {}), entries };
      rows.push(row);
      if (blocked || features === undefined || holdsAll(record)) this.#wholes.drop(c.device);
      else others.push({ c: { ...c, linkName: this.#linkName(c) }, row });
    }
    return { rows, others };
  }

  /** Every environment's list (or one's), for this caller. `look`: a page of settings is open and shows it. `cut`: the caller is a program that may be from
   *  before lists of more than `SETTINGS_ENTRIES_MAX` entries, and didn't say that it takes one. */
  async list(caller: SettingsCaller, computer?: string, look = false, cut = false): Promise<SettingsComputerList[]> {
    const want = computer === undefined ? undefined : this.#find(computer);
    const { rows, others } = want?.self === true ? { rows: [], others: [] } : this.#others(want?.device);
    // The terminal and a tool name one environment, or read once: they hear no change.
    const once = caller.kind === "cli" || (caller.kind === "app" && computer !== undefined);
    let phone: PhoneLook | undefined;
    if (caller.kind === "phone" && computer === undefined) {
      phone = this.#phones.get(caller.device);
      if (phone === undefined) this.#phones.set(caller.device, phone = { says: false, looks: false, served: false, whole: new Set() });
      // What is due goes once: `phoneLooks` says whether it was Settings that read it.
      const now = this.#o.now(), { at, dueAt } = phone;
      if (look) { phone.says = true; phone.looks = false; }
      const due = look || (dueAt !== undefined && now - dueAt < PHONE_DUE_MS);
      if (due) phone.at = now;
      phone.served = look = due || (!phone.says && at !== undefined && now - at < PHONE_AGAIN_MS);
      delete phone.dueAt;
      phone.unfollowed ??= now;
    }
    const asked = look || once ? others.map(({ c, row }) => ({ row, whole: this.#wholes.read(c, row.entries, once) })) : [];
    const self = this.#o.computers().find((c) => c.self);
    const out: SettingsComputerList[] = [];
    if (self !== undefined && (want === undefined || want.self)) {
      await this.#read();
      const asOf = this.#o.recordTime?.(self.device) ?? this.#publishedAt;
      out.push({ computer: self.name, device: self.device, self: true, online: true, asOf, entries: this.#taken([...this.#shown.values()].map(({ entry }) => entryFor(entry, caller, asOf)), asOf, cut || (caller.kind === "phone" && this.#shownBytes() > PHONE_OWN_MAX_BYTES)) });
    }
    // A phone takes one answer of at most 4 MiB, or none of it: what goes past this shows as its copy there. What it already showed whole comes first.
    let room = caller.kind === "phone" ? PHONE_WHOLES_MAX_BYTES : Infinity;
    const had = phone?.whole ?? new Set<string>();
    for (const { row, whole } of asked.sort((a, b) => Number(had.has(b.row.device)) - Number(had.has(a.row.device)))) {
      const w = await whole;
      if (w === undefined) { had.delete(row.device); continue; }
      let entries = this.#taken(w.entries, w.asOf ?? 0, cut), size = entries === w.entries ? w.bytes : bytes(JSON.stringify(entries));
      // (Too long for a phone as a whole: the first of it, where those fit.)
      if (size > room && entries === w.entries && entries.length > SETTINGS_ENTRIES_MAX) { entries = this.#taken(w.entries, w.asOf ?? 0, true); size = bytes(JSON.stringify(entries)); }
      if (size > room) { had.delete(row.device); continue; }
      room -= size;
      had.add(row.device);
      row.entries = entries;
      if (w.asOf !== undefined) row.asOf = w.asOf;
    }
    const order = new Map(this.#o.computers().map((c, i) => [c.device, i]));
    return [...out, ...rows].sort((a, b) => (order.get(a.device) ?? 0) - (order.get(b.device) ?? 0));
  }

  #taken(entries: SettingsEntry[], asOf: number, cut: boolean): SettingsEntry[] { return cut && entries.length > SETTINGS_ENTRIES_MAX ? [...firstSettings(entries, cutLine(asOf))] : entries; }
  #shownBytes(): number { let n = 0; for (const { text } of this.#shown.values()) n += bytes(text); return n; }

  #find(name: string): SettingsComputer {
    const want = name.toLowerCase();
    const c = this.#o.computers().find((x) => x.name.toLowerCase() === want);
    if (c === undefined) throw new ContractError("not_found", `There is no environment named ${name}`);
    return c;
  }

  /** The other environment, ready for a live call, or the plain refusal. */
  #reachable(c: SettingsComputer): void {
    if (!c.online || this.#o.peerFeatures(c.device) === undefined) throw new ContractError("computer_offline", `${c.name} is offline`);
    if (!this.#o.peerFeatures(c.device)!.includes(LINK_FEATURE_SETTINGS)) {
      throw new ContractError("refused", `${c.name}'s MOSS is older: update it to change its settings from here`);
    }
  }

  #carry(computer: string, method: string, params: Record<string, unknown>, older: () => Promise<unknown>): Promise<unknown> { return this.#o.carry?.(computer, method, params, older) ?? older(); }

  /** One change, for this caller, on the environment that owns the setting. */
  async set(caller: SettingsCaller, p: { computer: string; id: string; value: SettingValue; confirmed?: boolean; byBot?: boolean; secretOnly?: boolean }): Promise<{ applied: true; entry: SettingsEntry }> {
    if (p.id === "computer.level" && p.value !== "ask-risky" && p.value !== "automatic") throw new ContractError("invalid", "Choose Ask if risky or Fully automatic.");
    const c = this.#find(p.computer);
    if (c.self) return this.setHere(caller, p);
    this.#reachable(c);
    const said = { id: p.id, value: p.value, ...(p.byBot ? { byBot: true } : {}), ...(p.confirmed !== undefined ? { confirmed: p.confirmed } : {}) };
    const r = (await this.#carry(c.name, "settings.set", { computer: c.name, ...said, ...(p.secretOnly ? { secretOnly: true } : {}) }, () => this.#o.request(c.device, p.secretOnly ? "settings.setSecret" : "settings.set", said))) as { entry?: unknown };
    const entry = SettingsEntry.safeParse(r?.entry);
    this.changedThere(c.name);
    // It answered the change, so the change may well be made.
    if (!entry.success) throw new ContractError("failed", `${c.name} didn't say what it holds now`, { lostInFlight: true });
    return { applied: true, entry: entry.data };
  }

  /** One change on this environment. The who-may-change rule (who.ts), the value, then the owning handler. */
  async setHere(caller: SettingsCaller, p: { id: string; value: SettingValue; confirmed?: boolean; byBot?: boolean; secretOnly?: boolean }): Promise<{ applied: true; entry: SettingsEntry }> {
    // Judged on the list as it is now (a fresh build), never on a value kept from before.
    const found = (await this.refresh()).find((o) => o.entry.id === p.id);
    if (found === undefined) throw new ContractError("not_found", `There is no setting ${p.id} on ${this.#self().name}`);
    const e = found.entry;
    // A native foreground report updates only the observed zone. The pin is a
    // separate, ordinary preference and survives every report.
    const zone = this.#o.sources.zone;
    if (zone && e.id === "ui.deviceTimeZone" && !p.byBot && !p.secretOnly && (caller.kind === "phone" || caller.kind === "app") && typeof p.value === "string") {
      if (e.value !== p.value) {
        zone.report(p.value);
        this.invalidate();
        await this.refresh();
      }
      return { applied: true, entry: entryFor({ ...e, value: p.value }, caller, this.#publishedAt) };
    }
    if (p.byBot && e.section === "telemetry" && p.value === true) {
      throw new ContractError("refused", "Only the person can turn on reporting in Settings.");
    }
    if (p.secretOnly && e.kind !== "secret") throw new ContractError("refused", "Choose a secret field.");
    // A cached record can lag a local change. Judge a raise again at its destination.
    if (p.byBot && !p.confirmed && (e.id === "computer.level" || e.id === "coding.startLevel") && changePolicy["computer.level"](e, p.value)) {
      throw new ContractError("refused", "The level changed. Read it again before raising it.");
    }
    // Asked where the agent runs. One from before that card says no yes, and gets none here.
    if (p.byBot && !p.confirmed && needsTheirYes(e, p.value)) {
      throw new ContractError("refused", `${e.title} changes only with the person's yes on a card.`);
    }
    if (p.byBot && !p.confirmed && isReviewSetting(e.id)) throw new ContractError("refused", "The command safety check needs your confirmation.");
    const chosen = e.choices?.find((x) => x.value === p.value);
    const toConfirm = chosen?.confirm === true && e.value !== p.value;
    const why = refusalOf(toRule(e.rule), caller, { title: e.title, ...(chosen ? { choice: chosen.title } : {}), ...(p.confirmed !== undefined ? { confirmed: p.confirmed } : {}), toConfirm, ...(e.hereLine !== undefined ? { hereLine: e.hereLine } : {}) });
    if (why !== null) throw new ContractError("refused", why);
    if (found.set === undefined) throw new ContractError("refused", `${e.title} can't be changed from Settings`);
    if (found.already?.(p.value) === true) return { applied: true, entry: entryFor(e, caller, this.#publishedAt) };
    checkValue(found.options ? { ...e, choices: found.options } : e, p.value);
    if (JOB_MODELS.some(([id]) => id === e.choicesFrom)) {
      const picked = (await this.choicesHere(e.choicesFrom!)).find(x => x.value === p.value);
      if (!picked || picked.off) throw new ContractError("invalid", "Choose an available model.");
    }
    if (e.choicesFrom === "models" && typeof p.value === "string") {
      const row = activeCatalog().models.find((m) => m.key === p.value);
      const why = row && placeRefusal(row);
      if (why) throw new ContractError("refused", why);
    }
    // A plugin's own list: one of its choices, and one that can be chosen now. Nothing at all goes back to the plugin's default.
    if (e.choicesFrom !== undefined && pluginOfChoiceList(e.choicesFrom) !== undefined && p.value !== null && p.value !== "") {
      const { choices, more } = await this.listHere(e.choicesFrom);
      const picked = choices.find((x) => x.value === p.value);
      // Beside a list that isn't complete a value of the person's own is taken as it stands.
      if (picked === undefined && (more !== true || typeof p.value !== "string" || p.value.trim() === "")) throw new ContractError("invalid", `${e.title} takes one of its choices`);
      if (picked?.off !== undefined) throw new ContractError("refused", `${picked.title}: ${picked.off}`);
    }
    try {
      await found.set(p.value, { terminal: caller.kind === "cli", localApp: caller.kind === "app" && !p.byBot, confirmed: p.confirmed === true, hand: caller.kind === "app" && p.byBot !== true });
    } finally {
      this.invalidate();
    }
    const after = (await this.refresh()).find((o) => o.entry.id === p.id)?.entry ?? e;
    return { applied: true, entry: entryFor(after, caller, this.#publishedAt) };
  }

  /** A long choice list, from the environment that owns it. */
  async choices(p: { computer: string; list: string }): Promise<SettingChoice[]> { return (await this.choiceList(p)).choices; }

  /** The same, with whether it is complete. */
  async choiceList(p: { computer: string; list: string }): Promise<SettingChoiceList> {
    const c = this.#find(p.computer);
    if (c.self) return this.listHere(p.list);
    this.#reachable(c);
    const r = (await this.#carry(c.name, "settings.choices", { computer: c.name, list: p.list }, () => this.#o.request(c.device, "settings.choices", { list: p.list }))) as { choices?: unknown; more?: unknown; reset?: unknown };
    const parsed = z.array(z.unknown()).max(10_000).safeParse(r?.choices);
    return { choices: parsed.success ? (parsed.data as SettingChoice[]) : [], ...(r?.more === true ? { more: true as const } : {}), ...(r?.reset === true ? { reset: true as const } : {}) };
  }

  /** A list of this environment's, with whether it is complete: only a plugin's own may not be. */
  async listHere(list: string): Promise<SettingChoiceList> {
    const field = pluginOfChoiceList(list);
    return field === undefined ? { choices: await this.choicesHere(list) } : this.#pluginChoices(field.pluginId, field.key, field.bot);
  }

  /** A long choice list of this environment's. */
  async choicesHere(list: string): Promise<SettingChoice[]> {
    if (list === "ui.theme" || list === "ui.language") {
      const row = (await this.#read()).find(o => o.entry.id === list);
      const choices = row?.options ?? row?.entry.choices ?? [];
      if (choices.length > 10_000) throw new ContractError("failed", "This list has more than 10,000 choices. Disable some plugins to shorten it.");
      return choices;
    }
    // A live read on demand. No batch in the record stream, its cache or a change event.
    if (list === "telemetry.preview" && this.#o.sources.telemetry) {
      const json = this.#o.sources.telemetry.preview();
      return (json.match(/.{1,180}/g) ?? []).map((title, i) => ({ title, value: String(i) }));
    }
    const field = pluginOfChoiceList(list);
    if (field !== undefined) return (await this.#pluginChoices(field.pluginId, field.key, field.bot)).choices;
    if (list === "timeZones") {
      const names = new Set(["UTC", ...Intl.supportedValuesOf("timeZone")]);
      return [{ value: "auto", title: "Automatic" }, ...[...names].map(value => ({ value, title: value.replaceAll("_", " ") }))];
    }
    const job = JOB_MODELS.find(([id]) => id === list);
    if (job && this.#o.sources.jobs) {
      const info = this.#o.sources.jobs.get(job[1]);
      const allowed = new Set(info.permitted.flatMap(p => p.models));
      const models = (await this.choicesHere("models")).filter(c => allowed.has(String(c.value)));
      models.unshift({ value: "auto", title: "Automatic" });
      return models.slice(0, 10_000);
    }
    if (list !== "models") throw new ContractError("not_found", `There is no choice list ${list}`);
    const r = (await this.#o.sources.call("models.list", {})) as { models?: { id?: unknown; name?: unknown; providerName?: unknown; signedIn?: unknown }[] };
    const out: SettingChoice[] = [];
    // The two clouds that run Claude in a place the person chose: its price there, and the models it doesn't have.
    const placed = new Map(activeCatalog().models.filter((m) => m.providerId === "bedrock" || m.providerId === CLAUDE_ON_GOOGLE).map((m) => [m.key, m]));
    const listed = new Set<string>();
    for (const m of r?.models ?? []) {
      // A model whose provider has no key or sign-in can't run: never offered as a choice.
      if (typeof m.id !== "string" || m.id.length > 256 || m.signedIn === false) continue;
      const name = plainText(m.name) || m.id;
      const provider = plainText(m.providerName);
      const row = placed.get(m.id);
      if (row) listed.add(row.providerId);
      const detail = row && (bedrockPrice(row) ?? claudeOnGooglePrice(row));
      out.push({ value: m.id, title: (provider ? `${name} · ${provider}` : name).slice(0, 200), ...(detail ? { detail } : {}) });
      if (out.length >= 10_000) break;
    }
    for (const row of placed.values()) {
      const off = listed.has(row.providerId) ? placeRefusal(row) : undefined;
      if (off && out.length < 10_000) out.push({ value: row.key, title: row.providerId === "bedrock" ? `${bedrockModelName(row)} · AWS Bedrock` : `${claudeOnGoogleName(row)} · Claude on Google Cloud`, off });
    }
    return out;
  }

  /** What a plugin names for one of its fields (`settingChoiceList`). */
  async #pluginChoices(pluginId: string, key: string, bot?: string): Promise<SettingChoiceList> {
    const said = await this.#o.sources.pluginChoices?.(pluginId, key, bot);
    if (said === undefined) throw new ContractError("not_found", `${pluginId} names no choices for ${key}`);
    return settingChoiceList(said);
  }

  /** The icon of the app an entry is about, from the environment that owns the entry; null when there is none to show (that
   *  environment is off, or its MOSS is older: a row without an icon is still a row). */
  async icon(p: { computer: string; id: string }): Promise<string | null> {
    const c = this.#find(p.computer);
    if (c.self) return this.iconHere(p.id);
    if (!c.online || !(this.#o.peerFeatures(c.device) ?? []).includes(LINK_FEATURE_SETTINGS_ICON)) return null;
    const r = SETTINGS_LIST_METHODS.settingsIcon.result.safeParse(await this.#carry(c.name, "settings.icon", { computer: c.name, id: p.id }, () => this.#o.request(c.device, "settings.icon", { id: p.id })));
    return r.success ? r.data.png : null;
  }

  async iconHere(id: string): Promise<string | null> {
    return (await this.#o.sources.appIcon?.(id)) ?? null;
  }

  async peerIcon(raw: unknown): Promise<{ png: string | null }> {
    const p = PeerIconParams.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", "settings.icon takes an id");
    return { png: await this.iconHere(p.data.id) };
  }

  /** `settings.set` over the link, from another of the person's environments (its engine already checked its own caller:
   *  the person's press there, from its app, its terminal or a phone paired with it). Judged here as that environment. */
  peerSet(raw: unknown, from: string, secretOnly = false): Promise<{ applied: true; entry: SettingsEntry }> {
    const p = PeerSetParams.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", "settings.set takes an id and a value");
    return this.setHere({ kind: "peer", device: from }, { ...p.data, secretOnly });
  }

  async peerChoices(raw: unknown): Promise<SettingChoiceList> {
    const p = PeerChoicesParams.safeParse(raw);
    if (!p.success) throw new ContractError("invalid", "settings.choices takes a list");
    return this.listHere(p.data.list);
  }

  /** The stream's source: this environment's record (its list now) and the others' last records. */
  recordSource(): RecordSource<string> {
    const self = () => this.#self().device;
    return {
      list: () => [self()],
      read: (id) => {
        if (id === self()) {
          // Before the first build there is nothing to say: never "removed".
          if (this.#ownText === undefined) throw new ContractError("failed", "this environment's list isn't built yet");
          return this.#ownText;
        }
        return this.#o.store.read()[id]?.text;
      },
      apply: async (id, value, from: RecordFrom) => {
        // This environment's own record is built here: an old version of it that comes back is let go (the next look
        // makes a new one from the list as it is).
        if (id === self()) {
          if (from.writer === id) return;
          throw new ContractError("refused", "only an environment writes its own settings record");
        }
        // Only an environment writes its own record: another's version is left untaken.
        if (from.writer !== id) throw new ContractError("refused", "only an environment writes its own settings record");
        const all = this.#o.store.read();
        if (value === undefined) delete all[id];
        else all[id] = { ...all[id], text: value, at: this.#o.now() };
        const written = this.#o.store.write(all);
        // (A read sees the record from here on, so what was asked before it isn't current any more.)
        if (value === undefined) this.#wholes.drop(id); else this.#wholes.moved(id);
        await written;
        const c = this.#o.computers().find((x) => x.device === id);
        if (c !== undefined) this.#changedThere(c.name, value === undefined ? [] : recordEntries(value).map((e) => e.id));
      },
      encode: (value) => value,
      decode: (text) => (bytes(text) <= 64 * 1024 && RecordText.safeParse((() => { try { return JSON.parse(text); } catch { return undefined; } })()).success ? text : undefined),
      accepts: (id) => /^[a-z0-9]{16,64}$/.test(id),
      // A look here makes a version of this environment's own record only; the others' only take what they wrote.
      offers: (id) => id === self(),
    };
  }
}
