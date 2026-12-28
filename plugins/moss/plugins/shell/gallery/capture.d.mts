type Clip = { x: number; y: number; width: number; height: number };
export function captureAt<T, R>(label: string, read: () => Promise<T>, capture: (at: T) => Promise<R>, expected?: T): Promise<R>;
export function documentBox(element: Element): Clip;
export function placeBarFrame(bar: HTMLElement): void;
export function afterPress(frame: HTMLElement, selectors: string[]): Promise<void>;
export function sealedBoxes(frames: HTMLElement[]): Array<({ hidden: true } | Clip) & { what?: string }>;
export function viewportClip(input: { area: Clip; place: boolean }): Promise<Clip>;
export function documentShot(page: {
  evaluate(fn: typeof viewportClip, input: Parameters<typeof viewportClip>[0]): Promise<Clip>;
  screenshot(options: { clip: Clip; fullPage?: boolean }): Promise<Buffer>;
}, clip: Clip, options?: { scale?: "device" | "css" }): Promise<Buffer>;
export function edgeDifference(images: [string, string], decode?: (image: string) => Promise<{ width: number; height: number; data: Uint8ClampedArray }>): Promise<number>;
export function edgeFailure(band: { what: string; limit?: number }, max: number): string | undefined;
