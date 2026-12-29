// net.page is one local read. No session, browser controls, tab id, cookies or headers go to the plugin.
import type { PublicPage } from "@waifucave/moss-plugin-sdk";
import { afterRunning, type WaitClock } from "../clock/running-time";
import { asciiDomain, normalizeDangerousDomain, SHIPPED_DANGEROUS_DOMAINS } from "../agent/dangerous-domains";
import { ContractError } from "../contracts/common";
import { onBattery } from "../local-model/moment";
import { publicUrlRefusal } from "../runtime-sdk/model-plugins/public-fetch";
import { partitionFor } from "./policy";
import type { AppTabEvent, TabOwner } from "./contract";
import type { AppTabPort } from "./service";

export const PUBLIC_PAGE_MS = 20_000;

// Run in a world of the reader's own. Wait for two seconds of stable text after parsing, then
// keep the structure (especially headings) for the same HTML reader as a plain fetch.
const readExpression = (signed: boolean) => `new Promise(resolve => {
  let length = -1, since = 0;
  const sample = () => {
    const body = document.body, now = performance.now();
    const n = body && document.readyState !== "loading" ? body.innerText.trim().length : 0;
    if (n !== length) { length = n; since = now; }
    if (!body || now - since < 2000) return setTimeout(sample, 250);
    const signed = ${signed};
    if (signed && [...body.querySelectorAll('input[type="password"]')].some(el => el.checkVisibility() && el.autocomplete !== "new-password")) {
      return resolve({ url: location.origin + location.pathname, html: "", status: 401 });
    }
    if (!n) return setTimeout(sample, 250);
    const copy = body.cloneNode(true), nodes = body.querySelectorAll("*"), copied = copy.querySelectorAll("*");
    for (let i = 0; i < nodes.length; i++) {
      const style = getComputedStyle(nodes[i]);
      if (style.display === "none" || style.visibility === "hidden" || nodes[i].matches("script,style,noscript,template")) copied[i].remove();
    }
    if (signed) {
      // Only text and structure. Form values, comments, links and hidden metadata stay in the tab.
      for (const el of copy.querySelectorAll("input,textarea,select,iframe,object,embed,svg")) el.remove();
      for (const el of [copy, ...copy.querySelectorAll("*")]) for (const key of el.getAttributeNames()) el.removeAttribute(key);
      const comments = document.createTreeWalker(copy, NodeFilter.SHOW_COMMENT), hidden = [];
      while (comments.nextNode()) hidden.push(comments.currentNode);
      for (const node of hidden) node.remove();
    }
    resolve({ url: signed ? location.origin + location.pathname : location.href, html: copy.outerHTML.slice(0, 1000000),
      status: performance.getEntriesByType("navigation")[0]?.responseStatus || 200 });
  };
  sample();
})`;

interface PageOptions {
  clock?: WaitClock;
  app(): AppTabPort | undefined;
  newId(): string;
  /** What a program that runs pages is told before one opens there (the network settings). */
  before?(app: AppTabPort): Promise<void>;
  battery?(): Promise<boolean>;
  limitMs?: number;
}

/** Separate from the session tabs, which can be listed, shown and reopened after a crash. */
export class PublicPages {
  private turn: Promise<void> = Promise.resolve();
  private current?: { id: string; event(e: AppTabEvent): void; stop(): void };
  private stopped = false;

  constructor(private readonly opts: PageOptions) {}

  read(plugin: string, url: string, added: () => readonly string[], bot?: string): Promise<PublicPage> {
    const work = this.turn.then(async () => {
      const entries = added();
      const why = publicUrlRefusal(url, entries);
      if (why) throw new ContractError("refused", why);
      const app = this.opts.app();
      if (!app || this.stopped) return "unavailable" as const;
      if (await (this.opts.battery ?? onBattery)()) return "battery" as const;
      if (!await (this.opts.before?.(app) ?? Promise.resolve()).then(() => true, () => false) || this.stopped) return "unavailable" as const;
      const blocked = [...SHIPPED_DANGEROUS_DOMAINS, ...entries].map((e) => asciiDomain(normalizeDangerousDomain(e))).filter(Boolean);
      return this.one(app, bot ? { kind: "bot", bot } : { kind: "plugin", plugin }, url, blocked);
    });
    this.turn = work.then(() => {}, () => {});
    return work;
  }

