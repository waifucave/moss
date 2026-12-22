// A point of the picture (its own pixels) as a point of the device: the tool's touches are in points, `--width` and `--height` the device's
// size in points. A point is whole and never past the device's last point.
export interface DevicePoint { x: number; y: number; width: number; height: number }

export function devicePoint(x: number, y: number, frameWidth: number, frameHeight: number, pixelsPerPoint: number): DevicePoint {
  const width = Math.round(frameWidth / pixelsPerPoint);
  const height = Math.round(frameHeight / pixelsPerPoint);
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max - 1, Math.round(v / pixelsPerPoint)));
  return { x: clamp(x, width), y: clamp(y, height), width, height };
}

/** A point of the picture as a point of a screen of a known size in points: `point = pixel x pointWidth / frameWidth`, whatever the picture's scale. */
export function framePoint(x: number, y: number, frameWidth: number, frameHeight: number, pointWidth: number, pointHeight: number): DevicePoint {
  const clamp = (v: number, max: number) => Math.max(0, Math.min(max - 1, Math.round(v)));
  return { x: clamp((x * pointWidth) / frameWidth, pointWidth), y: clamp((y * pointHeight) / frameHeight, pointHeight), width: pointWidth, height: pointHeight };
}
