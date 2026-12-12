// What a web build's index.html names: the script and link tags, the files its text mentions, and from them the hashed
// glue module and its wasm. Used by the host half (the download's own read of index.html) and by the acceptance step
// (the same page read off the runner's disk, to check the host's answer).

export interface IndexNames {
  /** The <script> and <link> tags, whitespace squeezed, each cut. */
  tags: string[];
  /** The .js, .mjs and .wasm files the page's text mentions (a leading ./ or / dropped), in order of first mention. */
  files: string[];
  /** The ids of the page's <canvas> elements, and whether any says it is for a page host. */
  canvases?: string[];
  glue?: string;
  wasm?: string;
}

const FILE = /["'(=\s]((?:\.{0,2}\/)?[A-Za-z0-9_./-]*?[A-Za-z0-9_-]+\.(?:m?js|wasm))(?=["')\s>?#])/g;

export function parseIndex(html: string): IndexNames {
  const tags = [...html.matchAll(/<(?:script|link)\b[^>]*>/gi)].map((m) => m[0].replace(/\s+/g, " ").slice(0, 240)).slice(0, 24);
  const seen = new Set<string>();
  for (const m of html.matchAll(FILE)) seen.add(m[1]!.replace(/^(?:\.{0,2}\/)+/, ""));
  const files = [...seen].slice(0, 60);
  const wasm = files.find((f) => /_bg\.wasm$/.test(f) && !/worker/i.test(f)) ?? files.find((f) => /\.wasm$/.test(f) && !/worker/i.test(f));
  const stem = wasm?.replace(/_bg\.wasm$/, "").replace(/\.wasm$/, "");
  const glue = (stem !== undefined ? files.find((f) => f === `${stem}.js` || f === `${stem}.mjs`) : undefined)
    ?? files.find((f) => /-[0-9a-f]{8,}\.m?js$/.test(f) && !/worker|loader/i.test(f));
  const canvases = [...html.matchAll(/<canvas\b[^>]*>/gi)].map((m) => `${/\bid=["']([^"']+)/i.exec(m[0])?.[1] ?? "(no id)"}${/data-host/i.test(m[0]) ? "[data-host]" : ""}`).slice(0, 8);
  return { tags, files, ...(canvases.length > 0 ? { canvases } : {}), ...(glue !== undefined ? { glue } : {}), ...(wasm !== undefined ? { wasm } : {}) };
}
