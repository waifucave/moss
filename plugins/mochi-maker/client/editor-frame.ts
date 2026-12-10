// Puts the editor on the page. The editor is a Vite build (one `index.html`, one module script, its stylesheets) served
// from this plugin's own layer (the editor download's `/_x/mochi-maker/editor/`). It reads `window.mochiDesktop` as it
// boots, so the object must be on its window first: the editor gets a window of its own, a frame with no address, the
// object is put on that window, and only then are the editor's stylesheet and script added, with their absolute addresses.
// The page's own policy covers the frame (it has no address of its own), so the editor runs under the page's rules.

/** The window of the frame, as far as this needs it. */
export interface FrameWindow {
  mochiDesktop?: unknown;
  mochi?: unknown;
}

/** What `bootEditor` needs from the page, so a test can stand in for the browser. */
export interface FrameHost {
  /** A frame with no address in `parent`, with its window and a way to add to its document. */
  create(parent: unknown): { window: FrameWindow; add(tag: "link" | "script" | "div", attrs: Record<string, string>): void; remove(): void };
  fetchText(url: string): Promise<string>;
}

export interface EditorAssets { styles: string[]; scripts: string[] }

/** The stylesheets and module scripts a Vite `index.html` names, as absolute paths under `base`. */
export function editorAssets(html: string, base: string): EditorAssets {
  const at = (href: string): string => {
    const u = new URL(href, `https://layer.invalid${base}`);
    return `${u.pathname}${u.search}`;
  };
  const styles: string[] = [];
  const scripts: string[] = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (/rel\s*=\s*["']stylesheet["']/i.test(tag)) {
      const href = /href\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
      if (href !== undefined) styles.push(at(href));
    }
  }
  for (const m of html.matchAll(/<script\b[^>]*>/gi)) {
    const tag = m[0];
    if (/type\s*=\s*["']module["']/i.test(tag)) {
      const src = /src\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1];
      if (src !== undefined) scripts.push(at(src));
    }
  }
  return { styles, scripts };
}

export const EDITOR_BASE = "/_x/mochi-maker/editor/";

export interface BootedEditor {
  window: FrameWindow;
  /** The editor's `window.mochi`, once it has booted. */
  mochi(): unknown;
  stop(): void;
}

/** Sets `desktop` on the editor's window, then loads the editor into it. */
export async function bootEditor(host: FrameHost, parent: unknown, desktop: unknown, base: string = EDITOR_BASE): Promise<BootedEditor> {
  const frame = host.create(parent);
  frame.window.mochiDesktop = desktop;
  const assets = editorAssets(await host.fetchText(`${base}index.html`), base);
  if (assets.scripts.length === 0) {
    frame.remove();
    throw new Error("The editor's page has no script to load.");
  }
  frame.add("div", { id: "app" });
  for (const href of assets.styles) frame.add("link", { rel: "stylesheet", href });
  for (const src of assets.scripts) frame.add("script", { type: "module", src });
  return { window: frame.window, mochi: () => frame.window.mochi, stop: () => frame.remove() };
}

/** The browser's frame host: an `iframe` with no `src` in the page's document. */
export function domFrameHost(doc: Document = document): FrameHost {
  return {
    create(parent) {
      const iframe = doc.createElement("iframe");
      iframe.style.cssText = "border:0;width:100%;height:100%;display:block";
      (parent as HTMLElement).append(iframe);
      const win = iframe.contentWindow as (Window & FrameWindow) | null;
      const inner = iframe.contentDocument;
      if (win === null || inner === null) throw new Error("The editor's frame could not be made.");
      inner.documentElement.style.cssText = "height:100%";
      inner.body.style.cssText = "margin:0;height:100%";
      return {
        window: win,
        add(tag, attrs) {
          const el = inner.createElement(tag);
          for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
          inner.body.append(el);
        },
        remove: () => iframe.remove(),
      };
    },
    async fetchText(url) {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`The editor's page (${url}) answered ${r.status}.`);
      return r.text();
    },
  };
}
