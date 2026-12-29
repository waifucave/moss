import { z } from "zod";
import type { CoreToolDef } from "../runtime-sdk/turn-loop/servers";
import { pinnedFetch, type PlatformFetch } from "../plugin-host/pinned-fetch";
import { publicUrlRefusal } from "../runtime-sdk/model-plugins/public-fetch";
import { ref, SavedSecretValue as saved, used, type SecretPrompts } from "./secret-prompts";
import { SecretName } from "@waifucave/moss-protocol";
import { confirmChange, wisher, type SettingsTools } from "./bot-tools";
import { environmentOf, PLAIN_ENVIRONMENTS } from "../tree/environment-names";
import { changePolicy } from "./change-policy";
import type { FencedRunResult } from "../fence/spawn";
import { nameInLine } from "../approvals/title-name";
import { verbs } from "../approvals/verbs";
import { isContractError } from "../contracts/common";

const name = SecretName;
const fields = z.strictObject({
  action: z.enum(["request", "list", "remove", "provider", "setting", "command", "web"]),
  name: name.optional(), purpose: z.string().trim().min(1).max(500).optional(),
  provider: z.string().min(1).max(256).optional(), index: z.number().int().min(0).max(31).optional(),
  id: z.string().min(1).max(300).optional(), environment_id: z.string().min(1).optional().describe("For setting: an environment, by its environment_id or name. Defaults to this one."),
  command: z.string().min(1).max(32000).optional(), variable: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,127}$/).optional(),
  url: z.string().max(4096).optional(), header: z.string().regex(/^[A-Za-z0-9-]{1,128}$/).optional(),
  prefix: z.string().max(128).optional(), method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]).optional(),
  body: z.string().max(64000).optional(),
});
const schema = z.toJSONSchema(fields, { io: "input" });
// Each cause in its own words, none of them what a store, a command or a site said: that could hold the value.
const no = (text: string) => ({ isError: true, text });
const failed = no("The secret couldn't be used. Check the name and destination. Never paste a value in chat.");
const NOT_ALLOWED = no("The person didn't allow it. Nothing was used or changed."), NOT_GRANTED = no("This session may not use secrets now. Nothing was used or changed.");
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
  /** Whether such a command runs with no sandbox now (`fence/open-level.ts`): then it isn't held to anything, and is judged as any command. */
  open?(): boolean;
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
    description: "You cannot read a secret back. Never ask for a value in chat or put one in tool input. request with name and purpose opens a private entry card to add or replace. list shows names, purposes and last use here. remove asks the person. Use a saved name with provider (provider plugin ID and index), setting (secret setting id, including wrapped MCP fields), command (command and variable for one run at the current approval level), or web (https url, optional method, JSON body, header and prefix, default Authorization with Bearer). Use only the service and purpose the person intended. Never print, save or transform a credential.",
    async run(input, extra) {
      try {
        const given = (typeof input === "object" && input !== null ? input : {}) as Record<string, unknown>;
        const { environment: _older, ...rest } = given, where = environmentOf(given);
        const parsed = fields.safeParse("environment" in given ? { ...rest, environment_id: where } : input);
        // The fields' names alone: what stood in them may be a value.
        if (!parsed.success) return no(`Check ${[...new Set(parsed.error.issues.map((i) => i.path.join(".") || "the fields"))].join(", ").slice(0, 200)}. Never put a value in a field.`);
        const p = parsed.data;
        const signal = extra?.signal ?? new AbortController().signal;
        if (!d.granted()) return NOT_GRANTED;
        if (signal.aborted) return no("The turn was stopped. Nothing was used or changed.");
        if (p.action === "list") {
          return ok(JSON.stringify(await use.prompts.saved()));
        }
        const n = p.name;
        if (n === undefined) return no("Name the secret in name.");
        if (p.action === "request") {
          if (!p.purpose) return no("Say what it is for in purpose: the person reads it on the card.");
          const end = await use.prompts.ask(d.bot, n, p.purpose, d.granted, signal);
          if (end === "not-saved") return no(`The person entered ${n}, but it couldn't be saved on this environment. Nothing was kept: tell them, and request it again.`);
          return end === "saved" ? ok("Saved, but nothing uses it yet: provider signs a model provider in with it, setting puts it in a setting. Request again to replace, or remove to delete.") : no(`The person entered nothing for ${n}. Nothing was saved.`);
        }
        if (p.action === "remove") {
          // Asked of the store before the person is: a wrong name is no card, and never told as removed.
          if (await store.get(ref(n)) === null) return no(`There is no saved secret ${n} here: list shows them. Nothing was removed.`);
          if (changePolicy["secret.remove"] === "ask" && !await confirmChange(d, "Delete this saved secret?", { Name: n }, signal)) return NOT_ALLOWED;
          await use.prompts.remove(n);
          d.changed?.("secrets");
          return ok("Removed. Request again to restore. Separately configured services keep their own credentials.");
        }
        if (p.action === "command" || p.action === "web") {
          const shell = p.action === "command";
          if (shell && (!p.command || !p.variable)) return no("Give command, and in variable the name of the environment variable that will hold the secret.");
          const refused = shell ? undefined : !p.url ? "name the address in url" : publicUrlRefusal(p.url, use.blocked());
          if (refused !== undefined) return no(`Not sent: ${refused}.`);
          const allowed = await d.request({
            kind: "tool", origin: d.origin(), session: d.session, bot: d.bot, computers: [use.computer],
            effect: shell ? "execute" : "fetch", contained: shell && use.open?.() !== true,
            fields: { title: { type: "text", text: shell ? "Run a command with a saved secret?" : "Send a saved secret to this address?" },
              detail: { type: "rows", rows: [{ label: "Secret", value: n }] }, command: { type: "code", code: shell ? p.command! : p.url! } },
            words: { act: shell ? "run a command with a saved secret" : "send a saved secret to a web address", said: ["title"], labels: { detail: "Which secret", ...(shell ? {} : { command: "Address" }) },
              title: shell ? "Use a saved secret?" : "Send a saved secret?", does: shell ? `run this command with ${nameInLine(n) === undefined ? "a saved secret" : `your secret ${n}`}` : `send ${nameInLine(n) === undefined ? "a saved secret" : `your secret ${n}`} to this address`, acts: nameInLine(n) === undefined ? ["detail"] : [] },
            ...(shell ? {} : { options: verbs("Send", "Don't send") }),
          }, signal);
          if (!allowed) return NOT_ALLOWED;
        }
        // A saved secret put to use as a sign-in or in a setting is a change: not silently for anyone but the person.
        if ((p.action === "provider" || p.action === "setting") && wisher(d) !== undefined &&
          !await confirmChange(d, "Use this saved secret?", { Secret: n, For: String(p.action === "provider" ? p.provider : p.id) }, signal)) return NOT_ALLOWED;
        const { value } = await read(n).catch(() => ({ value: undefined }));
        if (value === undefined) return no(`There is no saved secret ${n} here that can be read: list shows them, request adds one.`);
        if (signal.aborted || !d.granted()) return NOT_GRANTED;
        let result: string;
        if (p.action === "provider") {
          const r = await d.dispatch("plugin.auth.signIn", { id: p.provider, index: p.index ?? 0, key: value }) as {state?: string};
          if (r.state !== "signed-in") return no(`The provider ${String(p.provider)} didn't sign in with it.`);
          result = "Provider signed in. Use plugin.auth.signOut to disconnect.";
        } else if (p.action === "setting") {
          const at = p.environment_id === undefined ? undefined : (d.environments ?? PLAIN_ENVIRONMENTS).nameOf(p.environment_id);
          if (at !== undefined && "refused" in at) return no(at.refused);
          const c = (await d.list.list({ kind: "app" }, at?.name).catch((err: unknown) => { if (isContractError(err, "not_found")) return []; throw err; })).find(x => at !== undefined || x.self);
          if (!c) return no("That environment can't be reached now. Nothing was changed.");
          if (!p.id || !c.entries.some(e => e.id === p.id && e.kind === "secret")) return no("There is no setting with that id that takes a secret: SettingsSearch finds them.");
          if (!d.granted()) return NOT_GRANTED;
          try { await d.list.set({ kind: "app" }, { computer: c.computer, id: p.id, value, secretOnly: true }); } catch (err) {
            // The engine's own refusal (the environment is off, its MOSS is older, the field asks first) says what to do next. With the value masked all the same.
            if (!isContractError(err)) throw err;
            return no(`The setting didn't take it: ${masked(err.message, value).slice(0, 500)}`);
          }
          result = "Secret field set. Set the field to null to remove it.";
        } else if (p.action === "command") {
          const r = await use.command(p.command!, p.variable!, value, signal);
          if (r.kind !== "exited") return no(r.kind === "timeout" ? "The command ran too long and was stopped." : "The command didn't run: its sandbox refused it.");
          result = "Exit " + r.code + "\n" + masked(r.stdout + "\n" + r.stderr, value);
        } else {
          const headers = new Headers();
          // (The header's own refusal could name the value.)
          try { headers.set(p.header ?? "Authorization", (p.prefix ?? (p.header ? "" : "Bearer ")) + value); } catch { return no(`Not sent: ${n} holds a character a web header can't carry, like a line break or a letter outside the Latin ones. Ask for it again with request.`); }
          if (p.body !== undefined) headers.set("Content-Type", "application/json");
          const r = await (use.fetch ?? pinnedFetch())(p.url!, { method: p.method ?? "GET", headers, redirect: "manual",
            signal: AbortSignal.any([signal, AbortSignal.timeout(60000)]), ...(p.body !== undefined ? { body: p.body } : {}) });
          result = "HTTP " + r.status + "\n" + masked(await bodyOf(r), value);
        }
        // What was asked for is done: a note of when that can't be kept never makes it a failure (a bot would do it again).
        await store.set(used(n), String(Date.now()), { synced: false }).catch(() => undefined);
        return ok(result);
      } catch { return failed; }
    },
  };
}
