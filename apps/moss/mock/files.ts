// The sample files as real files, in the mockup's temporary folder: to open in their own app and to drag out of the window. Only copies.
import { mkdirSync } from "node:fs";
import { basename, join } from "node:path";
import type { ShownFile } from "../src/shared/view";

const ROWS = [["Date", "Place", "Kind", "Amount"], ["02 Dec", "Hotel Marlow", "Travel", "182.40"], ["03 Dec", "Station cafe", "Food", "11.20"], ["05 Dec", "Harbour grill", "Food", "46.80"], ["08 Dec", "Parking", "Travel", "9.50"], ["09 Dec", "Paper shop", "Office", "18.00"], ["11 Dec", "Coast train", "Travel", "46.20"], ["14 Dec", "Market", "Food", "32.10"], ["17 Dec", "Printer ink", "Office", "25.00"], ["19 Dec", "Bakery", "Food", "41.40"]];

/** One page with the picture on it. */
function pdf(jpg: Uint8Array): Uint8Array {
  // The picture's size stands in its frame header.
  let at = 2, w = 0, h = 0;
  while (at < jpg.length && w === 0) {
    const mark = jpg[at + 1]!, long = (jpg[at + 2]! << 8) | jpg[at + 3]!;
    if (mark >= 0xc0 && mark <= 0xc2) { h = (jpg[at + 5]! << 8) | jpg[at + 6]!; w = (jpg[at + 7]! << 8) | jpg[at + 8]!; }
    at += 2 + long;
  }
  const parts: Uint8Array[] = [], starts: number[] = [], put = (x: string | Uint8Array): void => { parts.push(typeof x === "string" ? new TextEncoder().encode(x) : x); }, size = (): number => parts.reduce((n, p) => n + p.length, 0);
  const paint = `q ${w} 0 0 ${h} 0 0 cm /P Do Q`;
  put("%PDF-1.4\n");
  for (const [i, body] of (["<< /Type /Catalog /Pages 2 0 R >>", "<< /Type /Pages /Kids [3 0 R] /Count 1 >>", `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Resources << /XObject << /P 4 0 R >> >> /Contents 5 0 R >>`,
    [`<< /Type /XObject /Subtype /Image /Width ${w} /Height ${h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpg.length} >>\nstream\n`, jpg, "\nendstream"], `<< /Length ${paint.length} >>\nstream\n${paint}\nendstream`] as (string | (string | Uint8Array)[])[]).entries()) {
    starts.push(size());
    put(`${i + 1} 0 obj\n`);
    for (const x of Array.isArray(body) ? body : [body]) put(x);
    put("\nendobj\n");
  }
  const table = size();
  put(`xref\n0 6\n0000000000 65535 f \n${starts.map((s) => `${String(s).padStart(10, "0")} 00000 n \n`).join("")}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`);
  return new Uint8Array(Buffer.concat(parts));
}

/** Writes the sample under its own name and says where. `text`: a file of the bot's folder. */
export async function sampleFile(home: string, file: ShownFile, text?: string): Promise<string> {
  const folder = join(home, "shown"), name = basename(file.name).replace(/^\.+/, "") || "File", path = join(folder, name), end = name.split(".").at(-1)?.toLowerCase();
  mkdirSync(folder, { recursive: true });
  const picture = file.preview === undefined ? undefined : new Uint8Array(Buffer.from(file.preview.split(",").at(-1)!, "base64"));
  await Bun.write(path, text ?? (end === "csv" ? `${ROWS.map((r) => r.join(",")).join("\n")}\n` : picture === undefined ? `${name}\n` : end === "pdf" ? pdf(picture) : picture));
  if (end === "png" && picture !== undefined) await Bun.spawn(["sips", "-s", "format", "png", path, "--out", path], { stdout: "ignore", stderr: "ignore" }).exited;
  return path;
}
