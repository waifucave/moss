// What a save may not lose, pure: no file, no channel. The editors (WordCraft, GridCraft, DeckCraft) read a document
// into their own model and write it back out, and what their model has no place for is gone from the file they write.
// So before a document is written over the person's file, the package the editor produced is compared with the one that
// was handed to it:
//   - `buildManifest(bytes)`   reads a package's zip directory and its relationships, and keeps what it holds that is
//                              content (pictures, comments, charts, ...): a count per kind for the XML parts, a SHA-256
//                              per binary part. Only parts reachable by relationships from the package root count.
//   - `diffManifests(a, b)`    what `a` had that `b` lacks.
//   - `scanOpen(m)`            what the part diff can't see, said at open (Strict Open XML, equations in a .pptx).
// Parts are classified by their relationship type and content type, never by their name: editors rename parts. The zip
// is read here (the central directory, stored and deflated entries) with the web's DecompressionStream and SHA-256, so
// the module runs in the host half and in a panel alike and adds no dependency.

import type { Changed } from "./last-saved";
import { GONE_LINE, SAVE_REFUSED_LINE } from "./save";
export { SAVE_REFUSED_LINE };

/** The most one part may inflate to here: a part declared or found larger is not read. */
export const PART_MAX = 256 * 1024 * 1024;
/** The most an XML part read for its text may be. */
const XML_MAX = 64 * 1024 * 1024;
/** More parts than this in one package: not read. */
const PARTS_MAX = 100_000;
/** The most all the parts read from one package may inflate to, together: past it the package is only partly read. */
export const TOTAL_MAX = 1024 * 1024 * 1024;

/** What the reads of one package may cost (tests shorten them). */
export interface Limits { total?: number; part?: number }

export type OfficeFormat = "docx" | "xlsx" | "pptx";

export interface Manifest {
  /** What the package's main part is, from its content type. */
  format: OfficeFormat;
  /** Reachable XML content parts, counted per kind (a kind is the relationship type's last word). */
  counts: Record<string, number>;
  /** Reachable binary content parts: the SHA-256 of each, and the label of its kind. */
  hashes: Record<string, string>;
  /** The package is Strict Open XML (`purl.oclc.org/ooxml`). */
  strict: boolean;
  /** A slide holds an equation (`m:oMath`, `a14:m`). */
  equations: boolean;
  /** How many parts that count as content, or that say what a package reaches, couldn't be read (over the part cap,
   *  encrypted, Zip64): a save isn't compared for what they hold. */
  unread: number;
  /** The package inflates past the total budget: what is here is only part of it, and a comparison would be unsound. */
  partial: boolean;
}

export interface Missing { label: string; n: number }

export interface OpenFindings {
  /** Said at open; nothing is refused for them. */
  warnings: string[];
  /** Said at open; an in-place save is refused for each (`kinds` for the refusal's line). */
  cannotKeep: string[];
}

// -- The kinds -------------------------------------------------------------------------------------------------------

interface Rule { label: string; binary?: boolean; rels?: readonly string[]; ct?: RegExp }

/** First match wins. `rels` are the last words of the relationship types that reach a part (lower case, whatever the
 *  namespace: Transitional, Strict or Microsoft's own), `ct` its content type. */
