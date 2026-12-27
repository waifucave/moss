import { kitText } from "@waifucave/moss-plugin-sdk/ui";
// Puts the editor on the page. The editor is a Vite build (module scripts and stylesheets, which the host half read from its
// `index.html`) in this plugin's own folder (it comes with MOSS). It reads `window.mochiDesktop` as it boots, so the object must be on its window
// first: the editor gets a window of its own, a frame with no address, the object is put on that window, and only then are
// its stylesheets added (links under the build's `base`) and its scripts run in that frame as module scripts of the plugin's own
// origin (`scriptInFrame`, one after another, in the order the page lists them).

/** The window of the frame, as far as this needs it. */
export interface FrameWindow {
  mochiDesktop?: unknown;
  /** Says that the editor is in a panel, and gives it MOSS's drawings: it lays itself out for that before anything shows. */
  mochiPanel?: unknown;
  mochi?: unknown;
}

/** What `bootEditor` needs from the page, so a test can stand in for the browser. */
export interface FrameHost {
  /** A frame with no address in `parent`, with its window, the frame element itself (what a script is added to) and a
   *  way to add to its document. */
  create(parent: unknown): { window: FrameWindow; frame: unknown; add(tag: "link" | "div", attrs: Record<string, string>): void; remove(): void };
}

export interface BootedEditor {
  window: FrameWindow;
  /** The editor's `window.mochi`, once it has booted. */
  mochi(): unknown;
  stop(): void;
}

/** What the host half read of the editor's page: where its files are served (the build's `base`, in the plugin's own folder) and the files it loads. */
export interface EditorEntry { base: string; scripts: string[]; styles: string[] }

/** Runs one module script of the editor's build in the editor's frame (`scriptInFrame` in the page). */
export type ImportScript = (path: string, frame: unknown) => Promise<unknown>;

/** Sets `desktop` (and what the panel layout asks of its host, `panel`) on the editor's window, then loads the editor into it. A script that fails to load removes the frame and
 *  says so plainly. */
export async function bootEditor(host: FrameHost, parent: unknown, desktop: unknown, entry: EditorEntry, importScript: ImportScript, panel?: (frame: unknown) => unknown): Promise<BootedEditor> {
  if (entry.scripts.length === 0) throw new Error("The editor's page has no script to load.");
  const frame = host.create(parent);
  frame.window.mochiDesktop = desktop;
  if (panel !== undefined) frame.window.mochiPanel = panel(frame.frame);
  const base = entry.base.endsWith("/") ? entry.base : `${entry.base}/`;
  frame.add("div", { id: "app" });
  for (const href of entry.styles) frame.add("link", { rel: "stylesheet", href: `${base}${href}` });
  try {
    for (const path of entry.scripts) await importScript(path, frame.frame);
  } catch (err) {
    frame.remove();
    throw new Error(`The editor could not be loaded: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { window: frame.window, mochi: () => frame.window.mochi, stop: () => frame.remove() };
}

/** The browser's frame host: an `iframe` with no `src` in the page's document. */
export function domFrameHost(doc: Document = document): FrameHost {
  return {
    create(parent) {
      const iframe = doc.createElement("iframe");
      iframe.setAttribute("aria-label", kitText("moss.kit.editor.nameLabel"));
      iframe.style.cssText = "border:0;width:100%;height:100%;display:block";
      (parent as HTMLElement).append(iframe);
      const win = iframe.contentWindow as (Window & FrameWindow) | null;
      const inner = iframe.contentDocument;
      if (win === null || inner === null) throw new Error("The editor's frame could not be made.");
      inner.documentElement.style.cssText = "height:100%";
      inner.body.style.cssText = "margin:0;height:100%";
      return {
        window: win,
        frame: iframe,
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

/** Adds `<script type="module" src>` to the frame's document and waits for it to load: the editor's own script, from the plugin's own
 *  folder (`/_p/…`, a script source the layer's policy allows), run in the frame's window. */
export function scriptInFrame(url: string, frame: unknown): Promise<void> {
  const iframe = frame as HTMLIFrameElement;
  const doc = iframe.contentDocument;
  if (doc === null) return Promise.reject(new Error("The editor's frame has no document."));
  return new Promise<void>((resolve, reject) => {
    const script = doc.createElement("script");
    script.type = "module";
    script.addEventListener("load", () => resolve(), { once: true });
    script.addEventListener("error", () => reject(new Error(`${url} didn't load`)), { once: true });
    script.src = url;
    doc.body.append(script);
  });
}
