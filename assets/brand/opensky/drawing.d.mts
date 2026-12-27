/** A picture: RGBA, 8 bits a channel. */
export interface Picture { width: number; height: number; data: Uint8ClampedArray }
export function paint(size: number, target?: number, o?: { tile?: boolean; behind?: (x: number, y: number) => number[] }): Picture;
export function sky(x: number, y: number): number[];
export function scaled(from: Picture, width: number, height?: number): Picture;
export function framed(picture: Picture, size: number): Picture;
export function png(picture: Picture): Buffer;
export function unpng(bytes: Uint8Array): Picture;
export function macIcon(size: number): Picture;
export const ICNS: readonly (readonly [string, number])[];
export function icns(pictureOf: (size: number) => Picture): Buffer;
export function unicns(bytes: Uint8Array): Record<string, Picture>;
export function difference(a: Picture, b: Picture): number;
