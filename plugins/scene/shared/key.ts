// The synced-store key of a scope's scene. The store refuses `/` in a key and takes at most 128 characters, and session
// and bot ids can hold `/`, `:` or be long, so the key is `scene.<s|b>.<safe id>-<first 10 hex of the id's SHA-1>`: the
// same string the host half and the panel both compute. The SHA-1 is plain code here (no `node:crypto`), so the panel's
// bundle can hold it too.
export type KeyScope = { session: string } | { bot: string };

export function sha1Hex(text: string): string {
  const data = new TextEncoder().encode(text);
  const words: number[] = [];
  const total = Math.ceil((data.length + 9) / 64) * 64;
  const padded = new Uint8Array(total);
  padded.set(data);
  padded[data.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(total - 4, (data.length * 8) >>> 0);
  view.setUint32(total - 8, Math.floor((data.length * 8) / 2 ** 32));
  let [h0, h1, h2, h3, h4] = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0];
  const rol = (n: number, b: number) => (n << b) | (n >>> (32 - b));
  for (let off = 0; off < total; off += 64) {
    for (let i = 0; i < 16; i++) words[i] = view.getUint32(off + i * 4);
    for (let i = 16; i < 80; i++) words[i] = rol(words[i - 3]! ^ words[i - 8]! ^ words[i - 14]! ^ words[i - 16]!, 1);
    let [a, b, c, d, e] = [h0, h1, h2, h3, h4];
    for (let i = 0; i < 80; i++) {
      const [f, k] = i < 20 ? [(b & c) | (~b & d), 0x5a827999] : i < 40 ? [b ^ c ^ d, 0x6ed9eba1] : i < 60 ? [(b & c) | (b & d) | (c & d), 0x8f1bbcdc] : [b ^ c ^ d, 0xca62c1d6];
      const t = (rol(a, 5) + f! + e + k! + words[i]!) | 0;
      e = d; d = c; c = rol(b, 30); b = a; a = t;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
  }
  return [h0, h1, h2, h3, h4].map((n) => (n >>> 0).toString(16).padStart(8, "0")).join("");
}

export function storeKeyOf(scope: KeyScope): string {
  const raw = "session" in scope ? scope.session : scope.bot;
  const safe = raw.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, 60);
  return `scene.${"session" in scope ? "s" : "b"}.${safe}-${sha1Hex(raw).slice(0, 10)}`;
}
