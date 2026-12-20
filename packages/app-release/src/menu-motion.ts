type Box = { x: number; y: number; width: number; height: number };

/** Electron exposes tray bounds on Windows and macOS. On Linux use the click location. */
export function trayAnchor(tray: { getBounds(): Box }, screen: { getCursorScreenPoint(): { x: number; y: number } }) {
  if (process.platform !== "linux") {
    const item = tray.getBounds();
    if (item.width > 0 && item.height > 0) return item;
  }
  const point = screen.getCursorScreenPoint();
  return { x: point.x - 10, y: point.y - 10, width: 20, height: 20 };
}

export function panelMaterial(platform: string, version: string) {
  const clear = "#00000000";
  if (platform === "darwin") return {
    type: "panel", transparent: true, backgroundColor: clear, vibrancy: "popover", visualEffectState: "active",
  } as const;
  if (platform === "win32" && Number(version.split(".")[2]) >= 22621) {
    return { backgroundMaterial: "acrylic", backgroundColor: clear } as const;
  }
  return { transparent: true, backgroundColor: clear } as const;
}

export function panelTarget(item: Box, area: Box, requested: number): Box {
  const width = Math.min(340, area.width);
  const height = Math.min(Math.ceil(requested), 620, Math.max(1, area.height - 13));
  const centre = item.x + item.width / 2;
  const x = Math.max(area.x, Math.min(centre - width / 2, area.x + area.width - width));
  const bottom = area.y + area.height;
  const above = item.y + item.height / 2 > area.y + area.height / 2;
  const y = above ? Math.min(bottom, item.y) - height - 5 : Math.max(area.y, item.y + item.height) + 5;
  return { x: Math.round(x), y: Math.min(bottom - height, Math.max(area.y, y)), width, height };
}

export function panelFrame(item: Box, target: Box, progress: number, reduced: boolean) {
  // Critically damped response, normalized to land exactly at the end of the interval.
  const spring = (t: number) => 1 - (1 + 7 * t) * Math.exp(-7 * t);
  const alpha = reduced ? progress : spring(progress) / spring(1);
  const mix = (a: number, b: number) => reduced ? b : Math.round(a + (b - a) * alpha);
  const bounds = {
    x: mix(item.x, target.x), y: mix(item.y, target.y),
    width: mix(item.width, target.width), height: mix(item.height, target.height),
  };
  return { bounds, alpha };
}

/** One clock for both directions. No pending tick at rest or after destruction. */
export class PanelMotion {
  progress = 0;
  closing = false;
  private cancel?: () => void;

  constructor(private now = () => performance.now(), private schedule = (tick: () => void) => {
    const timer = setTimeout(tick, 16);
    return () => clearTimeout(timer);
  }) {}

  stop() {
    this.cancel?.();
    this.cancel = undefined;
  }

  move(close: boolean, reduced: boolean, paint: () => void, finish: () => void) {
    this.stop();
    this.closing = close;
    const start = this.now();
    const from = this.progress;
    const tick = () => {
      const elapsed = (this.now() - start) / (reduced ? 150 : close ? 270 : 360);
      this.progress = Math.max(0, Math.min(1, from + (close ? -elapsed : elapsed)));
      this.cancel = undefined;
      if (this.progress !== (close ? 0 : 1)) this.cancel = this.schedule(tick);
      paint();
      if (close && this.progress === 0) finish();
    };
    this.cancel = this.schedule(tick);
  }
}

/** Screen points throughout. A clamped window's centre can be far from its tray item. */
export function markFrame(item: Box, target: Box, progress: number) {
  const p = progress * progress * (3 - 2 * progress);
  const x = item.x + item.width / 2;
  const y = item.y + item.height / 2;
  const size = Math.round(18 + 16 * p);
  return {
    x: Math.round(x + (target.x + target.width / 2 - x) * p - size / 2),
    y: Math.round(y + (target.y + 25 - y) * p - size / 2),
    width: size, height: size,
    opacity: Math.min(1, (1 - progress) / .24),
  };
}

export function chevronPixels(white: boolean, scale: 1 | 2) {
  const width = 18 * scale;
  const data = new Uint8Array(width * width * 4);
  for (let y = 0; y < width; y++) for (let x = 0; x < width; x++) {
    const dx = Math.abs((x + .5) / scale - 9);
    const dy = (y + .5) / scale - 11.5;
    const t = Math.max(0, Math.min(5, (dx - dy) / 2));
    const a = Math.round(255 * Math.max(0, Math.min(1, .5 + scale * (1.05 - Math.hypot(dx - t, dy + t)))));
    const ink = white ? a : 0;
    data.set([ink, ink, ink, a], (y * width + x) * 4);
  }
  return data;
}
