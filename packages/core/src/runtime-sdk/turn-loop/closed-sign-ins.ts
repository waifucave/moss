// What a bot is told when a command of its own fails at one of the closed sign-in places (`SECRET_READ_PLACES`), or when a page answers as one that is
// private does: whose sign-in it is, that it stays closed, and the way there is instead. MOSS's own connector for that service where there is one;
// else the person runs the command. It opens nothing.
//
// The place is known from what the sandbox refused (macOS: the runtime names each refused path after the output). Where the system names none (Linux and
// Windows hide the place, and the program finds nothing), it is known from the program that keeps its sign-in there, when that place is on the disk. So is
// a program whose failure a pipe or the command after it covered (`gh auth status | head`), once the output carries the system's own refusal.
import type { Os } from "@waifucave/moss-protocol";
import { SECRET_READ_PLACES, type SecretClass } from "../../contracts/fence";
import type { PluginRecord } from "../../contracts/plugin-registry";
import { reachesInside } from "../../agents/memory";
import { placesOf } from "../../fence/secret-reads";
import { connectorList, partList, setUpList } from "../../registry/connector-list";
import { SUGGEST_NAME } from "../../registry/suggest";

/** Whose sign-in a place holds, MOSS's connector for it (`connector-list.ts`; one that isn't offered here counts as none), and the programs that sign in with it. */
interface SignIn { whose: string; service?: string; programs?: readonly string[] }
const GITHUB = "github", CLOUD = "cloudflare";
/** By the place as `SECRET_READ_PLACES` writes it. A place that isn't here is named by what it holds. */
export const SIGN_INS: Readonly<Record<string, SignIn>> = {
  ".config/gh": { whose: "the GitHub CLI's sign-in", service: GITHUB, programs: ["gh"] },
  "AppData/Roaming/GitHub CLI": { whose: "the GitHub CLI's sign-in", service: GITHUB, programs: ["gh"] },
  ".config/hub": { whose: "the GitHub sign-in of hub", service: GITHUB, programs: ["hub"] },
  ".config/glab-cli": { whose: "the GitLab CLI's sign-in", service: "gitlab", programs: ["glab"] },
  ".config/.wrangler": { whose: "the Cloudflare sign-in of wrangler", service: CLOUD, programs: ["wrangler"] },
  "Library/Application Support/com.vercel.cli": { whose: "the Vercel CLI's sign-in", service: "vercel", programs: ["vercel"] },
  "Library/Application Support/Slack": { whose: "the Slack app's sign-in", service: "slack" },
  ".config/Slack": { whose: "the Slack app's sign-in", service: "slack" },
  "Library/Mail": { whose: "the mail kept by Apple Mail", service: "apple-mail" },
  "Library/Messages": { whose: "the messages kept on this Mac", service: "imessage-history" },
  ".aws": { whose: "the AWS CLI's sign-in", service: "aws", programs: ["aws"] },
  ".config/gcloud": { whose: "the Google Cloud CLI's sign-in", service: "google-cloud", programs: ["gcloud"] },
  "AppData/Roaming/gcloud": { whose: "the Google Cloud CLI's sign-in", service: "google-cloud", programs: ["gcloud"] },
  ".azure": { whose: "the Azure CLI's sign-in", programs: ["az"] },
  ".kube": { whose: "the sign-in to Kubernetes clusters", programs: ["kubectl"] },
  ".fly": { whose: "the Fly.io CLI's sign-in", programs: ["fly", "flyctl"] },
  ".config/op": { whose: "the 1Password CLI's sign-in", programs: ["op"] },
};

/** A closed place a command was stopped at: the place, and what a person would call it. */
export interface ClosedPlace { place: string; whose: string; service?: string }
const closed = (place: string, cls: SecretClass): ClosedPlace => {
  const known = SIGN_INS[place];
  return { place, whose: known?.whose ?? `a place that holds ${cls}`, ...(known?.service === undefined ? {} : { service: known.service }) };
};

