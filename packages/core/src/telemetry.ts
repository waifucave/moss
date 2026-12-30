import { categories, cleanBatch, cleanRow, maxBytes, maxCount, maxRows, speedRange, startupRange, type Category, type FailurePlace, type Row } from "@waifucave/moss-service-shared/telemetry";
import { CORE_VERSION } from "./version";

// Set only in a release after the owner has deployed and checked the service.
export const TELEMETRY_URL: string = "";
export type Preferences = Partial<Record<Category, boolean>>;
export interface Reporting {
  available: boolean;
  values(): Preferences;
  set(key: Category, on: boolean): void;
  preview(): string;
}

export class Telemetry implements Reporting {
  readonly #rows = new Map<string, Row>();
  #timer?: ReturnType<typeof setInterval>;
  #sending: AbortController | undefined;
  #revision = 0;
  readonly #enabled = new Set<Category>();

  constructor(private options: {
    save(key: Category, on: boolean): void;
    maySend(): Promise<boolean>;
    url?: string;
    send?: (url: string, init: RequestInit) => Promise<Response>;
  }, saved: Preferences = {}) {
    if (this.available) for (const k of categories) if (saved[k] === true) this.#enabled.add(k);
  }
  get available() { return !!(this.options.url ?? TELEMETRY_URL); }
  values() { return Object.fromEntries([...this.#enabled].map(k => [k, true])); }
  set(key: Category, on: boolean) {
    if (!this.available || !categories.includes(key)) throw new Error("Reporting is unavailable.");
    if (!on) {
      this.#enabled.delete(key);
      this.#discard();
    }
    this.options.save(key, on);
    if (on) this.#enabled.add(key);
  }

  #add(input: unknown) {
    const row = cleanRow(input);
    if (!row || !this.#enabled.has(row.kind)) return;
    const key = JSON.stringify(row);
    const old = this.#rows.get(key);
    if (old) old.count = Math.min(maxCount, old.count + 1);
    else if (this.#rows.size < maxRows) this.#rows.set(key, row);
  }
  tool = (name: string, failed: boolean) => {
    if (this.#enabled.has("tools")) this.#add({ kind: "tools", tool: name, result: failed ? "failed" : "ok", count: 1 });
  };
  /** `own`: its provider answers at an address of the person's own, so neither name is MOSS's to tell. */
  answer({ model, tokensPerSecond, firstWordMs }: { model: string; tokensPerSecond?: number; firstWordMs?: number }, own: boolean) {
    if (!this.#enabled.has("speed") || tokensPerSecond === undefined || firstWordMs === undefined) return;
    const slash = own ? -1 : model.indexOf("/");
    this.#add({ kind: "speed", provider: slash < 0 ? "other" : model.slice(0, slash), model: slash < 0 ? "other" : model.slice(slash + 1),
      tokensPerSecond: speedRange(tokensPerSecond), firstWord: startupRange(firstWordMs), count: 1 });
  }
  failure(place: FailurePlace, error: unknown) {
    if (!this.#enabled.has("failures")) return;
    try {
      const code = (error as { code?: unknown } | null)?.code;
      this.#add({ kind: "failures", code: typeof code === "string" ? code : "other", place, version: CORE_VERSION, system: process.platform, count: 1 });
    } catch { /* Leave handling the original error to its caller. */ }
  }
  start(ms: number) {
    if (!this.available || this.#timer) return;
    if (this.#enabled.has("startup")) this.#add({ kind: "startup", range: startupRange(ms), count: 1 });
    this.#timer = setInterval(() => void this.flush(), 12 * 60 * 60_000).unref();
  }
  preview() { return JSON.stringify(cleanBatch([...this.#rows.values()])); }
  #discard() {
    this.#revision++;
    this.#rows.clear();
    this.#sending?.abort();
  }
  stop() {
    clearInterval(this.#timer);
    this.#enabled.clear();
    this.#discard();
  }
  async flush() {
    const url = this.options.url ?? TELEMETRY_URL;
    if (!url || !this.#rows.size || this.#sending) return;
    const revision = this.#revision;
    const controller = this.#sending = new AbortController();
    try {
      const allowed = await this.options.maySend().catch(() => false);
      if (revision !== this.#revision) return;
      if (!allowed) { this.#rows.clear(); return; }
      const body = this.preview();
      this.#rows.clear();
      if (body === "[]" || body.length > maxBytes) return;
      await (this.options.send ?? fetch)(url, { method: "POST", redirect: "error", credentials: "omit",
        headers: { "content-type": "application/json", "user-agent": "MOSS" }, body,
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(8000)]) });
    } catch { /* No retry, no logging. */ }
    finally {
      this.#sending = undefined;
    }
  }
}
