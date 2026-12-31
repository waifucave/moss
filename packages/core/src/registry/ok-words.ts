// A plugin's OK card in the words of the person who reads it (the owner, 2026-12-24): first the question, then who wants it and why, what it is and
// who makes it, what a yes means, and the address it talks to. The technical lines the same OK is judged by (`describeOk`, `treeOkLines`) stay what
// they are, behind "Show everything": this file only says them again.
//
// Nothing that warns is lost: a line is taken out of view only when this file knows it word for word and says the same thing plainly. Any other
// line of the plugin's OK stands on the card as it is.
//
// The title is MOSS's own words (`title-name.ts`): it carries a name only for a connector on MOSS's own list. Any other name, and the address of a
// service MOSS doesn't know, is a line under it.
import type { PluginProvenance, SealedValue } from "@waifucave/moss-protocol";
import { WANTED_BY } from "../approvals/wanted-by";
import { nameInLine, trustedTitleName } from "../approvals/title-name";
import type { CardWords } from "../approvals/card-words";
import { capabilityOkText, UNSHOWN_POINTS, type ManifestReport } from "@waifucave/moss-plugin-sdk";
import { connectorAt } from "./connector-list";

export interface OkWords {
  title: string;
  /** What it is and what a yes means, a sentence each. */
  what: string[];
  /** Who wants it, when it isn't the person. */
  reason?: SealedValue;
  /** The technical lines said plainly above, word for word. */
  detail: string[];
  /** A connector on MOSS's own list, with nothing on its card that the list doesn't say: the small card. `before` stands in view, `more` in its details. */
  small?: { row: string; name: string; does: string; before: string; more: string };
  /** The card in two lines (`CardWords`). */
  two: Pick<CardWords, "title" | "does" | "acts" | "by">;
  /** It is a connector alone: an address MOSS wrote down, with no files anyone could read. */
  service?: true;
}

/** A connector's id where a card names its picture (`Card.accessRow`). */
export const CONNECTOR_ROW = "connector:";

/** What a plugin adds, as a person would call it. A point another plugin declares goes by its own name. */
export const ADDS: Readonly<Record<string, string>> = {
  bot: "a bot", models: "models", mcpServers: "tools", skills: "skills", agents: "agents your bots can start", agentBackends: "coding agents", hooks: "steps of its own in your bots' turns",
  commands: "commands", triggers: "ways to start a routine", turns: "turns other plugins can take", computerProviders: "a cloud computer service", computer: "a cloud computer",
  relays: "a relay between your devices", notifiers: "notifications", companions: "a way in from other devices", figures: "your bots' characters on your phones", themes: "looks", "app.root": "a window of its own in place of MOSS's",
  "app.surface": "floating windows", "app.background": "parts that run with no window", locales: "translations", ui: "parts of the window",
};
const listed = (items: readonly string[]): string => (items.length < 2 ? items.join("") : `${items.slice(0, -1).join(", ")} and ${items.at(-1)}`);

/** The one remote server a plugin made of an address is, or undefined for any other plugin. */
function serviceOf(report: ManifestReport, provenance: PluginProvenance): { url: string; host: string } | undefined {
  if (provenance.wrapped?.from !== "mcp-url" || report.class !== "data" || report.contributions.some((c) => c.point !== "mcpServers")) return undefined;
  const servers = Object.values(report.manifest?.contributes?.mcpServers ?? {});
  const url = servers.length === 1 && servers[0]!.type === "http" ? servers[0]!.url : undefined;
  return typeof url !== "string" || !URL.canParse(url) ? undefined : { url, host: new URL(url).host };
}

/** The capability `sessions.names` as the OK lists it. */
const SEES_NAMES = `It ${capabilityOkText("sessions.names")}.`;

