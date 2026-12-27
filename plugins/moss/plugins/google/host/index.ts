// Google's host half (moss/google, spec §7): the trigger of a routine that waits for a mail, `{ type: gmail, from?, subject?, label?, every? }`. It looks with the
// person's own sign-in in Gmail, by its server's reading tools, without a model. Sign-in and tools are the core's (`moss.json`, `mcpServers`).
//
// Exports:
//   start(api) / stop()   the host half's lifecycle
//   gmail                 the handler of the `triggers` entry: `check` (one look, while the routine is made), `arm`, `disarm`
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { keptInFile, MessageWatch } from "@waifucave/moss-plugin-sdk/message-watch";
import { gmailSource, type MailFields, type MailMark } from "../src/source";

type Api = Pick<HostPluginApi, "routines" | "storage" | "tools">;
let watch: MessageWatch<MailFields, MailMark> | undefined;

export function start(api: Api): void {
  watch = new MessageWatch({
    source: gmailSource(),
    read: (tool, input) => api.tools!.read!("gmail", tool, input),
    now: () => Date.now(),
    after: (ms, fn) => { const t = setTimeout(fn, Math.min(ms, 2 ** 31 - 1)); return () => clearTimeout(t); },
    fire: (routine, text, came) => api.routines.fire(routine, "gmail", text, came),
    kept: keptInFile(api.storage.dataFolder, "mails.json"),
    log: (line) => console.log(line),
  });
}
export function stop(): void { watch?.close(); watch = undefined; }

const on = (): MessageWatch<MailFields, MailMark> => { if (watch === undefined) throw new Error("the Gmail trigger isn't started yet"); return watch; };
export const gmail = {
  check: (args: { fields: Record<string, unknown> }) => on().check(args.fields),
  arm: (args: { routine: string; fields: Record<string, unknown> }) => on().arm(args.routine, args.fields),
  disarm: (args: { routine: string }) => on().disarm(args.routine),
};
