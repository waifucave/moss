// A point of the picture (pixels) as a point of the device (points). Not implemented yet.
export interface DevicePoint { x: number; y: number; width: number; height: number }
export function devicePoint(_x: number, _y: number, _frameWidth: number, _frameHeight: number, _pixelsPerPoint: number): DevicePoint {
  return { x: 0, y: 0, width: 0, height: 0 };
}
