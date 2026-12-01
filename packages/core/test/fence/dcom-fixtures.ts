// A self-relative security descriptor with a DACL of simple entries (owner and group: SYSTEM), as COM stores one in the registry.
export function sidBytes(sid: string): number[] {
  const p = sid.split("-").slice(1).map(Number); // 1, ia, subs...
  const ia = p[1]!;
  const subs = p.slice(2);
  const out = [1, subs.length, 0, 0, 0, 0, 0, ia];
  for (const x of subs) out.push(x & 255, (x >> 8) & 255, (x >> 16) & 255, (x >>> 24) & 255);
  return out;
}
export function ace(type: number, flags: number, mask: number, sid: string): number[] {
  const s = sidBytes(sid);
  const size = 8 + s.length;
  return [type, flags, size & 255, size >> 8, mask & 255, (mask >> 8) & 255, (mask >> 16) & 255, (mask >>> 24) & 255, ...s];
}
export function sd(aces: number[][], o: { dacl?: boolean } = {}): Uint8Array {
  const system = sidBytes("S-1-5-18");
  const body = aces.flat();
  const acl = [2, 0, (8 + body.length) & 255, (8 + body.length) >> 8, aces.length & 255, 0, 0, 0, ...body];
  const hasDacl = o.dacl !== false;
  const ownerOff = 20;
  const groupOff = ownerOff + system.length;
  const daclOff = groupOff + system.length;
  const header = [1, 0, 0x04 | 0x8000 & 0xff, (0x8000 >> 8), ownerOff, 0, 0, 0, groupOff, 0, 0, 0, 0, 0, 0, 0, hasDacl ? daclOff : 0, 0, 0, 0];
  header[2] = hasDacl ? 0x04 : 0;
  header[3] = 0x80;
  return Uint8Array.from([...header, ...system, ...system, ...(hasDacl ? acl : [])]);
}
export const GROUP = "S-1-5-21-1111-2222-3333-1007";
export const EVERYONE = "S-1-1-0";