/** One technical line in plain words, `[]` for one another sentence says already, undefined for one this file doesn't know. */
function plain(line: string, id: string, service: { host: string } | undefined): string[] | undefined {
  if (line === `${id} is data only: files, no code.`) return service !== undefined ? [] : ["It is files only and runs no code."];
  if (line === `${id} shows web pages.`) return ["It shows pages of its own."];
  if (line === `${id} runs code on your environments.`) return ["It runs code on your environments."];
  const adds = /^It adds: (.+)\.$/.exec(line)?.[1];
  const shown = adds?.split(", ").filter((p) => !UNSHOWN_POINTS.has(p));
  if (shown !== undefined) return service !== undefined || shown.length === 0 ? [] : [`It adds ${listed([...new Set(shown.map((p) => (Object.hasOwn(ADDS, p) ? ADDS[p]! : p)))])}.`];
  if (line === SEES_NAMES) return ["It sees which of your bots' and code sessions there are, by name, and when each begins and ends. It reads nothing that is said in them."];
  if (service !== undefined && line === `Its components reach only ${service.host}.`) return [];
  if (line === "Its code reaches no host.") return ["Its code reaches no address at all."];
  if (line === "Its components reach no host; its host code can reach any host.") return ["Its code can reach any address on the network."];
  const reach = /^Its components reach only ([^;]+?)(; so does its host code|; its host code can reach any host)?\.$/.exec(line);
  if (reach !== null) return [reach[2]?.includes("any host") === true ? `Its pages and tools reach only ${reach[1]}, but its own code can reach any address on the network.` : `It reaches only ${reach[1]} on the network.`];
  if (/^MOSS made this plugin around [^;]+; you can open and edit it in the plugins folder\.$/.test(line)) return [];
  return undefined;
}

export function okWords(o: { id: string; name: string; report: ManifestReport; provenance: PluginProvenance; lines: readonly string[]; /** It ran before, and what it is now needs another yes. */ again?: boolean }): OkWords {
  const service = serviceOf(o.report, o.provenance);
  const known = service === undefined ? undefined : connectorAt(service.url);
  const name = known === undefined ? undefined : trustedTitleName({ kind: "engine" }, known.name);
  const rest: string[] = [], detail: string[] = [];
  for (const line of o.lines) {
    const said = plain(line, o.id, service);
    rest.push(...(said ?? [line]));
    if (said !== undefined) detail.push(line);
  }
  const wanted = o.provenance.wanted;
  const reason: SealedValue | undefined = wanted === undefined ? undefined : {
    type: "rows", rows: [{ label: WANTED_BY, value: wanted.by, name: true }, ...(wanted.why === undefined ? [] : [{ label: "What for", value: wanted.why, name: true as const }])],
  };
  const by = wanted === undefined ? {} : { by: wanted.by };
  const points = detail.flatMap((l) => /^It adds: (.+)\.$/.exec(l)?.[1]!.split(", ") ?? []).filter((p) => !UNSHOWN_POINTS.has(p));
  const adds = points.length > 0 && points.every((p) => Object.hasOwn(ADDS, p)) ? `, which adds ${listed([...new Set(points.map((p) => ADDS[p]!))])}` : "";
  const all = reason === undefined ? {} : { reason };
  if (service === undefined) {
    const called = nameInLine(o.name);
    const two = { title: o.again === true ? "Let a plugin run again?" : "Turn on a plugin?", does: `${o.again === true ? "run" : "turn on"} ${called ?? "this plugin"}${o.again === true ? " as it is now" : adds}`, acts: called === undefined ? ["what"] : [], ...by };
    return { title: o.again === true ? "Let this plugin run as it is now?" : "Add this plugin?", what: [`Its name: ${o.name}`, ...rest], ...all, detail, two };
  }
  // A yes is for every bot and session (§5.1: every bot on every device sees every server), whoever asked.
  const next = known?.access === "sign-in" ? `You sign in at ${known.name} next.` : known?.access === "none" ? "It needs no sign-in." : "If it needs a sign-in, that comes next.";
  const yes = `If you say yes, all your bots and sessions can use its tools. ${next}`;
  const where = `Its tools talk to ${service.host} and to no other address. Nothing of it runs on your environments.`;
  return {
    title: name === undefined ? "Connect this service?" : `Connect ${name}?`,
    what: known !== undefined
      ? [`${known.name}'s own service. ${known.about}${known.limit === undefined ? "" : ` ${known.limit}`}`, yes, where, ...rest]
      : [`Its address: ${service.host}`, ...(wanted?.about ?? ["MOSS doesn't know this service or who runs it."]), yes, where, ...rest],
    ...all, detail, service: true,
    two: { title: name === undefined ? "Connect a service?" : `Connect ${name}?`, does: `connect ${name ?? "this service"}, so all your bots and sessions can use its tools`, acts: name === undefined ? ["what"] : [], ...by },
    ...(known !== undefined && name !== undefined && rest.length === 0 ? { small: { row: `${CONNECTOR_ROW}${known.id}`, name, does: `connect ${name}, so all your bots and sessions can use it`, before: known.access === "sign-in" ? `You sign in at ${name} next.` : "It needs no sign-in.", more: `${known.about}${known.limit === undefined ? "" : ` ${known.limit}`}` } } : {}),
  };
}
