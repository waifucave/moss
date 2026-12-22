type GlueLoader = (glueFile: string) => Promise<{ default(o: { module_or_path: string }): Promise<unknown> }>;
interface EditorFiles { glue: string; wasm: string }

/** Where MOSS's own build of an editor is served from: the plugin's own files (`/_p/<plugin id>/<folder>/`). */
export function bundledBase(pluginId: string, folder: string): string {
  return `/_p/${encodeURIComponent(pluginId)}/${folder.split("/").map(encodeURIComponent).join("/")}/`;
}

/** What `moss-editor.json` of a bundled build says (scripts/craft/stage-web.ts). */
export interface BundledManifest { editor: string; version: string; glue: string; wasm: string; boot: string }

/** A bundled build found: where it is, its files and the loader of its glue. */
export interface Bundled { base: string; files: EditorFiles; load: GlueLoader; version: string }

const SAFE_FILE = /^[A-Za-z0-9][A-Za-z0-9._-]*\.(js|wasm)$/;

/** MOSS's build of `app` in the plugin's folder, or undefined when this MOSS doesn't ship it (no `moss-editor.json`
 *  there, or one that names files out of the folder). The glue is loaded by MOSS's boot module (a module script of the
 *  plugin's own origin: a built client can't import a module by a computed name), which leaves it on
 *  `globalThis.__mossCraftGlue[<app id>]`. */
export async function findBundled(app: { id: string; title: string; bundled?: string }, pluginId: string, o: { fetch?: typeof fetch; doc?: Document } = {}): Promise<Bundled | undefined> {
  if (app.bundled === undefined) return undefined;
  const base = bundledBase(pluginId, app.bundled);
  let m: BundledManifest;
  try {
    const r = await (o.fetch ?? fetch)(`${base}moss-editor.json`);
    if (!r.ok) return undefined;
    m = (await r.json()) as BundledManifest;
  } catch {
    return undefined;
  }
  if (m?.editor !== app.id || ![m.glue, m.wasm, m.boot].every((f) => typeof f === "string" && SAFE_FILE.test(f))) return undefined;
  const doc = o.doc ?? document;
  const load: GlueLoader = async () => {
    const had = (globalThis as { __mossCraftGlue?: Record<string, unknown> }).__mossCraftGlue?.[app.id];
    if (had === undefined) {
      await new Promise<void>((resolve, reject) => {
        const script = doc.createElement("script");
        script.type = "module";
        script.addEventListener("load", () => resolve(), { once: true });
        script.addEventListener("error", () => reject(new Error(`${app.title}'s editor (${m.boot}) didn't load`)), { once: true });
        script.src = `${base}${m.boot}`;
        (doc.head ?? doc.documentElement).appendChild(script);
      });
    }
    const glue = (globalThis as { __mossCraftGlue?: Record<string, unknown> }).__mossCraftGlue?.[app.id] as Awaited<ReturnType<GlueLoader>> | undefined;
    if (typeof glue?.default !== "function") throw new Error(`${app.title}'s editor loaded without its start function`);
    return glue;
  };
  return { base, files: { glue: m.glue, wasm: m.wasm }, load, version: m.version };
}