const RULES: readonly Rule[] = [
  { label: "ink", ct: /inkml/i },
  { label: "charts", rels: ["chart", "chartex"], ct: /chartex/i },
  { label: "diagrams", rels: ["diagramdata", "diagramlayout", "diagramquickstyle", "diagramcolors", "diagramdrawing"] },
  { label: "comments", rels: ["comments", "commentsextended", "commentsids", "commentsextensible", "threadedcomment", "person", "people", "commentauthors", "authors"] },
  { label: "custom XML", rels: ["customxml", "customxmlprops"] },
  { label: "slicers", rels: ["slicer", "slicercache"] },
  { label: "timelines", rels: ["timeline", "timelinecache"] },
  { label: "pivot tables", rels: ["pivottable", "pivotcachedefinition", "pivotcacherecords"] },
  { label: "query tables", rels: ["querytable"] },
  { label: "connections", rels: ["connections"] },
  { label: "external links", rels: ["externallink"] },
  { label: "the data model", rels: ["powerpivotdata"] },
  { label: "rich data", rels: ["richvalue", "richvaluerel", "richvaluetypes", "richvaluewebimage", "richstyles", "rdarray", "rdrichvalue", "rdrichvaluestructure", "rdsupportingpropertybag", "rdsupportingpropertybagstructure", "rdrichvaluetypes"] },
  { label: "form controls", binary: true, rels: ["activexcontrolbinary"] },
  { label: "form controls", rels: ["ctrlprop", "control", "activexcontrol"] },
  { label: "notes", rels: ["notesslide"] },
  { label: "footnotes", rels: ["footnotes"] },
  { label: "endnotes", rels: ["endnotes"] },
  { label: "pictures", binary: true, rels: ["image", "hdphoto"] },
  { label: "audio", binary: true, rels: ["audio"] },
  { label: "video", binary: true, rels: ["video"] },
  { label: "embedded objects", binary: true, rels: ["oleobject", "package"] },
  { label: "3D models", binary: true, rels: ["model3d"] },
  { label: "macros", binary: true, rels: ["vbaproject", "vbaprojectsignature", "vbadata"] },
];
/** The display order of the labels. */
const ORDER = [...new Set(RULES.map((r) => r.label))];

interface Kind { key: string; label: string; binary: boolean }

/** The kind of a part reached by relationships of these types (their last words) with this content type, if it is
 *  content. A media relationship (`.../media`, the Microsoft one for audio and video) takes its kind from the content type. */
function classify(words: ReadonlySet<string>, contentType: string): Kind | undefined {
  if (words.has("media")) {
    const audio = /^audio\//i.test(contentType);
    return { key: audio ? "audio" : "video", label: audio ? "audio" : "video", binary: true };
  }
  for (const r of RULES) {
    const hit = r.rels?.find((w) => words.has(w));
    if (hit !== undefined) return { key: hit, label: r.label, binary: r.binary === true };
    if (r.ct !== undefined && r.ct.test(contentType)) return { key: r.label, label: r.label, binary: r.binary === true };
  }
  return undefined;
}

// -- A zip's directory and its entries -------------------------------------------------------------------------------

interface Entry { name: string; method: number; flags: number; size: number; packed: number; at: number }

const u16 = (v: DataView, o: number) => v.getUint16(o, true);
const u32 = (v: DataView, o: number) => v.getUint32(o, true);
const utf8 = new TextDecoder("utf-8");

/** The entries of a zip, from its central directory: undefined when the bytes aren't one (or it is encrypted-looking,
 *  Zip64 or cut). */
