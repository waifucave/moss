// The renderer checks the actual button in the bitmap it saves, before any JPEG conversion in CI.
import { contrastRatio } from "@waifucave/moss-plugin-sdk";

export function dismissContrast(image: { toBitmap(): Buffer; getSize(): { width: number; height: number } }, box: { x: number; y: number; width: number; height: number; viewport: number }) {
  const { width, height } = image.getSize(), pixels = image.toBitmap(), scale = width / box.viewport;
  // The straight middle of the button contains just the letters and their ground, clear of the curved corners.
  const left = Math.round((box.x + box.width / 4) * scale), right = Math.round((box.x + 3 * box.width / 4) * scale);
  const top = Math.round((box.y + 3) * scale), bottom = Math.round((box.y + box.height - 3) * scale);
  if (left < 0 || top < 0 || right > width || bottom > height || !(left < right && top < bottom)) return;
  const seen = new Map<number, number>();
  for (let y = top; y < bottom; y++) for (let x = left; x < right; x++) {
    const rgb = pixels.readUInt32LE((y * width + x) * 4) & 0xffffff;
    seen.set(rgb, (seen.get(rgb) ?? 0) + 1);
  }
  const hex = (rgb: number) => "#" + rgb.toString(16).padStart(6, "0");
  const common = [...seen].sort((a, b) => b[1] - a[1]);
  const ground = hex(common[0]![0]);
  // Ignore single-pixel outliers and the lighter antialiased edges of the glyphs.
  const ink = common.slice(1).filter(([, n]) => n >= 4).map(([v]) => hex(v))
    .map(colour => ({ colour, ratio: contrastRatio(colour, ground)! })).sort((a, b) => b.ratio - a.ratio)[0];
  return ink && { ground, ink: ink.colour, ratio: ink.ratio };
}
