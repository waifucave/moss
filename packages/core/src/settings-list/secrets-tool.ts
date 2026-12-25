import { z } from "zod";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import { pinnedFetch, type PlatformFetch } from "../plugin-host/pinned-fetch";
import { publicUrlRefusal } from "../runtime-sdk/model-plugins/public-fetch";
import { ref, SavedSecretValue as saved, used, type SecretPrompts } from "./secret-prompts";
import { SecretName } from "@waifucave/moss-protocol";
import { confirmChange, wisher, type SettingsTools } from "./bot-tools";
import { changePolicy } from "./change-policy";
import type { FencedRunResult } from "../fence/spawn";
import { nameInLine } from "../approvals/title-name";
import { verbs } from "../approvals/verbs";

const name = SecretName;
const fields = z.strictObject({
  action: z.enum(["request", "list", "remove", "provider", "setting", "command", "web"]),
  name: name.optional(), purpose: z.string().trim().min(1).max(500).optional(),
  provider: z.string().min(1).max(256).optional(), index: z.number().int().min(0).max(31).optional(),
  id: z.string().min(1).max(300).optional(), environment: z.string().min(1).optional(),
  command: z.string().min(1).max(32000).optional(), variable: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/).optional(),
  url: z.string().max(4096).optional(), header: z.string().regex(/^[A-Za-z0-9-]{1,128}$/).optional(),
  prefix: z.string().max(128).optional(), method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
  body: z.string().max(64000).optional(),
});
const schema = z.toJSONSchema(fields, { io: "input" });
const failed = { isError: true, text: "Secret operation cancelled or unavailable. Check the name and destination. Never paste a value in chat." };
const ok = (text: string) => ({ text, isError: false });

// Both the Windows launcher and the Unix sandbox start a shell. Only the shell sees the private pipe.
// A trailing sentinel preserves trailing newlines across command substitution.
export function privateCommand(command: string, variable: string, value: string) {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(variable) || value.includes("\0")) throw Error();
  return {
    command: variable + '=$(cat && printf .) || exit 1; export ' + variable + '="${' + variable + '%.}"; ' + command,
    stdin: value,
  };
}

export interface SecretUse {
  prompts: SecretPrompts;
  computer: string;
  blocked(): readonly string[];
  fetch?: PlatformFetch;
  command(command: string, variable: string, value: string, signal: AbortSignal): Promise<FencedRunResult>;
}

// Collect both streams before masking, then cut. No progress, native errors, headers or output files.
function masked(output: string, value: string) {
  const forms = [value, ...value.split(/\r?\n/).filter(Boolean), JSON.stringify(value).slice(1, -1), encodeURIComponent(value), Buffer.from(value).toString("base64"), Buffer.from(value).toString("base64url")];
  for (const form of forms.sort((a, b) => b.length - a.length)) output = output.replaceAll(form, "[masked]");
  return output.slice(0, 30000);
}

async function bodyOf(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) return Buffer.concat(chunks).toString("utf8");
      size += chunk.value.length;
      if (size > 1024 * 1024) return "[response too large]";
      chunks.push(chunk.value);
    }
  } finally { await reader.cancel(); }
}

