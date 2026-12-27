// Slack's host half (moss/slack, spec §7): the trigger of a routine that waits for a message, `{ type: slack, in, from?, words?, every? }`. It looks with the
// person's own sign-in of this connector, by its server's reading tool, without a model. Sign-in and tools are the core's (`moss.json`, `mcpServers`).
//
// Exports:
//   start(api) / stop()   the host half's lifecycle
//   slack                 the handler of the `triggers` entry: `check` (one look, while the routine is made), `arm`, `disarm`
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { keptInFile, MessageWatch } from "@waifucave/moss-plugin-sdk/message-watch";
import { slackSource, type SlackFields, type SlackMark } from "../src/source";

type Api = Pick<HostPluginApi, "routines" | "storage" | "tools">;
let watch: MessageWatch<SlackFields, SlackMark> | undefined;

export function start(api: Api): void {
  watch = new MessageWatch({
    source: slackSource(),
    read: (tool, input) => api.tools!.read!("slack", tool, input),
    now: () => Date.now(),
    after: (ms, fn) => { const t = setTimeout(fn, Math.min(ms, 2 ** 31 - 1)); return () => clearTimeout(t); },
    fire: (routine, text, came) => api.routines.fire(routine, "slack", text, came),
    kept: keptInFile(api.storage.dataFolder, "messages.json"),
    log: (line) => console.log(line),
  });
}
export function stop(): void { watch?.close(); watch = undefined; }

const on = (): MessageWatch<SlackFields, SlackMark> => { if (watch === undefined) throw new Error("the Slack trigger isn't started yet"); return watch; };
export const slack = {
  check: (args: { fields: Record<string, unknown> }) => on().check(args.fields),
  arm: (args: { routine: string; fields: Record<string, unknown> }) => on().arm(args.routine, args.fields),
  disarm: (args: { routine: string }) => on().disarm(args.routine),
};
