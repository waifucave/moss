// The gallery's static page has no `/_t/` route and cannot draw a mask image from a file: build.ts writes every bundled plugin's panel icon
// as a data address (`plugin-icons.js`, keyed `<plugin id>/<path>`), and the bar draws an icon from there.
import { setOwnIconResolver } from "../client/own-bar";

/** `/_t/<plugin id, encoded>/<path, encoded>` as the key build.ts wrote it. */
export function iconKey(url: string): string | undefined {
  const m = /^\/_t\/([^/]+)\/(.+)$/.exec(url);
  if (m === null) return undefined;
  try {
    return `${decodeURIComponent(m[1]!)}/${m[2]!.split("/").map(decodeURIComponent).join("/")}`;
  } catch {
    return undefined;
  }
}

export function installOwnIcons(): void {
  const table = (globalThis as { __mossPluginIcons?: Record<string, string> }).__mossPluginIcons ?? {};
  setOwnIconResolver((url) => {
    const key = iconKey(url);
    return key !== undefined && table[key] !== undefined ? table[key]! : url;
  });
}
