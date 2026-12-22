/** Bot blocks are plain data. No executable expressions, styles or implicit actions. */
export type Place = { title: string; caption?: string; lat: number; lon: number };
export type Photo = { file: number; title?: string; caption?: string };
export type BasicReply =
  | { type: "choices"; items: string[] }
  | { type: "links"; items: { title: string; caption?: string; url: string }[] }
  | { type: "session"; id: string; title: string }
  | { type: "photos"; items: Photo[] }
  | { type: "map"; items: Place[] };

const words = (s: unknown, max = 120): s is string =>
  typeof s === "string" && s.trim() !== "" && s.length <= max && !/[\u0000-\u001f\u007f]/.test(s);
export const sessionKey = (s: unknown): s is string => typeof s === "string" && /^[A-Za-z0-9._:-]{1,128}$/.test(s);
const coordinate = (n: unknown, limit: number) => typeof n === "number" && Number.isFinite(n) && Math.abs(n) <= limit;
function website(raw: unknown) {
  if (!words(raw, 2048) || !/^https:\/\//i.test(raw)) return false;
  try {
    const u = new URL(raw);
    return u.hostname !== "" && !u.username && !u.password;
  } catch { return false; }
}

export function parseBasicReply(source: string): BasicReply | undefined {
  if (source.length > 24000) return;
  let parsed: unknown;
  try { parsed = JSON.parse(source); } catch { return; }
  if (!parsed || typeof parsed !== "object") return;
  const reply = parsed as BasicReply;
  if (reply.type === "session") return sessionKey(reply.id) && words(reply.title) ? reply : undefined;
  if (!Array.isArray(reply.items) || !reply.items.length || reply.items.length > 8) return;
  if (reply.type === "choices") return reply.items.length <= 6 && reply.items.every(s => words(s, 80)) ? reply : undefined;
  if (!reply.items.every(i => i && typeof i === "object" && (i.caption === undefined || words(i.caption, 240)))) return;
  switch (reply.type) {
    case "links": return reply.items.every(i => words(i.title) && website(i.url)) ? reply : undefined;
    case "photos": return reply.items.every(i => Number.isInteger(i.file) && i.file > 0 && i.file <= 20 && (i.title === undefined || words(i.title))) ? reply : undefined;
    case "map": return reply.items.every(i => words(i.title) && coordinate(i.lat, 85) && coordinate(i.lon, 180)) ? reply : undefined;
    default: return;
  }
}

/** World coordinates in tile units. Wrap horizontally at the date line. */
export function project(p: Pick<Place, "lat" | "lon">, z: number) {
  const size = 2 ** z;
  return { x: (p.lon + 180) / 360 * size, y: (1 - Math.asinh(Math.tan(p.lat * Math.PI / 180)) / Math.PI) / 2 * size };
}
export function deltaX(x: number, z: number) { return x - Math.round(x / 2 ** z) * 2 ** z; }
export function fitZoom(places: Place[]) {
  for (let z = 15; z > 1; z--) {
    const center = project(places[0]!, z);
    if (places.every(p => Math.abs(deltaX(project(p, z).x - center.x, z)) < .48 && Math.abs(project(p, z).y - center.y) < .33)) return z;
  }
  return 1;
}

/** Leave every unclaimed attachment and every malformed block available through
 * the ordinary file controls. Only hide duplicate checked gallery previews. */
export function galleryFiles(text: string): Set<number> {
  const claimed = new Set<number>();
  if (text.includes("moss-bot")) {
    for (const match of text.matchAll(/^```moss-bot[ \t]*\r?\n([\s\S]*?)^```[ \t]*\r?$/gm)) {
      const part = parseBasicReply(match[1]!);
      if (part?.type === "photos") for (const image of part.items) claimed.add(image.file);
    }
  }
  return claimed;
}
