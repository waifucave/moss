interface Box {
  sel: string;
  size: string;
  x: number;
  y: number;
  right: number;
  bottom: number;
}
type Area = Box | { sel: string; error: string };
export function subjectBoxes(frame: HTMLElement, options: { selectors: string[]; clip: { x: number; y: number } | null }): Area[];
export function measureSubjects(
  input: { png: string; before: Area[]; after: Area[] },
  readImage?: (png: string) => Promise<{ width: number; height: number; read(x: number, y: number, w: number, h: number): Uint8ClampedArray }>,
): Promise<{ sel: string; error?: string; size?: string; percent?: string }[]>;
