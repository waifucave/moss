// Slack's host half (moss/slack, spec §7): the trigger of a routine that waits for a message, `{ type: slack, in?, from?, words?, every? }`. It looks with the
// person's own sign-in of this connector, by its server's reading tools, without a model; and where the person added their Slack app's key for it, Slack tells it that
// something came (`src/line.ts`), so it looks at once; one of the person's environments holds that connection for all (`src/share.ts`). Sign-in, tools and that key are the core's (`moss.json`).
//
// Exports:
//   start(api) / stop()   the host half's lifecycle
//   slack                 the handler of the `triggers` entry: `check` (one look, while the routine is made), `arm`, `disarm`
import type { HostPluginApi } from "@waifucave/moss-plugin-sdk";
import { keptInFile, MessageWatch } from "@waifucave/moss-plugin-sdk/message-watch";
import { addressFrom, SlackLine } from "../src/line";
import { SlackShare } from "../src/share";
import { meantFor, noteOf, slackSource, type SlackFields, type SlackMark } from "../src/source";

type Api = Pick<HostPluginApi, "elsewhere" | "net" | "plugin" | "routines" | "settings" | "storage" | "tools">;
/** How long a routine that is made waits to know whether Slack tells, and how long the connection is kept for it. */
const SETTLE_MS = 20_000, KEEP_MS = 60_000;
let watch: MessageWatch<SlackFields, SlackMark> | undefined, line: SlackShare | undefined, api: Api | undefined, letGo: (() => void) | undefined;
const after = (ms: number, fn: () => void): (() => void) => { const t = setTimeout(fn, Math.min(ms, 2 ** 31 - 1)); return () => clearTimeout(t); };

/** Each routine's line and form say which way is on. */
function say(): void {
  for (const { routine, summary, fields } of watch?.summaries() ?? []) void api?.routines.say?.(routine, "slack", { summary, note: noteOf(line, fields.in === undefined) }).catch(() => undefined);
}

export function start(given: Api): void {
  api = given;
  let since: number | undefined, mine: SlackShare;
  const now = (): number => Date.now();
  const own = new SlackLine({
    address: async () => addressFrom(() => given.net.fetch("https://slack.com/api/apps.connections.open", { method: "POST" }, { auth: "slack-app-key" })),
    open: (url) => given.net.socket(url, {}, { auth: false }),
    now, after, heard: (n) => mine.lineHeard(n), changed: () => mine.lineChanged(),
  });
  mine = line = new SlackShare({
    line: own, name: given.plugin.computer, now, after,
    ...(given.elsewhere === undefined ? {} : { others: given.elsewhere }),
    app: async () => { const id = await given.settings.get<string>("appId"); return typeof id === "string" && id.trim() !== "" ? id.trim() : undefined; },
    heard: (n) => watch?.soon((f) => meantFor(f, n)),
    changed: () => {
      if (line !== mine) return;
      // A connection that begins anew: what came meanwhile is looked for once.
      if (mine.since !== undefined && mine.since !== since) watch?.soon(() => true);
      since = mine.since;
      watch?.again();
      say();
    },
  });
  watch = new MessageWatch({
    source: slackSource(mine),
    read: (tool, input) => given.tools!.read!("slack", tool, input),
    now: () => Date.now(), after,
    fire: (routine, text, came) => given.routines.fire(routine, "slack", text, came),
    kept: keptInFile(given.storage.dataFolder, "messages.json"),
    log: (l) => console.log(l),
  });
}
export function stop(): void { letGo?.(); letGo = undefined; const l = line; line = undefined; void l?.want(false); watch?.close(); watch = undefined; api = undefined; }

const on = (): MessageWatch<SlackFields, SlackMark> => { if (watch === undefined) throw new Error("the Slack trigger isn't started yet"); return watch; };
/** The connection stays while a routine waits, and a moment for one that is being made. */
function hold(): void { if (watch !== undefined && letGo === undefined) void line?.want(watch.size > 0); }
/** What the routines here wait for, for the environment that holds the connection. */
function waits(): void { line?.waits((watch?.summaries() ?? []).map(({ fields: f }) => ({ ...(f.in === undefined ? {} : { in: f.in }), ...(f.from === undefined ? {} : { from: f.from }), ...(f.words === undefined ? {} : { words: f.words }) }))); }

export const slack = {
  async check(args: { fields: Record<string, unknown> }) {
    const w = on(), l = line!;
    letGo?.();
    letGo = after(KEEP_MS, () => { letGo = undefined; hold(); });
    void l.want(true);
    await l.settled(SETTLE_MS);
    return w.check(args.fields);
  },
  arm(args: { routine: string; fields: Record<string, unknown> }) {
    const said = on().arm(args.routine, args.fields);
    waits();
    void line?.want(true);
    return { ...said, note: noteOf(line, slackSource().fields(args.fields).in === undefined) };
  },
  disarm(args: { routine: string }) { on().disarm(args.routine); waits(); hold(); },
};
