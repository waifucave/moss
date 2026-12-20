import { randomUUID } from "node:crypto";
import { SETTINGS_LIST_METHODS as methods, type SecretPrompt } from "@waifucave/moss-protocol";
import { handler, requireUser, type MethodContext } from "../rpc/handler";
import { requirePairedPhone, type PhoneMay } from "../rpc/phone-door";
import { ContractError } from "../contracts/common";
import type { SecretStore } from "../contracts/secret-store";
import { isConversationKey } from "../sync/key-items";

export const ref = (name: string) => ({ owner: { kind: "core" as const }, name: "chat-secret:" + name });
export const used = (name: string) => ({ owner: { kind: "device" as const }, name: "chat-used:" + name });

interface Entry {
  prompt: SecretPrompt;
  granted(): boolean;
  finish(saved: boolean): void;
}

// The waiting tool only receives a boolean. Neither the event stream nor the pending map holds entered text.
export class SecretPrompts {
  readonly pending = new Map<string, Entry>();
  constructor(readonly store: SecretStore, readonly changed: () => void) {}

  async ask(bot: string, name: string, purpose: string, granted: () => boolean, signal?: AbortSignal): Promise<boolean> {
    if (!isConversationKey(ref(name).name)) return false;
    const replacing = (await this.store.get(ref(name))) !== null;
    if (signal?.aborted || !granted()) return false;
    const request = randomUUID();
    return new Promise(resolve => {
      const finish = (saved: boolean) => {
        signal?.removeEventListener("abort", cancel);
        resolve(saved);
      };
      const cancel = () => {
        if (this.pending.delete(request)) { finish(false); this.changed(); }
      };
      this.pending.set(request, { prompt: { request, bot, name, purpose, replacing }, granted, finish });
      signal?.addEventListener("abort", cancel, { once: true });
      this.changed();
    });
  }

  methods(phoneMay: PhoneMay) {
    const guard = (ctx: MethodContext) => {
      const user = requireUser(ctx, "enter a secret");
      if (user.client !== "app" && user.client !== "ios" && user.client !== "android") throw new ContractError("refused", "Use the entry card.");
      requirePairedPhone(user, phoneMay, "enter a secret");
    };
    return {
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
            await this.store.set(ref(name), JSON.stringify({ value, purpose }));
            saved = true;
            await this.store.delete(used(name));
          }
        } catch { /* No storage error, including its cause, crosses the RPC boundary. */ }
        finally { e.finish(saved); this.changed(); }
        return { saved };
      }),
    };
  }
}
