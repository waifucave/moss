// The forwarder plugin's host half (moss/forwarder). It starts on each computer (host.start "each"), since
// each computer receives the webhooks of the routines whose files it holds (spec §7).
//
// Exports:
//   start(api) / stop()   the host half's lifecycle
//   ingress               the handler of this plugin's `webhook.ingress` entry (moss.json)

import { ForwarderClient } from "../src/client";
import { WebhookIngress } from "../src/ingress";
import { coreKeys } from "../src/keys";
import type { HostApi } from "./api";

export const DEFAULT_ORIGIN = "https://hooks.waifucave.com";
/** The name of this computer's forwarder key in the core's key store. */
const KEY_NAME = "forwarder";

let client: ForwarderClient | null = null;
let current: WebhookIngress | null = null;

/** The service's origin: the default, or a development profile's local emulator (the `origin` setting, this device's
 *  own): `https:`, or plain `http:` to this computer's loopback; anything else is the default. The core adds the account
 *  token only for waifucave.com hosts (or a development profile's emulator) in this plugin's `network:` list. */
export function originFrom(setting: unknown): string {
  if (typeof setting !== "string" || setting === "") return DEFAULT_ORIGIN;
  try {
    const url = new URL(setting);
    const loopback = url.hostname === "127.0.0.1" || url.hostname === "localhost" || url.hostname === "[::1]";
    if (url.username !== "" || url.password !== "") return DEFAULT_ORIGIN;
    if (url.protocol === "https:" || (url.protocol === "http:" && loopback)) return url.origin;
  } catch {
    // not a URL
  }
  return DEFAULT_ORIGIN;
}

/** One line in the plugin's log (a host half's console goes there). Never a webhook's key or body. */
function log(level: "info" | "warn" | "error", message: string): void {
  console[level](`forwarder: ${message}`);
}

export async function start(api: HostApi): Promise<void> {
  if (client) return;
  // This computer's keys are served only to MOSS's own plugin process; elsewhere there is nothing to open webhooks with.
  if (api.keys === undefined) throw new Error("the forwarder needs this environment's own keys, which only MOSS's own plugins get");
  const origin = originFrom(await api.settings.get<string>("origin"));
  let ingressRef: WebhookIngress | null = null;
  client = new ForwarderClient({
    origin,
    fetch: (url, init) => api.net.fetch(url, init, { auth: "waifucave" }),
    keys: coreKeys(api.keys, KEY_NAME),
    deviceName: api.plugin.computer,
    onDelivery: (delivery) => ingressRef?.accept(delivery),
    log,
  });
  ingressRef = new WebhookIngress(client);
  current = ingressRef;
  await client.start();
}

export async function stop(): Promise<void> {
  const running = client;
  client = null;
  current = null;
  await running?.stop();
}

function live(): WebhookIngress {
  if (!current) throw new Error("the forwarder is not running on this environment");
  return current;
}

/** The `webhook.ingress` handler: what the webhook trigger calls (see src/ingress.ts for each call). */
export const ingress = {
  register: (args: Parameters<WebhookIngress["register"]>[0]) => live().register(args),
  unregister: (args: Parameters<WebhookIngress["unregister"]>[0]) => live().unregister(args),
  list: () => live().list(),
  next: (args?: Parameters<WebhookIngress["next"]>[0]) => live().next(args),
  ack: (args: Parameters<WebhookIngress["ack"]>[0]) => live().ack(args),
  drop: (args: Parameters<WebhookIngress["drop"]>[0]) => live().drop(args),
};