  report(e: AppTabEvent): boolean {
    if (!this.current || this.current.id !== (e.kind === "changed" ? e.tab.id : e.id)) return false;
    this.current.event(e);
    return true;
  }

  dispose(): void { this.stopped = true; this.current?.stop(); }

  private async one(app: AppTabPort, owner: TabOwner, url: string, blocked: string[]): Promise<PublicPage> {
    const id = this.opts.newId();
    const { promise: end, reject } = Promise.withResolvers<never>();
    const stop = () => reject(new ContractError("failed", "the page closed before it could be read"));
    const cancelTimeout = afterRunning(this.opts.limitMs ?? PUBLIC_PAGE_MS, () => reject(new ContractError("timeout", "the page's text didn't settle before it could be read")), this.opts.clock);
    const close = () => app.command(id, { kind: "close" }).catch(() => {});
    const cdp = (method: string, params: Record<string, unknown> = {}) => Promise.race([end, app.command(id, { kind: "cdp", method, params })]);
    const loaded = Promise.withResolvers<void>();
    let response: { status: number; retryAfter?: string } | undefined, frame: string | undefined;
    this.current = {
      id, stop, event: (e) => {
        if (e.kind === "closed") return stop();
        if (e.kind !== "cdp") return;
        if (e.method === "Page.frameNavigated") {
          const main = (e.params as { frame: { id: string; url: string } }).frame;
          if (main.id === frame && main.url !== "about:blank") loaded.resolve();
          return;
        }
        if (e.method !== "Network.responseReceived") return;
        const p = e.params as { frameId: string; type: string; response: { status: number; headers: Record<string, string> } };
        if (p.type !== "Document" || p.frameId !== frame) return;
        const retry = Object.entries(p.response.headers).find(([k]) => k.toLowerCase() === "retry-after")?.[1];
        response = { status: p.response.status, ...(retry ? { retryAfter: retry.slice(0, 100) } : {}) };
      },
    };
    try {
      const signed = owner.kind === "bot";
      const partition = signed ? partitionFor(owner) : `page-${id}`;
      const opening = app.open({ id, owner, place: "headless", publicPage: blocked });
      // Starting a browser can outlast the deadline. Such a tab is still blank and must close when it arrives.
      void opening.then(() => { if (this.current?.id !== id) void close(); }, () => {});
      const tab = await Promise.race([end, opening.catch(() => undefined)]);
      // An older host may have understood only the ordinary open. Never navigate that tab.
      if (tab?.partition !== partition) return "unavailable";
      frame = (await cdp("Page.getFrameTree") as { frameTree: { frame: { id: string } } }).frameTree.frame.id;
      await cdp("Network.enable");
      const nav = await cdp("Page.navigate", { url }) as { frameId: string; errorText?: string };
      if (nav.errorText) throw new ContractError("failed", "the page couldn't be reached");
      // Page.navigate can answer before the old blank document's world has been replaced.
      await Promise.race([end, loaded.promise]);
      if (response && response.status >= 400) return { url, html: "", ...response };
      const world = await cdp("Page.createIsolatedWorld", { frameId: nav.frameId, worldName: "public-page" }) as { executionContextId: number };
      const read = await cdp("Runtime.evaluate", { expression: readExpression(signed), contextId: world.executionContextId, returnByValue: true, awaitPromise: true }) as { result?: { value?: Exclude<PublicPage, string> } };
      const value = read.result?.value;
      if (!value || publicUrlRefusal(value.url, blocked) || typeof value.html !== "string") throw new ContractError("failed", "the page gave no text");
      return { url: value.url, html: value.html, ...response, status: value.status === 401 ? 401 : response?.status ?? value.status };
    } finally {
      delete this.current;
      try { await Promise.race([close(), end.catch(() => {})]); } finally { cancelTimeout(); }
    }
  }
}