const BLOCK = /<sandbox_violations>\n([\s\S]*?)\n<\/sandbox_violations>/;
/** The programs a command starts, by name: the first word of each of its parts, after any `NAME=value`. */
export function programsOf(command: string): string[] {
  return command.split(/[;&|\n(){}]+/).flatMap((part) => {
    const first = part.trim().split(/\s+/).find((w) => !/^[A-Za-z_]\w*=/.test(w) && !["sudo", "env", "exec", "time", "command", "!", "then", "do", "else"].includes(w));
    return first === undefined || first === "" ? [] : [first.replace(/^["']|["']$/g, "").split(/[\\/]/).pop()!.replace(/\.exe$/i, "").toLowerCase()];
  });
}

const SYSTEM_REFUSED = /operation not permitted|permission denied|access is denied/i;
/** The closed place a command was stopped at (`failed`: it ended as failed), one MOSS has a connector for before any other; undefined when it was none. */
export function closedPlaceOf(o: { command: string; output: string; userHome: string; os: Os; failed?: boolean }): ClosedPlace | undefined {
  if (o.failed === false && !SYSTEM_REFUSED.test(o.output)) return undefined;
  const places = placesOf(o.userHome, o.os);
  const hit: ClosedPlace[] = [];
  for (const line of (BLOCK.exec(o.output)?.[1] ?? "").split("\n").slice(0, 64)) {
    const path = /\bdeny\(\d+\) file-[\w-]+ (\/.*)$/.exec(line.trimEnd())?.[1];
    const at = path === undefined ? undefined : places.find((p) => p.paths.some((x) => reachesInside(path, x, o.os)));
    if (at !== undefined) hit.push(closed(at.name, at.cls));
  }
  if (hit.length === 0) {
    const run = new Set(programsOf(o.command));
    for (const p of places) if (p.there && SIGN_INS[p.name]?.programs?.some((x) => run.has(x)) === true) hit.push(closed(p.name, p.cls));
  }
  return hit.find((h) => h.service !== undefined) ?? hit[0];
}

/** What stands behind the way: the plugins here, and whether this session can propose one itself. */
export interface WayDeps { plugins: readonly PluginRecord[]; proposes: boolean; os?: string }

/** The way to a service through MOSS, or undefined where MOSS has none on this environment. */
export function wayTo(service: string, d: WayDeps): string | undefined {
  const own = setUpList(d.plugins).find((p) => p.id === service) ?? partList(d.plugins, d.os).find((p) => p.id === service);
  const web = own === undefined ? connectorList(d.plugins).find((c) => c.id === service) : undefined;
  const name = own?.name ?? web?.name;
  if (name === undefined) return undefined;
  if (own?.on === true || (web?.plugin !== undefined && d.plugins.find((p) => p.id === web.plugin)?.state === "running")) return `${name} is connected in MOSS already: find its tools with Glossary and use those.`;
  return d.proposes ? `MOSS connects ${name} itself: propose it now with ${SUGGEST_NAME}, id ${JSON.stringify(service)} (load ${SUGGEST_NAME} with Glossary if you don't have it), instead of saying that you can't.`
    : `MOSS connects ${name} itself: say that the user can connect it in MOSS, Settings, Plugins, and its tools are here then.`;
}

/** The one line beside a command's failure. `outside`: this session may ask to run one command outside the sandbox. */
export function closedPlaceLine(at: ClosedPlace, d: WayDeps & { outside: boolean }): string {
  const way = at.service === undefined ? undefined : wayTo(at.service, d);
  return `moss: this command was stopped at ${at.whose} (~/${at.place}), which is closed to bots. ${way
    ?? `The user can run this command themselves${d.outside ? ", or you ask to run this one command outside the sandbox" : ""}.`}`;
}

/** The sites of the services MOSS connects whose pages answer "not found" to somebody who isn't signed in. */
const SITES: readonly [host: string, service: string][] = [
  ["github.com", GITHUB], ["githubusercontent.com", GITHUB], ["gitlab.com", "gitlab"], ["notion.so", "notion"], ["linear.app", "linear"], ["atlassian.net", "atlassian"],
  ["docs.google.com", "google"], ["drive.google.com", "google"], ["slack.com", "slack"],
];
/** The service whose page a WebFetch was refused (401, 403) or told isn't there (404), from the answer's own line; undefined for any other. */
export function privatePageOf(output: string): string | undefined {
  for (const m of output.matchAll(/^(https?:\/\/\S+) answered (?:401|403|404)\b/gm)) {
    let host: string;
    try { host = new URL(m[1]!).hostname.toLowerCase(); } catch { continue; }
    const site = SITES.find(([h]) => host === h || host.endsWith(`.${h}`));
    if (site !== undefined) return site[1];
  }
  return undefined;
}
export function privatePageLine(service: string, d: WayDeps): string | undefined {
  const way = wayTo(service, d);
  return way === undefined ? undefined : `moss: a private page answers like this too, and WebFetch sees only what anyone can. If it is the user's own: ${way}`;
}