export function readDirectory(bytes: Uint8Array): Entry[] | undefined {
  if (bytes.length < 22) return undefined;
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let eocd = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 22 - 0xffff); i--) {
    if (u32(v, i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) return undefined;
  const count = u16(v, eocd + 10);
  const size = u32(v, eocd + 12);
  const start = u32(v, eocd + 16);
  if (count === 0xffff || size === 0xffffffff || start === 0xffffffff || count > PARTS_MAX || start + size > bytes.length) return undefined;
  const out: Entry[] = [];
  let p = start;
  for (let i = 0; i < count; i++) {
    if (p + 46 > bytes.length || u32(v, p) !== 0x02014b50) return undefined;
    const flags = u16(v, p + 8);
    const nameLen = u16(v, p + 28);
    const extra = u16(v, p + 30);
    const comment = u16(v, p + 32);
    const name = utf8.decode(bytes.subarray(p + 46, p + 46 + nameLen));
    out.push({ name, method: u16(v, p + 10), flags, packed: u32(v, p + 20), size: u32(v, p + 24), at: u32(v, p + 42) });
    p += 46 + nameLen + extra + comment;
  }
  return out;
}

/** An entry's bytes; "over" when it holds more than `max`; undefined when it can't be read (encrypted, an unknown method, cut). */
async function entryBytes(bytes: Uint8Array, e: Entry, max: number): Promise<Uint8Array | "over" | undefined> {
  if ((e.flags & 1) !== 0 || e.packed === 0xffffffff || e.size === 0xffffffff) return undefined;
  if (e.size > max) return "over";
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (e.at + 30 > bytes.length || u32(v, e.at) !== 0x04034b50) return undefined;
  const from = e.at + 30 + u16(v, e.at + 26) + u16(v, e.at + 28);
  const packed = bytes.subarray(from, from + e.packed);
  if (packed.length !== e.packed) return undefined;
  if (e.method === 0) return packed;
  if (e.method !== 8) return undefined;
  try {
    const stream = new Blob([packed as unknown as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let n = 0;
    for (;;) {
      const r = await reader.read();
      if (r.done) break;
      n += r.value.length;
      if (n > max) {
        await reader.cancel();
        return "over";
      }
      chunks.push(r.value);
    }
    if (chunks.length === 1) return chunks[0];
    const out = new Uint8Array(n);
    let at = 0;
    for (const c of chunks) {
      out.set(c, at);
      at += c.length;
    }
    return out;
  } catch {
    return undefined;
  }
}

// -- SHA-256 ---------------------------------------------------------------------------------------------------------

const K = Uint32Array.from([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da, 0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

/** SHA-256 in plain code, for a frame with no `crypto.subtle` (an insecure context has none). */
export function sha256Plain(data: Uint8Array): string {
  const h = Uint32Array.from([0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19]);
  const total = data.length;
  const padded = new Uint8Array(((total + 9 + 63) >> 6) << 6);
  padded.set(data);
  padded[total] = 0x80;
  const pv = new DataView(padded.buffer);
  pv.setUint32(padded.length - 8, Math.floor(total / 0x20000000), false);
  pv.setUint32(padded.length - 4, (total << 3) >>> 0, false);
  const w = new Uint32Array(64);
  const rotr = (x: number, n: number) => (x >>> n) | (x << (32 - n));
  for (let i = 0; i < padded.length; i += 64) {
    for (let t = 0; t < 16; t++) w[t] = pv.getUint32(i + t * 4, false);
    for (let t = 16; t < 64; t++) {
      const a = w[t - 15]!;
      const b = w[t - 2]!;
      w[t] = (w[t - 16]! + (rotr(a, 7) ^ rotr(a, 18) ^ (a >>> 3)) + w[t - 7]! + (rotr(b, 17) ^ rotr(b, 19) ^ (b >>> 10))) >>> 0;
    }
    let a = h[0]!, b = h[1]!, c = h[2]!, d = h[3]!, e = h[4]!, f = h[5]!, g = h[6]!, hh = h[7]!;
    for (let t = 0; t < 64; t++) {
      const t1 = (hh + (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) + ((e & f) ^ (~e & g)) + K[t]! + w[t]!) >>> 0;
      const t2 = ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) ^ (a & c) ^ (b & c))) >>> 0;
      hh = g;
      g = f;
      f = e;
      e = (d + t1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (t1 + t2) >>> 0;
    }
    h[0] = (h[0]! + a) >>> 0; h[1] = (h[1]! + b) >>> 0; h[2] = (h[2]! + c) >>> 0; h[3] = (h[3]! + d) >>> 0;
    h[4] = (h[4]! + e) >>> 0; h[5] = (h[5]! + f) >>> 0; h[6] = (h[6]! + g) >>> 0; h[7] = (h[7]! + hh) >>> 0;
  }
  return [...h].map((x) => x.toString(16).padStart(8, "0")).join("");
}

export async function sha256Hex(data: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle === undefined) return sha256Plain(data);
  const copy = new Uint8Array(data.length);
  copy.set(data);
  const d = new Uint8Array(await subtle.digest("SHA-256", copy));
  return [...d].map((x) => x.toString(16).padStart(2, "0")).join("");
}

// -- A package's parts -----------------------------------------------------------------------------------------------

/** `&amp;`, `&#x41;` and the like. A number that is no code point stays as it was written, never throws. */
function unescapeXml(s: string): string {
  if (!s.includes("&")) return s;
  return s.replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos);/gi, (m, e: string) => {
    if (e[0] === "#") {
      const cp = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : m;
    }
    return { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }[e.toLowerCase() as "amp"];
  });
}

const isSpace = (c: number): boolean => c <= 32;

/** The attributes of one start tag (`<Relationship Id="a" Target='b'/>`), read in one pass whatever the tag holds: a name
 *  with no value, a value with no end, a tag of any length. */
