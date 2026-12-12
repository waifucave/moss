// Office Open XML packages for the save guard's tests: a zip (stored or deflated entries) holding a main part and the
// parts that hang off it by relationships, each with the relationship type and content type that reach it.
export type Bytes = Uint8Array;

const enc = new TextEncoder();
const NS = "http://schemas.openxmlformats.org";
const STRICT = "http://purl.oclc.org/ooxml";

const MAIN = {
  docx: { part: "word/document.xml", ct: "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml" },
  xlsx: { part: "xl/workbook.xml", ct: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml" },
  pptx: { part: "ppt/presentation.xml", ct: "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml" },
} as const;

export interface Part {
  /** The part's name in the zip. */
  path: string;
  /** The last word of the relationship type that reaches it (or a full type URL). */
  rel: string;
  ct: string;
  data: string | Bytes;
  /** The part whose relationships point at it (default: the main part). */
  from?: string;
}

export interface Pkg {
  format: "docx" | "xlsx" | "pptx";
  parts?: Part[];
  /** The main part's text. */
  main?: string;
  /** Parts with no relationship pointing at them. */
  loose?: { path: string; data: string | Bytes }[];
  strict?: boolean;
  /** Deflate these entries (all, when true); the rest are stored. */
  deflate?: boolean;
  /** Extra relationships from the root (a thumbnail, say). */
  root?: Part[];
  /** Raw text put at the end of the root's relationships, as written (a tag with no end, a value that isn't a number). */
  rootTail?: string;
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;");

const relFor = (word: string, strict: boolean) => (word.includes("/") ? word : `${strict ? STRICT : NS}/officeDocument/2006/relationships/${word}`);

export async function makePackage(p: Pkg): Promise<Bytes> {
  const main = MAIN[p.format];
  const strict = p.strict === true;
  const parts = p.parts ?? [];
  const files = new Map<string, string | Bytes>();
  const overrides = [[main.part, main.ct]] as [string, string][];
  const bySource = new Map<string, string[]>();
  const link = (source: string, id: number, rel: string, target: string) => {
    const list = bySource.get(source) ?? [];
    list.push(`<Relationship Id="rId${id}" Type="${attr(rel)}" Target="${attr(target)}"/>`);
    bySource.set(source, list);
  };
  link("", 1, relFor("officeDocument", strict), main.part);
  let id = 2;
  for (const r of p.root ?? []) {
    link("", id++, relFor(r.rel, strict), r.path);
    files.set(r.path, r.data);
    overrides.push([r.path, r.ct]);
  }
  for (const part of parts) {
    const source = part.from ?? main.part;
    const dir = source.includes("/") ? source.slice(0, source.lastIndexOf("/") + 1) : "";
    // The target as a path relative to the source part's folder ("../media/a.png" for a sibling folder).
    const from = dir.split("/").filter(Boolean);
    const to = part.path.split("/");
    let i = 0;
    while (i < from.length && i < to.length - 1 && from[i] === to[i]) i++;
    const target = [...from.slice(i).map(() => ".."), ...to.slice(i)].join("/");
    link(source, id++, relFor(part.rel, strict), target);
    files.set(part.path, part.data);
    overrides.push([part.path, part.ct]);
  }
  files.set(main.part, p.main ?? `<?xml version="1.0"?><doc/>`);
  for (const l of p.loose ?? []) files.set(l.path, l.data);
  const types = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="${NS}/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${overrides.map(([n, c]) => `<Override PartName="/${n}" ContentType="${attr(c)}"/>`).join("")}</Types>`;
  files.set("[Content_Types].xml", types);
  for (const [source, rels] of bySource) {
    const name = source === "" ? "_rels/.rels" : `${source.slice(0, source.lastIndexOf("/") + 1)}_rels/${source.slice(source.lastIndexOf("/") + 1)}.rels`;
    files.set(name, `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="${NS}/package/2006/relationships">${rels.join("")}${source === "" ? p.rootTail ?? "" : ""}</Relationships>`);
  }
  return zip(files, p.deflate === true);
}

const crc = (b: Bytes): number => Bun.hash.crc32(b) >>> 0;

async function deflateRaw(b: Bytes): Promise<Bytes> {
  const out = await new Response(new Blob([b as unknown as BlobPart]).stream().pipeThrough(new CompressionStream("deflate-raw"))).arrayBuffer();
  return new Uint8Array(out);
}

/** A zip of the entries (deflated when `deflate`). */
export async function zip(files: Map<string, string | Bytes>, deflate: boolean): Promise<Bytes> {
  const locals: Bytes[] = [];
  const centrals: Bytes[] = [];
  let at = 0;
  for (const [name, raw] of files) {
    const data = typeof raw === "string" ? enc.encode(raw) : raw;
    const packed = deflate ? await deflateRaw(data) : data;
    const method = deflate ? 8 : 0;
    const nameBytes = enc.encode(name);
    const local = new Uint8Array(30 + nameBytes.length + packed.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true); lv.setUint16(4, 20, true); lv.setUint16(8, method, true);
    lv.setUint32(14, crc(data), true); lv.setUint32(18, packed.length, true); lv.setUint32(22, data.length, true); lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30); local.set(packed, 30 + nameBytes.length);
    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true); cv.setUint16(4, 20, true); cv.setUint16(6, 20, true); cv.setUint16(10, method, true);
    cv.setUint32(16, crc(data), true); cv.setUint32(20, packed.length, true); cv.setUint32(24, data.length, true); cv.setUint16(28, nameBytes.length, true); cv.setUint32(42, at, true);
    central.set(nameBytes, 46);
    locals.push(local); centrals.push(central);
    at += local.length;
  }
  const size = centrals.reduce((n, c) => n + c.length, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true); ev.setUint16(8, centrals.length, true); ev.setUint16(10, centrals.length, true); ev.setUint32(12, size, true); ev.setUint32(16, at, true);
  const out = new Uint8Array(at + size + 22);
  let o = 0;
  for (const part of [...locals, ...centrals, end]) { out.set(part, o); o += part.length; }
  return out;
}

/** n bytes that are the same whatever `seed` is not: distinct per seed. */
export const noise = (seed: number, n = 64): Bytes => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed * 17 + (i >> 3) * seed) & 255);

export const CT = {
  png: "image/png",
  xml: "application/xml",
  comments: "application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml",
  model: "model/gltf.binary",
  slicer: "application/vnd.ms-excel.slicer+xml",
  slide: "application/vnd.openxmlformats-officedocument.presentationml.slide+xml",
  chart: "application/vnd.openxmlformats-officedocument.drawingml.chart+xml",
  ole: "application/vnd.openxmlformats-officedocument.oleObject",
  thumb: "image/jpeg",
} as const;
