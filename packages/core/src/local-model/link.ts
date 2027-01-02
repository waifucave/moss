// Whether there is no internet, for a turn that can't reach its provider. Asked around a turn, and every few seconds while something waits for the
// connection (`offline.ts`):
//
//   * is this computer on a network at all (an address of its own that isn't loopback or link-local)? Wi-Fi off, no cable;
//   * does the provider's own host answer a plain connection? One that refuses it answers too;
//   * does another? A provider that is down is not "no internet", so when its host is silent MOSS's own meeting point is tried, which the engine
//     talks to anyway to find the person's devices.
//
// Nobody new hears of it. A provider on this computer or on the
// person's own network is never "no connection": a server that isn't running is said as that.
import { connect } from "node:net";
import { networkInterfaces } from "node:os";

export interface LinkDeps {
  interfaces?(): ReturnType<typeof networkInterfaces>;
  /** Whether the host answers a plain connection within `ms`: it opens, or is refused. */
  reach?(host: string, port: number, ms: number): Promise<boolean>;
  /** Where a proxy is named (`HTTPS_PROXY`, …); default this process's. */
  env?: Record<string, string | undefined>;
}

const REACH_MS = 3_000;
/** MOSS's handshake service (`links/handshake-rendezvous.ts`). */
const ANOTHER = { host: "handshake.waifucave.com", port: 443 };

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
  socket.once("error", (err: NodeJS.ErrnoException) => done(err.code === "ECONNREFUSED" || err.code === "ECONNRESET"));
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

/** Whether a provider at `endpoint` is out on the internet; one whose address MOSS doesn't know is taken to be. */
export const needsInternet = (endpoint: string | undefined): boolean => endpoint === undefined || remoteHost(endpoint) !== undefined;

/** The proxy the providers' requests go through, when the environment names one: a direct connection would say nothing. */
export function proxyOf(env: Record<string, string | undefined>): { host: string; port: number } | undefined {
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
  const reach = deps.reach ?? reachNow;
  if (proxy !== undefined) return !(await reach(proxy.host, proxy.port, REACH_MS));
  return !(await reach(remote.host, remote.port, REACH_MS)) && !(await reach(ANOTHER.host, ANOTHER.port, REACH_MS));
}