function attrsOf(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  const n = tag.length;
  let i = 1;
  while (i < n && !isSpace(tag.charCodeAt(i)) && tag[i] !== "/" && tag[i] !== ">") i++;
  while (i < n) {
    const before = i;
    while (i < n && isSpace(tag.charCodeAt(i))) i++;
    if (i >= n || tag[i] === ">") break;
    if (tag[i] === "/") {
      i++;
      continue;
    }
    const from = i;
    while (i < n && !isSpace(tag.charCodeAt(i)) && tag[i] !== "=" && tag[i] !== ">" && tag[i] !== "/") i++;
    const name = tag.slice(from, i);
    while (i < n && isSpace(tag.charCodeAt(i))) i++;
    if (tag[i] === "=") {
      i++;
      while (i < n && isSpace(tag.charCodeAt(i))) i++;
      const q = tag[i];
      if (q === '"' || q === "'") {
        const end = tag.indexOf(q, i + 1);
        if (end < 0) break;
        if (name !== "") out[name] = unescapeXml(tag.slice(i + 1, end));
        i = end + 1;
      }
    }
    if (i === before) i++;
  }
  return out;
}

/** Calls `each(name, start, end)` for every start or empty-element tag of `xml` (`name` as written, prefix and all;
 *  `xml.slice(start, end + 1)` is the tag), in one pass: a tag is found by the next `>`, comments, CDATA and processing
 *  instructions are skipped, and a tag with no end stops the scan. `each` returns true to stop. */
function eachTag(xml: string, each: (name: string, start: number, end: number) => boolean | void): void {
  let i = xml.indexOf("<");
  while (i >= 0 && i + 1 < xml.length) {
    const c = xml.charCodeAt(i + 1);
    let end: number;
    if (c === 33) {
      const close = xml.startsWith("<!--", i) ? "-->" : xml.startsWith("<![CDATA[", i) ? "]]>" : ">";
      end = xml.indexOf(close, i + 2);
      if (end < 0) return;
      i = xml.indexOf("<", end + close.length);
      continue;
    }
    end = xml.indexOf(">", i + 1);
    if (end < 0) return;
    if (c !== 63 && c !== 47) {
      let j = i + 1;
      while (j < end && !isSpace(xml.charCodeAt(j)) && xml.charCodeAt(j) !== 47) j++;
      if (each(xml.slice(i + 1, j), i, end) === true) return;
    }
    i = xml.indexOf("<", end + 1);
  }
}

const localName = (name: string): string => name.slice(name.indexOf(":") + 1);

/** The last word of a relationship type, lower case: `.../relationships/image` → "image", whatever the namespace. */
const wordOf = (type: string): string => type.slice(type.lastIndexOf("/") + 1).toLowerCase();

/** A relationship's target as a part name (no leading slash), or undefined for an external one. */
function targetOf(source: string, target: string): string {
  const dir = source.includes("/") ? source.slice(0, source.lastIndexOf("/") + 1) : "";
  const joined = target.startsWith("/") ? target.slice(1) : dir + target;
  const out: string[] = [];
  for (const seg of joined.split("#")[0]!.split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") out.pop();
    else out.push(seg);
  }
  return out.join("/");
}

const relsPartOf = (part: string): string => {
  const slash = part.lastIndexOf("/");
  return `${part.slice(0, slash + 1)}_rels/${part.slice(slash + 1)}.rels`;
};

/** The manifest of a package's bytes, or undefined when they aren't an Office Open XML package this can read (not a zip,
 *  no relationships from its root, too many parts). A package that inflates past `limits.total` comes back `partial`. */
