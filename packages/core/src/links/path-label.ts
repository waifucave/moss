// What a link's path is called in the log (and, when the apps are told, there): a Tailscale address is "tailscale", never "lan" or "direct", even
// though the link sidecar's own label for it is one of those. Only the label: which path a link prefers is the sidecar's and unchanged.
import type { PathInfo } from "./wire";

export type PathLabel = "lan" | "direct" | "relay" | "tailscale";

/** The host part of a sidecar address (`ip:port`, or `[v6]:port`). */
function hostOf(addr: string): string {
  if (addr.startsWith("[")) return addr.slice(1, addr.indexOf("]") === -1 ? undefined : addr.indexOf("]"));
  const colon = addr.lastIndexOf(":");
  return colon === -1 || addr.indexOf(":") !== colon ? addr : addr.slice(0, colon);
}

/** Whether an address is one Tailscale hands out: 100.64.0.0/10 (v4) or fd7a:115c:a1e0::/48 (v6). */
export function isTailscaleAddress(addr: string): boolean {
  const host = hostOf(addr).toLowerCase();
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const a = Number(v4[1]), b = Number(v4[2]);
    return a === 100 && b >= 64 && b <= 127;
  }
  return host.startsWith("fd7a:115c:a1e0:");
}

/** The log's name for a path: the sidecar's kind, except a direct address that is Tailscale's. */
export function pathLabel(p: Pick<PathInfo, "kind" | "addr">): PathLabel {
  if (p.kind === "relay") return "relay";
  if (p.addr !== undefined && isTailscaleAddress(p.addr)) return "tailscale";
  return p.kind;
}

/** The path the apps are told (`LinkView.path`, an enum of lan, direct and relay that older apps parse strictly): a Tailscale address is never "lan",
 *  so Settings doesn't claim the same network when it isn't one; the sidecar's kind otherwise. */
export function viewPath(p: Pick<PathInfo, "kind" | "addr">): "lan" | "direct" | "relay" {
  if (p.kind === "lan" && p.addr !== undefined && isTailscaleAddress(p.addr)) return "direct";
  return p.kind;
}
