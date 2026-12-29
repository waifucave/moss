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

/** How a card for a secret ended: its value kept, nothing entered, or entered and not kept. */
export type PromptEnd = "saved" | "nothing" | "not-saved";

/** What a saved one is for; empty for one that can't be read, which is still listed: the person can replace or remove it. */
function purposeOf(kept: string): string {
  try { return SavedSecretValue.parse(JSON.parse(kept)).purpose; } catch { return ""; }
}

interface Entry {
  prompt: SecretPrompt;
  granted(): boolean;
  finish(end: PromptEnd): void;
}

// The waiting tool only hears how it ended. Neither the event stream nor the pending map holds entered text.
export class SecretPrompts {
  readonly pending = new Map<string, Entry>();
  constructor(readonly store: SecretStore, readonly changed: () => void) {}

  async ask(bot: string, name: string, purpose: string, granted: () => boolean, signal?: AbortSignal): Promise<PromptEnd> {
    if (!isConversationKey(ref(name).name)) return "not-saved";
    const replacing = (await this.store.get(ref(name))) !== null;
    if (signal?.aborted || !granted()) return "nothing";
    const request = randomUUID();
    return new Promise(resolve => {
      const finish = (end: PromptEnd) => {
        signal?.removeEventListener("abort", cancel);
        resolve(end);
      };
      const cancel = () => {
        if (this.pending.delete(request)) { finish("nothing"); this.changed(); }
      };
      this.pending.set(request, { prompt: { request, bot, name, purpose, replacing }, granted, finish });
      signal?.addEventListener("abort", cancel, { once: true });
      this.changed();
    });
  }

  /** The secrets saved for the bots: names, purposes and last use here, never a value. */
  async saved(): Promise<SavedSecret[]> {
    const rows: SavedSecret[] = [];
    for (const m of await this.store.list({ kind: "core" })) {
      if (!isConversationKey(m.ref.name)) continue;
      const name = m.ref.name.slice(ref("").name.length);
      const kept = await this.store.get(m.ref);
      if (kept === null) continue;
      const last = await this.store.get(used(name));
      const at = last ? Number(last.value.reveal()) : null;
      rows.push({ name, purpose: purposeOf(kept.value.reveal()), lastUsedHere: Number.isFinite(at) ? at : null });
    }
    return rows;
  }

  async keep(name: string, purpose: string, value: string): Promise<void> {
    await this.store.set(ref(name), JSON.stringify({ value, purpose }));
    await this.#forgetUse(name);
  }

  /** Only a note of when it was used: what was saved or removed stays so when the note can't be taken away. */
  async #forgetUse(name: string): Promise<void> {
    await this.store.delete(used(name)).catch(() => undefined);
  }

  async remove(name: string): Promise<void> {
    await this.store.delete(ref(name));
    await this.#forgetUse(name);
  }

  methods(phoneMay: PhoneMay, changed: () => void = () => {}) {
    const guard = (ctx: MethodContext) => {
      const user = requireUser(ctx, "enter a secret");
      if (user.client !== "app" && user.client !== "ios" && user.client !== "android") throw new ContractError("refused", "Use the entry card.");
      requirePairedPhone(user, phoneMay, "enter a secret");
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
        guard(ctx);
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
        finally { e.finish(saved ? "saved" : value === null ? "nothing" : "not-saved"); this.changed(); }
        return { saved };
      }),
    };
  }
}
