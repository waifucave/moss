// How a part that draws by itself (a character) keeps the product's limits: at most a quarter of the graphics processor and of the page's
// own time, and never under 10 pictures a second while it moves. Nothing tells a page how busy the graphics processor is, so what each
// picture costs is measured, and the pictures are spaced so that they take a quarter of the time between them at most. Where that would
// come under 10 a second, they get smaller instead.

/** The share of the time between two pictures a picture may take. */
export const DRAW_SHARE = 0.25;
/** The fewest pictures a second while something moves. */
export const DRAW_FLOOR_FPS = 10;
/** The smallest a picture is drawn, as a factor of its full resolution. */
export const DRAW_SCALE_MIN = 0.4;
/** The part of that share this page has where several draw side by side, each in a page of its own (`data-moss-share`, which the page around them sets). */
const sharedOf = (): number => { const v = typeof document === "undefined" ? NaN : Number(document.documentElement?.dataset?.["mossShare"]); return v > 0 && v <= 1 ? v : 1; };
/** Said on the canvas in the very task that drew it: whoever shows the drawing in another place too copies it then. */
export const DRAWN_EVENT = "moss:drawn";
const LEARN = 0.15;
const SETTLE = 20;

export class DrawBudget {
  private cost: number | undefined;
  private over = 0;
  /** The factor its resolution is drawn at now. */
  scale = 1;

  /** What one picture took, in milliseconds: the graphics processor's time where it is known, else the page's. */
  spent(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.cost = this.cost === undefined ? ms : this.cost + (Math.min(ms, 1_000) - this.cost) * LEARN;
  }

  /** The pictures a second that may be drawn of those wanted. */
  fps(wanted: number): number {
    if (this.cost === undefined || this.cost <= 0) return wanted;
    return Math.max(Math.min(DRAW_FLOOR_FPS, wanted), Math.min(wanted, (DRAW_SHARE * sharedOf() * 1_000) / this.cost));
  }

  /** Whether the resolution goes down now: even the fewest pictures would take more than their share. Asked once for each picture. */
  shrinks(): boolean {
    if (this.cost === undefined || (DRAW_SHARE * sharedOf() * 1_000) / this.cost >= DRAW_FLOOR_FPS || this.scale <= DRAW_SCALE_MIN) { this.over = 0; return false; }
    if (++this.over < SETTLE) return false;
    this.over = 0;
    this.scale = Math.max(DRAW_SCALE_MIN, this.scale * 0.75);
    this.cost = undefined;
    return true;
  }
}

interface TimerQuery { readonly TIME_ELAPSED_EXT: number; readonly GPU_DISJOINT_EXT: number }

/** Draws, and tells the budget what it cost: the page's own time at once, and the graphics processor's when it has said it (a few pictures
 *  later; not every graphics driver does). The larger of the two counts. */
export class DrawMeter {
  private gl: WebGL2RenderingContext | null | undefined;
  private timer: TimerQuery | null = null;
  private asked: { query: WebGLQuery; page: number } | undefined;

  /** `gpu`: what the drawing's own library says a picture took on the graphics processor, where it measures that itself. (A context has one such
   *  measuring at a time, so none is made here then.) */
  constructor(private readonly budget: DrawBudget, private readonly now: () => number = () => performance.now(), private readonly gpu?: () => number | undefined) {}

  draw(canvas: HTMLCanvasElement | null, run: () => void): void {
    this.measure(canvas, run);
    canvas?.dispatchEvent(new Event(DRAWN_EVENT, { bubbles: true }));
  }

  private measure(canvas: HTMLCanvasElement | null, run: () => void): void {
    if (this.gpu !== undefined) {
      const from = this.now();
      run();
      return this.budget.spent(Math.max(this.now() - from, this.gpu() ?? 0));
    }
    if (this.gl === undefined && canvas !== null) {
      // (The canvas's own context: its first drawing has made it. Another kind of canvas answers null.)
      try { this.gl = canvas.getContext("webgl2"); } catch { this.gl = null; }
      this.timer = (this.gl?.getExtension("EXT_disjoint_timer_query_webgl2") as TimerQuery | null | undefined) ?? null;
    }
    const gl = this.gl, timer = this.timer;
    if (gl && timer !== null && this.asked !== undefined && !gl.isContextLost() && gl.getQueryParameter(this.asked.query, gl.QUERY_RESULT_AVAILABLE) === true) {
      const ns = gl.getParameter(timer.GPU_DISJOINT_EXT) === true ? 0 : Number(gl.getQueryParameter(this.asked.query, gl.QUERY_RESULT));
      this.budget.spent(Math.max(this.asked.page, ns / 1e6));
      gl.deleteQuery(this.asked.query);
      this.asked = undefined;
    }
    const query = gl && timer !== null && this.asked === undefined && !gl.isContextLost() ? gl.createQuery() : null;
    const from = this.now();
    if (query !== null) gl!.beginQuery(timer!.TIME_ELAPSED_EXT, query);
    try { run(); } finally {
      if (query !== null) gl!.endQuery(timer!.TIME_ELAPSED_EXT);
    }
    const page = this.now() - from;
    if (query !== null) this.asked = { query, page };
    else if (timer === null) this.budget.spent(page);
  }
}
