import { session } from "electron";

// Only public raster tiles from the fixed source, requested by the person.
// Chromium honours the server's cache headers in a dedicated tile cache.
export async function streetTiles(z: unknown, x: unknown, y: unknown): Promise<Record<string, string>> {
  if (typeof z !== "number" || !Number.isInteger(z) || z < 1 || z > 18 ||
      typeof x !== "number" || typeof y !== "number" || !(x >= 0 && y >= 0 && x < 2 ** z && y < 2 ** z)) return {};
  const tiles = session.fromPartition("persist:street-tiles");
  const result: Record<string, string> = {};
  const tasks: Promise<void>[] = [];
  for (let i = Math.floor(x - 0.875); i <= Math.floor(x + 0.875); i++) {
    for (let j = Math.floor(y - 0.4375); j <= Math.floor(y + 0.4375); j++) {
      if (j < 0 || j >= 2 ** z) continue;
      const col = (i + 2 ** z) % 2 ** z;
      tasks.push((async () => {
        const response = await tiles.fetch(`https://tile.openstreetmap.org/${z}/${col}/${j}.png`, {
          credentials: "omit", redirect: "error", signal: AbortSignal.timeout(8000),
          headers: { "User-Agent": "MOSS/1.0 (+https://github.com/waifucave/moss)" },
        });
        if (!response.ok || response.headers.get("content-type")?.split(";")[0] !== "image/png") return;
        const bytes = Buffer.from(await response.arrayBuffer());
        if (bytes.length > 0 && bytes.length <= 512 * 1024) result[i + "," + j] = "data:image/png;base64," + bytes.toString("base64");
      })());
    }
  }
  await Promise.allSettled(tasks);
  return result;
}
