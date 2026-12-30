import { randomUUID } from "node:crypto";
import { z } from "zod";
import { SETTINGS_LIST_METHODS as methods, type SavedSecret, type SecretPrompt } from "@waifucave/moss-protocol";
import { handler, requireUser, type MethodContext } from "../rpc/handler";
import { requirePairedPhone, type PhoneMay } from "../rpc/phone-door";
import { ContractError } from "../contracts/common";
import type { SecretStore } from "../contracts/secret-store";
import { isConversationKey } from "../sync/key-items";

export const ref = (name: string) => ({ owner: { kind: "core" as const }, name: "chat-secret:" + name });
export const used = (name: string) => ({ owner: { kind: "device" as const }, name: "chat-used:" + name });

export const SavedSecretValue = z.object({ value: z.string().min(1).max(8192), purpose: z.string().max(500) });

type Decision = "app" | "ios" | "android" | "refused";

interface Entry {
  prompt: SecretPrompt;
  granted(): boolean;
  finish(saved: boolean, decision?: Decision): void;
}

// The waiting tool only receives a boolean. Neither the event stream nor the pending map holds entered text.
export class SecretPrompts {
  readonly pending = new Map<string, Entry>();
  constructor(readonly store: SecretStore, readonly changed: () => void) {}

  async ask(bot: string, name: string, purpose: string, granted: () => boolean, signal?: AbortSignal, decided?: (decision: Decision) => void): Promise<boolean> {
    if (!isConversationKey(ref(name).name)) return false;
    const replacing = (await this.store.get(ref(name))) !== null;
    if (signal?.aborted || !granted()) return false;
    const request = randomUUID();
    return new Promise(resolve => {
      const finish = (saved: boolean, decision?: Decision) => {
        signal?.removeEventListener("abort", cancel);
        resolve(saved);
        if (decision !== undefined) decided?.(decision);
      };
      const cancel = () => {
        if (this.pending.delete(request)) { finish(false); this.changed(); }
      };
      this.pending.set(request, { prompt: { request, bot, name, purpose, replacing }, granted, finish });
      signal?.addEventListener("abort", cancel, { once: true });
      this.changed();
    });
  }

  /** The secrets saved for the bots: names, purposes and last use here, never a value. */
  /** Every saved secret's name, purpose and last use. `unreadable`: told of each that can't be read, which is then left out;
   *  without it, one such fails the whole read. */
  async saved(unreadable?: (name: string) => void): Promise<SavedSecret[]> {
    const rows: SavedSecret[] = [];
    for (const m of await this.store.list({ kind: "core" })) {
      if (!isConversationKey(m.ref.name)) continue;
      const name = m.ref.name.slice(ref("").name.length);
      try {
        const kept = await this.store.get(m.ref);
        if (kept === null) continue;
        const last = await this.store.get(used(name));
        rows.push({ name, purpose: SavedSecretValue.parse(JSON.parse(kept.value.reveal())).purpose, lastUsedHere: last ? Number(last.value.reveal()) : null });
      } catch (err) {
        if (unreadable === undefined) throw err;
        unreadable(name);
      }
    }
    return rows;
  }

  async keep(name: string, purpose: string, value: string): Promise<void> {
    await this.store.set(ref(name), JSON.stringify({ value, purpose }));
    await this.store.delete(used(name)).catch(() => undefined);
  }

  async remove(name: string): Promise<void> {
    await this.store.delete(ref(name));
    await this.store.delete(used(name)).catch(() => undefined);
  }

  methods(phoneMay: PhoneMay, changed: () => void = () => {}) {
    const guard = (ctx: MethodContext): Exclude<Decision, "refused"> => {
      const user = requireUser(ctx, "enter a secret");
      if (user.client !== "app" && user.client !== "ios" && user.client !== "android") throw new ContractError("refused", "Use the entry card.");
      requirePairedPhone(user, phoneMay, "enter a secret");
      return user.client;
    };
    // The person's own list in Settings: from an app's window or a paired phone.
    const own = async <T>(ctx: MethodContext, run: () => Promise<T>): Promise<T> => {
      const user = requireUser(ctx, "manage saved secrets");
      if (user.client !== "app" && user.client !== "ios" && user.client !== "android") throw new ContractError("refused", "Open Settings in MOSS.");
      requirePairedPhone(user, phoneMay, "manage saved secrets");
      try { return await run(); } catch { throw new ContractError("failed", "The saved secrets couldn't be read or changed."); }
    };
    return {
      [methods.secretSaved.name]: handler(methods.secretSaved, (_, ctx) => own(ctx, async () => ({ secrets: await this.saved() }))),
      [methods.secretSave.name]: handler(methods.secretSave, ({ name, purpose, value }, ctx) => own(ctx, async () => {
        await this.keep(name, purpose, value);
        changed();
        return { secrets: await this.saved() };
      })),
      [methods.secretRemove.name]: handler(methods.secretRemove, ({ name }, ctx) => own(ctx, async () => {
        await this.remove(name);
        changed();
        return { secrets: await this.saved() };
      })),
      [methods.secretPending.name]: handler(methods.secretPending, (_, ctx) => {
        guard(ctx);
        return { prompts: Array.from(this.pending.values(), e => e.prompt) };
      }),
      [methods.secretSubmit.name]: handler(methods.secretSubmit, async ({ request, value }, ctx) => {
        const via = guard(ctx);
        const e = this.pending.get(request);
        if (!e) return { saved: false };
        this.pending.delete(request);
        let saved = false;
        try {
          if (value !== null && e.granted()) {
            const { name, purpose } = e.prompt;
            await this.keep(name, purpose, value);
            saved = true;
            changed();
          }
        } catch { /* No storage error, including its cause, crosses the RPC boundary. */ }
        finally { e.finish(saved, saved ? via : value === null ? "refused" : undefined); this.changed(); }
        return { saved };
      }),
    };
  }
}
