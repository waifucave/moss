export const CHANNEL = "workpages";
export interface PageProps { documentId?: string; session?: string; usedLast?: boolean; tab?: string; privateChat?: boolean; closing?: boolean }
export const bytesOf = (value: unknown) => new TextEncoder().encode(JSON.stringify(value, null, 2) + "\n");
export const decode = (bytes: Uint8Array) => JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)) as unknown;
export const why = (e: unknown) => e instanceof Error ? e.message : String(e);
export const base = (path: string) => path.split(/[/\\]/).at(-1)!;
export const extension = (path: string) => base(path).split(".").pop()!.toLowerCase();
export function picture(data: Uint8Array): string {
  const format = data[0] === 137 && data[1] === 80 ? "png" : data[0] === 255 && data[1] === 216 ? "jpeg" : undefined;
  if (!format) throw new Error("Choose a PNG or JPEG picture.");
  // An intermediate chunk ends on a complete base64 group.
  let encoded = "";
  for (let n = 0; n < data.length; n += 24576) encoded += btoa(String.fromCharCode(...data.subarray(n, n + 24576)));
  return "data:image/" + format + ";base64," + encoded;
}
