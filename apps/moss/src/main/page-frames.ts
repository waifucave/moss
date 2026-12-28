// The documents of connectors' pages (MCP Apps) MOSS's window shows (`window/conversation/McpPage.tsx`). Each open page has an address of its own,
// `moss-page://<id>/`, served with the policy the engine built from what its server declared; its frame is sandboxed there with no origin, so the
// window's own policy, storage and bridge aren't its. (A document written into the frame would take the window's policy on and run no script.)
// The window's session lets a page's frame reach the hosts that page declared, and nothing else off MOSS's own schemes.
import { randomBytes } from "node:crypto";
import { appAllowedOrigins, appRequestAllowed, pageHeaders } from "../../../desktop/src/main/ui/app-page";

export const PAGE_SCHEME = "moss-page";
/** Pages open at once; the oldest goes, and opens again when it is scrolled to. */
export const PAGE_FRAMES_MAX = 64;

/** A frame as Electron has it: where it is, and what it is in. */
export interface FrameLike { url: string; parent: FrameLike | null }
interface Kept { html: string; csp: string; origins: readonly string[] }

export class PageFrames {
  private readonly pages = new Map<string, Kept>();

  /** Keeps a page; the address its frame loads. */
  add(page: { html: string; csp: string }): string {
    const id = randomBytes(12).toString("hex");
    this.pages.set(id, { html: page.html, csp: page.csp, origins: appAllowedOrigins(page.csp) });
    while (this.pages.size > PAGE_FRAMES_MAX) this.pages.delete(this.pages.keys().next().value!);
    return `${PAGE_SCHEME}://${id}/`;
  }

  drop(src: string): void { const id = idOf(src); if (id !== undefined) this.pages.delete(id); }
  /** The address is an open page's own document. */
  has(url: string): boolean { const id = idOf(url); return id !== undefined && this.pages.has(id); }

  serve(url: string): Response {
    const id = idOf(url), page = id === undefined ? undefined : this.pages.get(id);
    if (page === undefined) return new Response("not found", { status: 404 });
    return new Response(page.html, { headers: { ...pageHeaders(`${page.csp}; frame-ancestors moss-app:`), "Cross-Origin-Embedder-Policy": "credentialless", "Cross-Origin-Resource-Policy": "cross-origin" } });
  }

  /** A request off MOSS's own schemes: only from a page's frame, or one inside it, to a host that page declared. */
  allows(url: string, from: FrameLike | null | undefined): boolean {
    for (let f = from ?? null; f !== null; f = f.parent) {
      const id = idOf(f.url), page = id === undefined ? undefined : this.pages.get(id);
      if (page !== undefined) return appRequestAllowed(url, page.origins);
    }
    return false;
  }
}

function idOf(url: string): string | undefined {
  try { const u = new URL(url); return u.protocol === `${PAGE_SCHEME}:` && u.pathname === "/" && u.search === "" ? u.host : undefined; } catch { return undefined; }
}
