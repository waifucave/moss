type Box = { x: number; y: number; width: number; height: number };

export function panelTarget(item: Box, area: Box, requested: number): Box {
  const width = Math.min(340, area.width);
  const y = Math.max(area.y, item.y + item.height) + 5;
  const height = Math.min(Math.ceil(requested), 620, area.y + area.height - y - 8);
  const centre = item.x + item.width / 2;
  const x = Math.max(area.x, Math.min(centre - width / 2, area.x + area.width - width));
  return { x: Math.round(x), y, width, height: Math.max(1, height) };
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
