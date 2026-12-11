// Puts the editor on the page. The editor is a Vite build (one module script and its stylesheets, which the host half read
// from its `index.html`) served from this plugin's own layer (the editor download's `base`, under `/_x/`). It reads `window.mochiDesktop` as it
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
}

export interface BootedEditor {
  window: FrameWindow;
  /** The editor's `window.mochi`, once it has booted. */
  mochi(): unknown;
  stop(): void;
}

/** What the host half read of the editor's page: where its files are served (the download's `base`) and the files it loads. */
export interface EditorEntry { base: string; scripts: string[]; styles: string[] }

/** Sets `desktop` on the editor's window, then loads the editor into it. */
export async function bootEditor(host: FrameHost, parent: unknown, desktop: unknown, entry: EditorEntry): Promise<BootedEditor> {
  if (entry.scripts.length === 0) throw new Error("The editor's page has no script to load.");
  const frame = host.create(parent);
  frame.window.mochiDesktop = desktop;
  const base = entry.base.endsWith("/") ? entry.base : `${entry.base}/`;
  frame.add("div", { id: "app" });
  for (const href of entry.styles) frame.add("link", { rel: "stylesheet", href: `${base}${href}` });
  for (const src of entry.scripts) frame.add("script", { type: "module", src: `${base}${src}` });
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
  };
}
