type Clip = { x: number; y: number; width: number; height: number };
export function captureAt<T, R>(label: string, read: () => Promise<T>, capture: (at: T) => Promise<R>, expected?: T): Promise<R>;
export function documentBox(element: Element): Clip;
export function documentShot(page: { screenshot(options: { fullPage: boolean; clip: Clip }): Promise<Buffer> }, clip: Clip, options?: { scale?: "device" | "css" }): Promise<Buffer>;
export function edgeDifference(images: [string, string], decode?: (image: string) => Promise<{ width: number; height: number; data: Uint8ClampedArray }>): Promise<number>;
export function edgeFailure(band: { what: string; limit?: number }, max: number): string | undefined;