export function secretsTool(d: SettingsTools & { bot: string }, use: SecretUse): CoreToolDef {
  const store = use.prompts.store;
  const read = async (n: string) => saved.parse(JSON.parse((await store.get(ref(n)))!.value.reveal()));
  return {
    name: "Secrets", inputSchema: schema,
    description: "You cannot read a secret back. Never ask for a value in chat or put one in tool input. request with name and purpose opens a private entry card to add or replace. list shows names, purposes and last use here. remove asks the person. Use a saved name with provider (provider plugin ID and index), setting (secret setting id, including wrapped MCP fields), command (command and variable for one sandboxed run), or web (https url, optional method, JSON body, header and prefix, default Authorization with Bearer). Use only the service and purpose the person intended. Never print, save or transform a credential.",
    async run(input, extra) {
      try {
        const p = fields.parse(input);
        const signal = extra?.signal ?? new AbortController().signal;
        if (!d.granted() || signal.aborted) return failed;
        if (p.action === "list") {
          return ok(JSON.stringify(await use.prompts.saved()));
        }
        const n = name.parse(p.name);
        if (p.action === "request") {
          if (!p.purpose) return failed;
          return await use.prompts.ask(d.bot, n, p.purpose, d.granted, signal) ? ok("Saved. Request again to replace, or remove to delete.") : failed;
        }
        if (p.action === "remove") {
          if (changePolicy["secret.remove"] === "ask" && !await confirmChange(d, "Delete this saved secret?", { Name: n }, signal)) return failed;
          await use.prompts.remove(n);
          d.changed?.("secrets");
          return ok("Removed. Request again to restore. Separately configured services keep their own credentials.");
        }
        if (p.action === "command" || p.action === "web") {
          const shell = p.action === "command";
          if (shell ? !p.command || !p.variable : !p.url || publicUrlRefusal(p.url, use.blocked())) return failed;
          const allowed = await d.request({
            kind: "tool", origin: d.origin(), session: d.session, bot: d.bot, computers: [use.computer],
            effect: shell ? "execute" : "fetch", contained: shell,
            fields: { title: { type: "text", text: shell ? "Run a command with a saved secret?" : "Send a saved secret to this address?" },
              detail: { type: "rows", rows: [{ label: "Secret", value: n }] }, command: { type: "code", code: shell ? p.command! : p.url! } },
            words: { act: shell ? "run a command with a saved secret" : "send a saved secret to a web address", said: ["title"], labels: { detail: "Which secret", ...(shell ? {} : { command: "Address" }) },
              title: shell ? "Use a saved secret?" : "Send a saved secret?", does: shell ? `run this command with ${nameInLine(n) === undefined ? "a saved secret" : `your secret ${n}`}` : `send ${nameInLine(n) === undefined ? "a saved secret" : `your secret ${n}`} to this address`, acts: nameInLine(n) === undefined ? ["detail"] : [] },
            ...(shell ? {} : { options: verbs("Send", "Don't send") }),
          }, signal);
          if (!allowed) return failed;
        }
        // A saved secret put to use as a sign-in or in a setting is a change: not silently for anyone but the person.
        if ((p.action === "provider" || p.action === "setting") && wisher(d) !== undefined &&
          !await confirmChange(d, "Use this saved secret?", { Secret: n, For: String(p.action === "provider" ? p.provider : p.id) }, signal)) return failed;
        const { value } = await read(n);
        if (signal.aborted || !d.granted()) return failed;
        let result: string;
        if (p.action === "provider") {
          const r = await d.dispatch("plugin.auth.signIn", { id: p.provider, index: p.index ?? 0, key: value }) as {state?: string};
          if (r.state !== "signed-in") return failed;
          result = "Provider signed in. Use plugin.auth.signOut to disconnect.";
        } else if (p.action === "setting") {
          const c = (await d.list.list({ kind: "app" }, p.environment)).find(x => p.environment !== undefined || x.self);
          if (!c || !p.id || !c.entries.some(e => e.id === p.id && e.kind === "secret") || !d.granted()) return failed;
          await d.list.set({ kind: "app" }, { computer: c.computer, id: p.id, value, secretOnly: true });
          result = "Secret field set. Set the field to null to remove it.";
        } else if (p.action === "command") {
          const r = await use.command(p.command!, p.variable!, value, signal);
          if (r.kind !== "exited") return failed;
          result = "Exit " + r.code + "\n" + masked(r.stdout + "\n" + r.stderr, value);
        } else {
          const headers = new Headers();
          headers.set(p.header ?? "Authorization", (p.prefix ?? (p.header ? "" : "Bearer ")) + value);
          if (p.body !== undefined) headers.set("Content-Type", "application/json");
          const r = await (use.fetch ?? pinnedFetch())(p.url!, { method: p.method ?? "GET", headers, redirect: "manual",
            signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]), ...(p.body !== undefined ? { body: p.body } : {}) });
          result = "HTTP " + r.status + "\n" + masked(await bodyOf(r), value);
        }
        await store.set(used(n), String(Date.now()), { synced: false });
        return ok(result);
      } catch { return failed; }
    },
  };
}
