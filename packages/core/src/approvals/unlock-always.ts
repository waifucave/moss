// (The same kind of list, in a file of its own, says which bots may answer macOS's questions on this Mac without a card: system-question.ts. There is nothing
// kept beside that one, and only bots are in it.)
//
// Who may open this Mac's lock screen without a card, because the person pressed "Always allow" on one (approvals/unlock-card.ts): one bot, with its side
// threads, its routines and its agents, or one coding session with its helpers. Never every bot, as with an app (app-access.ts).
//
// * **Given** only by the person's answer on a card, once MOSS Screen keeps the password. Nothing in Settings and no settings tool gives one: they only take it away.
// * **Gone** when the person takes it away, with the bot (archived, removed or deleted) and with the session (deleted). When the last one goes, the kept password
//   goes too (`emptied`). Someone of another environment is asked about there each time the link to it is up (app-access-link.ts).
// * **The file** (`<home>/rules/unlock-always.json`) lies in the fenced set beside the apps' answers. It is this Mac's own and never travels. One that can't be
//   read counts as nobody, and a newer MOSS's is left as it is.
import { join } from "node:path";
import { readOwnFile, writeOwnerOnly, type AccessAsker } from "./app-access";
import { plainOf } from "./strings";

/** `bot:<id>` wherever it works, or `session:<id>` of the coding session at the top. */
export const unlockHolder = (who: Pick<AccessAsker, "session" | "bot" | "top">): string => (who.bot !== undefined ? `bot:${who.bot}` : `session:${who.top ?? who.session}`);

export interface UnlockHolder {
  holder: string;
  /** What the person called it then, for where nobody can say it now. */
  name: string;
  at: number;
  /** The environment its conversation is on, when that is another one. */
  device?: string;
}
export interface UnlockHolderStore { load(): UnlockHolder[]; save(all: readonly UnlockHolder[]): void }

const VERSION = 1;
const MAX_BYTES = 1024 * 1024;
/** How many are kept: the oldest goes first. As many as one row in Settings can list. */
export const UNLOCK_HOLDERS_MAX = 60;

const isHolder = (v: unknown): v is UnlockHolder => {
  const o = v as Partial<UnlockHolder> | null;
  return typeof o === "object" && o !== null && typeof o.holder === "string" && /^(?:bot|session):./.test(o.holder) && o.holder.length <= 600 && typeof o.name === "string"
    && typeof o.at === "number" && (o.device === undefined || typeof o.device === "string");
};
const plain = ({ holder, name, at, device }: UnlockHolder): UnlockHolder => ({ holder, name, at, ...(device === undefined ? {} : { device }) });

/** The list's file, by its name in `<home>/rules`. */
export function fileUnlockHolders(mossHome: string, file: "unlock-always.json" | "question-always.json" = "unlock-always.json"): UnlockHolderStore {
  const dir = join(mossHome, "rules"), path = join(dir, file);
  let newer = false;
  return {
    load() {
      const text = readOwnFile(path, MAX_BYTES, "those with Always allow on this Mac");
      if (text === undefined) return [];
      const doc = JSON.parse(text) as { version?: unknown; who?: unknown };
      newer = typeof doc.version === "number" && doc.version > VERSION;
      if (doc.version !== VERSION || !Array.isArray(doc.who) || !doc.who.every(isHolder)) throw new Error("those with Always allow on this Mac aren't a list this engine wrote");
      return doc.who.map(plain);
    },
    save(all) {
      if (newer) throw new Error("this list needs a newer MOSS");
      writeOwnerOnly(dir, path, `${JSON.stringify({ version: VERSION, who: all.map(plain) }, null, 2)}\n`);
    },
  };
}

export interface UnlockAlwaysOptions {
  store: UnlockHolderStore;
  now(): number;
  /** The list changed: Settings reads it again. */
  changed?(): void;
  /** Nobody is left: the kept password goes. */
  emptied?(): Promise<void>;
  log?(line: string): void;
}

export class UnlockAlways {
  readonly #o: UnlockAlwaysOptions;
  readonly #all = new Map<string, UnlockHolder>();
  constructor(o: UnlockAlwaysOptions) {
    this.#o = o;
    try { for (const h of o.store.load()) this.#all.set(h.holder, h); } catch { o.log?.("[always allow] a list of who may act on this Mac can't be read: every one asks again"); }
  }

  has(who: Pick<AccessAsker, "session" | "bot" | "top">): boolean { return this.#all.has(unlockHolder(who)); }
  list(): UnlockHolder[] { return [...this.#all.values()].sort((a, b) => a.at - b.at); }

  /** The person's "Always allow" on this one's card. */
  give(who: AccessAsker, name: string): void {
    const holder = unlockHolder(who);
    this.#all.delete(holder);
    this.#all.set(holder, { holder, name: plainOf(name.toWellFormed()).slice(0, 200), at: this.#o.now(), ...(who.device === undefined ? {} : { device: who.device }) });
    while (this.#all.size > UNLOCK_HOLDERS_MAX) this.#all.delete(this.list()[0]!.holder);
    this.#keep();
  }

  /** Taken away, or its bot or session is gone. Rejects when the last one is gone and the password couldn't be deleted. */
  async take(holder: string): Promise<void> {
    if (!this.#all.delete(holder)) return;
    this.#keep();
    if (this.#all.size === 0) await this.#o.emptied?.();
  }
  /** The same where nobody waits for it. */
  gone(holder: string): void {
    void this.take(holder).catch(() => this.#o.log?.("[unlock] the kept password couldn't be deleted"));
  }

  /** Everyone at once, as the password is being deleted. */
  clear(): void {
    if (this.#all.size === 0) return;
    this.#all.clear();
    this.#keep();
  }

  #keep(): void {
    // (A fixed line: the error could name the file.)
    try { this.#o.store.save([...this.#all.values()]); } catch { this.#o.log?.("[always allow] a list of who may act on this Mac couldn't be saved; it holds until the engine restarts"); }
    this.#o.changed?.();
  }
}
