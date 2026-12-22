/** Types for shard-bots.js */

export type Shape = 'disc' | 'egg' | 'tile' | 'dome' | 'pebble' | 'lozenge';
export type Mood = 'idle' | 'thinking' | 'working' | 'done' | 'asleep';
export type Cut = 'full' | 'mid' | 'small' | 'tiny';
export type Temper = 'steady' | 'rocks' | 'methodical' | 'slow' | 'restless' | 'sways';

/** One piece of the full cut. */
export interface Piece {
  /** SVG path data. */
  d: string;
  /** Unit vector from the middle of the bot to this piece: the way it moves when the bot breathes. */
  out: [number, number];
}

/** A wider-gapped cut for small sizes. */
export interface PlainCut {
  back: string;
  pieces: string[];
}

export interface Bot {
  seed: string;
  version: number;
  shape: Shape;
  /** Hex colour of the seam. */
  seam: string;
  viewBox: string;
  /** The backing shape that shows through the gaps, as SVG path data. */
  back: string;
  /** The full cut: three to five pieces. */
  pieces: Piece[];
  /** Same pieces, wider gaps: for 32 to 55 px. */
  mid: PlainCut;
  /** Three pieces, wide gaps: for 20 to 31 px. */
  small: PlainCut;
  /** Three pieces, widest gaps: under 20 px. */
  tiny: PlainCut;
  temper: Temper;
  /** Length of one breath when idle. */
  breathSeconds: number;
  /** Delay between one piece and the next, 0 if they all move together. */
  staggerSeconds: number;
  /** How far the pieces drift apart on a breath, in drawing units. */
  reach: number;
  turnDegrees: number;
  /** Whether the whole bot also rocks or sways when idle. */
  whole: 'rock' | 'sway' | null;
}

export interface MakeOptions {
  shape?: Shape;
  seam?: string;
  pieces?: 3 | 4 | 5;
}

export interface DrawOptions {
  /** Width and height in pixels. Also picks the cut that reads at that size. */
  size?: number;
  /** Colour of the pieces. COLORS.ink on light surfaces (the default), COLORS.paper on dark ones, or any CSS colour. */
  piece?: string;
  /** Overrides the bot's seam colour. In botSVG, null leaves the gaps open. */
  seam?: string | null;
  /** Accessible name. */
  title?: string;
}

export const VERSION: number;
export const VIEW_BOX: string;
export const COLORS: { accent: string; night: string; paper: string; ink: string };
export const MOODS: Mood[];
export const SHAPES: Shape[];

/** The same seed always gives the same bot. */
export function makeBot(seed: string, options?: MakeOptions): Bot;

/** Which cut to draw at a given pixel size. */
export function cutFor(px?: number): Cut;

/** A still avatar as an SVG string. */
export function botSVG(bot: Bot, options?: DrawOptions & { cut?: Cut }): string;

/** A moving avatar as an SVG string with its CSS inside. Insert it as markup. */
export function botLiveSVG(bot: Bot, options?: DrawOptions & { mood?: Mood; id?: string }): string;
