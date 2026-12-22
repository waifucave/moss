// Whether the person's own provider can be reached now. Two questions, asked only around a turn, never in the background:
//
//   * is this computer on a network at all (an address of its own that isn't loopback or link-local)? Wi-Fi off, no cable;
//   * does the provider's own host answer a plain connection? On a network with no way out it doesn't, and its name
//     usually doesn't resolve either.
//
// Only the host the turn is going to anyway is asked, so nobody new hears of it. A provider on this computer or on the
// person's own network is never "no connection": a server that isn't running is said as that.
import { connect } from "node:net";
import { networkInterfaces } from "node:os";

export interface LinkDeps {
  interfaces?(): ReturnType<typeof networkInterfaces>;
  /** Whether a plain connection to the host opens within `ms`. */
  reach?(host: string, port: number, ms: number): Promise<boolean>;
  /** Where a proxy is named (`HTTPS_PROXY`, …); default this process's. */
  env?: Record<string, string | undefined>;
}

const REACH_MS = 3_000;

export function onAnyNetwork(interfaces: ReturnType<typeof networkInterfaces> = networkInterfaces()): boolean {
  for (const list of Object.values(interfaces)) {
    for (const a of list ?? []) {
      if (a.internal) continue;
      if (a.family === "IPv4" && !a.address.startsWith("169.254.")) return true;
      if (a.family === "IPv6" && !/^(fe[89ab]|f[cd])/i.test(a.address)) return true;
    }
  }
  return false;
}

const reachNow = (host: string, port: number, ms: number): Promise<boolean> => new Promise((resolve) => {
  const socket = connect({ host, port });
  const done = (yes: boolean): void => { clearTimeout(timer); socket.destroy(); resolve(yes); };
  const timer = setTimeout(() => done(false), ms);
  socket.once("connect", () => done(true));
  socket.once("error", () => done(false));
});

/** The host and port of an endpoint out on the internet; undefined for one on this computer or a private address. */
export function remoteHost(endpoint: string | undefined): { host: string; port: number } | undefined {
  if (endpoint === undefined) return undefined;
  let url: URL;
  try { url = new URL(endpoint); } catch { return undefined; }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "" || host === "localhost" || host.endsWith(".local") || host.endsWith(".internal") || host === "::1" || /^(fe[89ab]|f[cd])[0-9a-f]*:/i.test(host)) return undefined;
  if (/^(127\.|10\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(host)) return undefined;
  return { host, port: url.port !== "" ? Number(url.port) : url.protocol === "http:" ? 80 : 443 };
}

/** The proxy the providers' requests go through, when the environment names one: a direct connection would say nothing. */
function proxyOf(env: Record<string, string | undefined>): { host: string; port: number } | undefined {
  const named = env.HTTPS_PROXY ?? env.https_proxy ?? env.HTTP_PROXY ?? env.http_proxy;
  if (named === undefined || named === "") return undefined;
  try {
    const url = new URL(named.includes("://") ? named : `http://${named}`);
    return { host: url.hostname.replace(/^\[|\]$/g, ""), port: url.port !== "" ? Number(url.port) : url.protocol === "https:" ? 443 : 80 };
  } catch {
    return undefined;
  }
}

/** Whether there is no way to the provider at `endpoint` now. `undefined` endpoint (a provider whose address MOSS doesn't
 *  know): only the first question is asked. */
export async function noConnectionTo(endpoint: string | undefined, deps: LinkDeps = {}): Promise<boolean> {
  const remote = remoteHost(endpoint);
  if (endpoint !== undefined && remote === undefined) return false;
  if (!onAnyNetwork((deps.interfaces ?? networkInterfaces)())) return true;
  if (remote === undefined) return false;
  const proxy = proxyOf(deps.env ?? process.env);
  if (proxy !== undefined) return !(await (deps.reach ?? reachNow)(proxy.host, proxy.port, REACH_MS));
  return !(await (deps.reach ?? reachNow)(remote.host, remote.port, REACH_MS));
}