export async function buildManifest(bytes: Uint8Array, limits: Limits = {}): Promise<Manifest | undefined> {
  const total = limits.total ?? TOTAL_MAX;
  const partMax = limits.part ?? PART_MAX;
  const entries = readDirectory(bytes);
  if (entries === undefined) return undefined;
  const byName = new Map<string, Entry>();
  for (const e of entries) if (!e.name.endsWith("/")) byName.set(e.name.toLowerCase(), e);
  const entryOf = (part: string): Entry | undefined => {
    const hit = byName.get(part.toLowerCase());
    if (hit !== undefined) return hit;
    try {
      return byName.get(decodeURIComponent(part).toLowerCase());
    } catch {
      return undefined;
    }
  };
  // What the reads cost together, what couldn't be read, and whether the budget ran out.
  let spent = 0;
  let unread = 0;
  let partial = false;
  const read = async (part: string, max: number): Promise<Uint8Array | undefined> => {
    const e = entryOf(part);
    if (e === undefined) return undefined;
    const left = total - spent;
    const b = await entryBytes(bytes, e, Math.min(max, left));
    if (b === "over") {
      if (left < max) partial = true;
      unread++;
      return undefined;
    }
    if (b === undefined) {
      unread++;
      return undefined;
    }
    spent += b.length;
    return b;
  };
  const text = async (part: string): Promise<string | undefined> => {
    const b = await read(part, Math.min(XML_MAX, partMax));
    return b === undefined ? undefined : utf8.decode(b);
  };

  const types = await text("[Content_Types].xml");
  const rootRels = await text("_rels/.rels");
  if (types === undefined || rootRels === undefined) return undefined;
  const defaults = new Map<string, string>();
  const overrides = new Map<string, string>();
  eachTag(types, (name, start, end) => {
    if (name !== "Default" && name !== "Override") return;
    const a = attrsOf(types.slice(start, end + 1));
    if (a.ContentType === undefined) return;
    if (name === "Default" && a.Extension !== undefined) defaults.set(a.Extension.toLowerCase(), a.ContentType);
    if (name === "Override" && a.PartName !== undefined) overrides.set(targetOf("", a.PartName).toLowerCase(), a.ContentType);
  });
  const typeOf = (part: string): string => overrides.get(part.toLowerCase()) ?? defaults.get(part.slice(part.lastIndexOf(".") + 1).toLowerCase()) ?? "";

  // Walk the relationships from the root: each part reached, with the words of the relationship types that reach it.
  // Both maps are keyed by the lower-cased part name (a zip's names are compared that way here).
  const reached = new Map<string, { part: string; words: Set<string> }>();
  let strict = false;
  let main: string | undefined;
  const queue: string[] = [""];
  const seen = new Set<string>([""]);
  let tooMany = false;
  while (queue.length > 0 && !tooMany) {
    const source = queue.shift()!;
    const xml = source === "" ? rootRels : entryOf(relsPartOf(source)) === undefined ? undefined : await text(relsPartOf(source));
    if (xml === undefined) continue;
    eachTag(xml, (name, start, end) => {
      if (name !== "Relationship") return;
      const a = attrsOf(xml.slice(start, end + 1));
      if (a.Target === undefined || a.Type === undefined || (a.TargetMode ?? "").toLowerCase() === "external") return;
      const part = targetOf(source, a.Target);
      if (part === "" || entryOf(part) === undefined) return;
      const key = part.toLowerCase();
      const hit = reached.get(key) ?? { part, words: new Set<string>() };
      hit.words.add(wordOf(a.Type));
      reached.set(key, hit);
      if (source === "" && wordOf(a.Type) === "officedocument") {
        main = part;
        if (/^http:\/\/purl\.oclc\.org\/ooxml\//i.test(a.Type)) strict = true;
      }
      if (!seen.has(key)) {
        seen.add(key);
        if (seen.size > PARTS_MAX) {
          tooMany = true;
          return true;
        }
        queue.push(part);
      }
    });
  }
  if (main === undefined || tooMany) return undefined;
  const mainType = typeOf(main);
  const format: OfficeFormat | undefined = /wordprocessingml/i.test(mainType) ? "docx" : /spreadsheetml/i.test(mainType) ? "xlsx" : /presentationml/i.test(mainType) ? "pptx" : undefined;
  if (format === undefined) return undefined;

  const counts: Record<string, number> = {};
  const hashes: Record<string, string> = {};
  let equations = false;
  for (const { part, words } of reached.values()) {
    const ct = typeOf(part);
    const kind = classify(words, ct);
    if (kind !== undefined) {
      if (!kind.binary) {
        // Word writes a footnotes and an endnotes part into every document, holding only its separators: no note.
        if (kind.key === "footnotes" || kind.key === "endnotes") {
          const t = await text(part);
          if (t === undefined || !hasNotes(t)) continue;
        }
        counts[`${kind.label}|${kind.key}`] = (counts[`${kind.label}|${kind.key}`] ?? 0) + 1;
      } else {
        const b = await read(part, partMax);
        if (b !== undefined) hashes[await sha256Hex(b)] = kind.label;
      }
    }
    if (format === "pptx" && !equations && /presentationml\.(slide|slideLayout|slideMaster|notesSlide)\+xml/i.test(ct)) {
      const xml = await text(part);
      if (xml !== undefined) equations = hasEquation(xml);
    }
  }
  return { format, counts, hashes, strict, equations, unread, partial };
}

/** Whether a footnotes or endnotes part holds a note, not only the separators Word writes into every document. */
function hasNotes(xml: string): boolean {
  let found = false;
  eachTag(xml, (name, start, end) => {
    const local = localName(name);
    if (local !== "footnote" && local !== "endnote") return;
    const type = Object.entries(attrsOf(xml.slice(start, end + 1))).find(([k]) => k === "type" || k.endsWith(":type"))?.[1];
    if (type === "separator" || type === "continuationSeparator" || type === "continuationNotice") return;
    found = true;
    return true;
  });
  return found;
}

/** Whether a slide's XML holds an equation: an OMML `oMath`, or DrawingML's `a14:m` wrapper (any prefix bound to its namespace). */
function hasEquation(xml: string): boolean {
  const NS = "http://schemas.microsoft.com/office/drawing/2010/main";
  const bound = new Set<string>();
  const wrappers = new Set<string>();
  let math = false;
  eachTag(xml, (name, start, end) => {
    const colon = name.indexOf(":");
    if (colon > 0 && name.slice(colon + 1) === "oMath") {
      math = true;
      return true;
    }
    if (colon > 0 && name.slice(colon + 1) === "m") wrappers.add(name.slice(0, colon));
    const tag = xml.slice(start, end + 1);
    if (tag.includes("xmlns:")) for (const [k, v] of Object.entries(attrsOf(tag))) if (k.startsWith("xmlns:") && v === NS) bound.add(k.slice(6));
  });
  return math || [...wrappers].some((p) => bound.has(p));
}

// -- Comparing -------------------------------------------------------------------------------------------------------

const order = (label: string): number => {
  const i = ORDER.indexOf(label);
  return i < 0 ? ORDER.length : i;
};

/** What `original` holds that `saved` doesn't, by kind, in a fixed order: for each XML kind, how many parts fewer; for
 *  the binary kinds, how many of the original's parts have no part with the same bytes in `saved` (under any name).
 *  The binary parts are kept as a set of hashes on purpose: a picture used twice that the editor stores once is not a
 *  lost one, and an editor that renames a part loses nothing. */
export function diffManifests(original: Manifest, saved: Manifest): Missing[] {
  const lost = new Map<string, number>();
  const add = (label: string, n: number) => lost.set(label, (lost.get(label) ?? 0) + n);
  for (const [k, n] of Object.entries(original.counts)) {
    const fewer = n - (saved.counts[k] ?? 0);
    if (fewer > 0) add(k.slice(0, k.indexOf("|")), fewer);
  }
  for (const [h, label] of Object.entries(original.hashes)) if (!(h in saved.hashes)) add(label, 1);
  return [...lost].map(([label, n]) => ({ label, n })).sort((a, b) => order(a.label) - order(b.label));
}

/** "pictures (2), comments": a count shows only when it is more than one. */
export function describeMissing(m: readonly Missing[]): string {
  return m.map((x) => (x.n > 1 ? `${x.label} (${x.n})` : x.label)).join(", ");
}

/** The editors' names for what they can't write back, by format. */
const EDITOR: Record<OfficeFormat, string> = { docx: "Documents", xlsx: "Sheets", pptx: "Slides" };

/** What the part diff can't see, found at open. */
export function scanOpen(m: Manifest): OpenFindings {
  const warnings: string[] = [];
  const cannotKeep: string[] = [];
  if (m.strict) {
    if (m.format === "xlsx") cannotKeep.push("Strict Open XML");
    else warnings.push(`This is a Strict Open XML file: ${EDITOR[m.format]} saves it as ordinary Open XML.`);
  }
  if (m.format === "pptx" && m.equations) cannotKeep.push("equations");
  if (m.unread > 0) warnings.push(`${m.unread} ${m.unread > 1 ? "parts" : "part"} of this document ${m.unread > 1 ? "are" : "is"} too large or locked for MOSS to read, so a save isn't checked for what ${m.unread > 1 ? "they hold" : "it holds"}.`);
  return { warnings, cannotKeep };
}

/** What an open says to the person (and to a bot): each finding in a plain line. */
export function openNotes(f: OpenFindings): string[] {
  return [...f.warnings, ...f.cannotKeep.map(keptNote)];
}

/** What is said about a document whose in-place save is refused: the line, and what the editor can't keep. */
export const keptNote = (kinds: string): string => `${SAVE_REFUSED_LINE} (${kinds}).`;

/** Said at open when the file can't be read well enough to compare a save with it: an in-place save is refused. */
export const UNREADABLE_NOTE = "MOSS couldn't read this file to check a save against it, so saving it in place is refused here: use Save as.";
export const TOO_BIG_NOTE = "This document is too large for MOSS to check what a save keeps, so saving it in place is refused here: use Save as.";
/** Said when the editor's round trip of the document couldn't be made: each save is compared with the original instead. */
export const FALLBACK_NOTE = "MOSS couldn't check what the editor kept, so a save that removes anything is refused here: use Save as.";
/** The refusal when a save can't be compared with the original at all. */
/** The file isn't what was opened or last saved here (shared/last-saved.ts, whose refusal for a bot says who changed it). */
export const CHANGED_LINE = "The file was changed since it was opened or last saved here, and saving would undo that: open it again, or use Save as";
export const UNCHECKED_LINE = "MOSS couldn't check this save against the original, so it wasn't written: use Save as";
const REMOVED_START = "This save would remove content the original has";

/** The refusal of a save: what it is, as `check` and the host half give it. `how` is absent for a document whose editor
 *  can't keep its content (the gate line); "removed" for a save, compared with the original, that drops content (the
 *  editor's round trip couldn't be made, so a deliberate removal is refused too); "unchecked" for one that couldn't be compared; "gone" when the file isn't there any more. */
export interface Refused { kinds: string; how?: "removed" | "unchecked" | "changed" | "gone"; /** With `changed`: who saved what the file holds now. */ by?: Changed }

/** The refusal as one line, for the note under the panel's header. */
export function refusalLine(r: Refused): string {
  if (r.how === "unchecked") return UNCHECKED_LINE;
  if (r.how === "changed") return CHANGED_LINE;
  if (r.how === "gone") return GONE_LINE;
  if (r.how === "removed") return `${REMOVED_START} (${r.kinds}): if you removed it on purpose, use Save as`;
  return SAVE_REFUSED_LINE;
}

/** Whether a text is one of the refusal lines (or an open note that offers Save as). */
export const isRefusalText = (t: string): boolean => [SAVE_REFUSED_LINE, REMOVED_START, UNCHECKED_LINE].some((l) => t.startsWith(l));
/** Whether an open note is one that offers Save as… under it. */
export const offersSaveAs = (t: string): boolean => t.startsWith(SAVE_REFUSED_LINE) || t === UNREADABLE_NOTE || t === TOO_BIG_NOTE;

/** What the editor failed to take in: the original's content that a round trip through the editor, with nothing changed,
 *  no longer holds ("pictures (2), comments"; "" when it kept everything). A deliberate change by the person never shows
 *  here: the round trip is made before they change anything. */
export function lostInRoundTrip(original: Manifest, roundTrip: Manifest): string {
  return describeMissing(diffManifests(original, roundTrip));
}

/** The result of checking a save against what was opened. */
export type Verdict = { ok: true; next: Manifest } | { ok: false; kinds: string; how: "removed" | "unchecked" };

/** Whether `saved` (the editor's package) may be written over the file `original` was read from. A package that can't be read is
 *  refused: nothing is known of what it holds. `next` is what the file holds after a write: the next save's original. */
export async function checkSave(original: Manifest, saved: Uint8Array): Promise<Verdict> {
  const next = await buildManifest(saved);
  if (next === undefined || next.partial) return { ok: false, kinds: "the saved package couldn't be read", how: "unchecked" };
  const kinds = [...scanOpen(original).cannotKeep, describeMissing(diffManifests(original, next))].filter((k) => k !== "").join(", ");
  return kinds === "" ? { ok: true, next } : { ok: false, kinds, how: "removed" };
}

/** The refusal as one text, for a bot and for the panel's answer: the line, and what it is that can't be kept. */
export function refusalText(r: string | Refused): string {
  const x: Refused = typeof r === "string" ? { kinds: r } : r;
  return x.how === undefined ? `${SAVE_REFUSED_LINE} (missing: ${x.kinds})` : refusalLine(x);
}
