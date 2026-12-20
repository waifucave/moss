// Pictures runner only. Read geometry and pixel contrast from the fake engine's
// approval. No content or frame addresses leave the page in diagnostics.
import type { BrowserWindow, NativeImage } from "electron";

export async function cardLayout(win: BrowserWindow) {
  const box = await win.webContents.executeJavaScript(`(() => {
    const card = document.querySelector(".menu-bar-panel[data-menu-laid-out] [data-card-painted] iframe[data-card-frame]");
    if (!card) return;
    const rect = card.getBoundingClientRect();
    return { x: Math.round(rect.left), y: Math.round(rect.top), width: Math.round(rect.width), height: Math.round(rect.height) };
  })()`) as Electron.Rectangle | undefined;
  if (!box) return;
  const frame = win.webContents.mainFrame.framesInSubtree.find(f => !f.detached && f.url.startsWith("moss-sealed://card/"));
  if (!frame) return;
  const reading = await frame.executeJavaScript(`(() => {
    const own = document.querySelector(".own");
    const header = document.querySelector(".own-head");
    const buttons = document.querySelector(".own-foot .buttons");
    if (!own || !header || !buttons) return;
    return {
      loaded: document.readyState === "complete",
      painted: performance.getEntriesByName("first-contentful-paint").length > 0,
      height: Math.ceil(own.getBoundingClientRect().height),
      width: innerWidth,
      header: Math.round(header.getBoundingClientRect().top),
      buttons: Math.round(buttons.getBoundingClientRect().top)
    };
  })()`).catch(() => undefined) as { loaded: boolean; painted: boolean; height: number; width: number; header: number; buttons: number } | undefined;
  return { box, reading };
}

export function cardFits(layout: Awaited<ReturnType<typeof cardLayout>>) {
  const reading = layout?.reading;
  return !!layout && !!reading?.loaded && reading.painted && reading.width === layout.box.width &&
    reading.height > 0 && reading.height <= layout.box.height + 6 &&
    reading.header > 0 && reading.buttons > reading.header && reading.buttons + 30 <= layout.box.height;
}

export function cardInk(image: NativeImage, geometry: Awaited<ReturnType<typeof cardLayout>>, dark: boolean) {
  if (!geometry?.reading) return { header: 0, buttons: 0 };
  const { box, reading } = geometry;
  const pixels = image.toBitmap();
  const dimensions = image.getSize();
  const backing = Math.round(Math.sqrt(pixels.length / (4 * dimensions.width * dimensions.height)));
  const width = dimensions.width * backing;
  const height = dimensions.height * backing;
  const scale = width / 480;
  const count = (top: number, rows: number) => {
    let contrast = 0;
    const end = Math.min(height, Math.round((box.y + top + rows) * scale));
    for (let y = Math.max(0, Math.round((box.y + top) * scale)); y < end; y++) {
      for (let x = Math.round((box.x + 12) * scale); x < (box.x + box.width - 12) * scale; x++) {
        const offset = (y * width + x) * 4;
        const brightness = pixels[offset]! + pixels[offset + 1]! + pixels[offset + 2]!;
        if (dark ? brightness > 480 : brightness < 285) contrast++;
      }
    }
    return contrast;
  };
  return { header: count(reading.header, 40), buttons: count(reading.buttons, 30) };
}

/** A loaded child may already report its final height while capturePage still has
 * the parent's previous surface. Mark the next parent commit outside the crop.
 * Wait for that commit, never for a particular result in the card pixels. */
export async function awaitMenuComposite(win: BrowserWindow): Promise<boolean> {
  const wc = win.webContents;
  const viewport = win.getContentSize()[0]!;
  let finish: (ok: boolean) => void = () => {};
  const frame = new Promise<boolean>(resolve => { finish = resolve; });
  const painted = (_event: unknown, _rect: Electron.Rectangle, image: NativeImage) => {
    const scale = image.getSize().width / viewport;
    const px = image.crop({ x: Math.round(508 * scale), y: Math.round(8 * scale), width: 1, height: 1 }).toBitmap();
    if (px.length >= 4 && px[1]! > 200 && px[0]! < 50 && px[2]! < 50) finish(true);
  };
  const timeout = setTimeout(() => finish(false), 5000);
  wc.on("paint", painted);
  try {
    await wc.executeJavaScript(`(() => {
      const marker = document.createElement("div");
      marker.id = "menu-composite";
      marker.style.cssText = "position:fixed;left:500px;top:0;width:16px;height:16px;background:lime;pointer-events:none";
      document.body.append(marker);
    })()`);
    wc.invalidate();
    return await frame;
  } finally {
    clearTimeout(timeout);
    wc.removeListener("paint", painted);
    await wc.executeJavaScript('document.getElementById("menu-composite")?.remove()');
  }
}
