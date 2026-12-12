// What the effectcraft probe keeps of the outside-MOSS pass the other probes have: Chrome's place on the runner and the photograph summary.
// (EffectCraft's run starts inside MOSS; no outside pass is run for it.)
import { existsSync } from "node:fs";
import { distinctColours, readPng } from "./ui-steps";



/** Chrome's own binary on the runner: an environment override, else the usual places. */
export function findChrome(platform: string, exists: (p: string) => boolean = existsSync, env: Record<string, string | undefined> = process.env): { path?: string; tried: string[] } {
  const tried: string[] = [];
  const cands = [env.CHROME_BIN, ...(platform === "darwin"
    ? ["/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Chromium.app/Contents/MacOS/Chromium"]
    : platform === "win32"
      ? ["C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe", "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe"]
      : ["/usr/bin/google-chrome", "/usr/bin/google-chrome-stable", "/usr/bin/chromium", "/usr/bin/chromium-browser", "/snap/bin/chromium"])];
  for (const c of cands) {
    if (c === undefined || c === "") continue;
    tried.push(c);
    if (exists(c)) return { path: c, tried };
  }
  return { tried };
}

/** A photograph of the window in a few numbers: its size, its distinct colours (those covering at least 0.2% of it), and how many of its pixels differ from the last photograph. */
export function shotSummary(png: Uint8Array, prev: Uint8Array | undefined): { text: string; changed: number } {
  const now = readPng(Buffer.from(png));
  const colours = distinctColours(Buffer.from(png)).colours;
  let changed = -1;
  if (prev !== undefined) {
    const was = readPng(Buffer.from(prev));
    if (was.width === now.width && was.height === now.height) {
      changed = 0;
      for (let y = 0; y < now.height; y++) {
        const a = now.rows[y]!, b = was.rows[y]!;
        for (let x = 0; x < now.width; x++) {
          const o = x * now.bpp;
          if (a[o] !== b[o] || a[o + 1] !== b[o + 1] || a[o + 2] !== b[o + 2]) changed++;
        }
      }
    }
  }
  return { text: `${now.width}x${now.height} colours=${colours} changed_since_last=${changed < 0 ? "no earlier photograph" : changed}`, changed };
}

