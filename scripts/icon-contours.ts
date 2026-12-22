// Shared conversion for the editor font and the embedded Rust toolbars. All kit paths
// use absolute coordinates, with circular arcs and quadratic or cubic curves.
type Point = [number, number];
export interface Contour { points: Point[]; closed: boolean }

export function outline(d: string): Contour[] {
  const tokens = d.match(/[A-Za-z]|-?(?:\d+\.?\d*|\.\d+)/g) ?? [];
  if (tokens.join("") !== d.replace(/[ ,]/g, "")) throw new Error("Unrecognised icon path syntax");
  let i = 0;
  let points: Point[] = [];
  let pen: Point = [0, 0];
  const contours: Contour[] = [];
  const number = () => {
    const n = Number(tokens[i++]);
    if (!Number.isFinite(n)) throw new Error("Missing icon coordinate");
    return n;
  };
  const pair = (): Point => [number(), number()];
  const add = (p: Point) => {
    if (!points.length || p[0] !== pen[0] || p[1] !== pen[1]) points.push(p);
    pen = p;
  };
  function finish(close: boolean) {
    if (!points.length) return;
    const start = points[0]!;
    if (close && pen[0] === start[0] && pen[1] === start[1]) points.pop();
    if (points.length < (close ? 3 : 2)) throw new Error("Empty icon contour");
    contours.push({ points, closed: close });
    if (close) pen = start;
    points = [];
  }
  function curve(control: Point, end: Point, second?: Point) {
    const [x, y] = pen;
    const at = (axis: 0 | 1, start: number, t: number) => {
      const u = 1 - t;
      return second
        ? u ** 3 * start + 3 * t * u * u * control[axis] + 3 * t * t * u * second[axis] + t ** 3 * end[axis]
        : u * u * start + 2 * t * u * control[axis] + t * t * end[axis];
    };
    for (let k = 1; k < 16; k++) add([at(0, x, k / 16), at(1, y, k / 16)]);
    add(end);
  }
  function arc() {
    // All the kit's A commands are circles. Choose the centre from the signed normal to the chord.
    const rx = number(), ry = number(), angle = number(), large = number(), sweep = number();
    const [x, y] = pen, end = pair();
    const dx = end[0] - x, dy = end[1] - y, chord = Math.hypot(dx, dy);
    if (rx <= 0 || rx !== ry || angle !== 0 || ![0, 1].includes(large) || ![0, 1].includes(sweep) || !chord)
      throw new Error("Expected a circular icon arc");
    const r = Math.max(rx, chord / 2);
    const offset = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, r * r - chord * chord / 4)) / chord;
    const cx = x + dx / 2 - dy * offset, cy = y + dy / 2 + dx * offset;
    const a = Math.atan2(y - cy, x - cx);
    let delta = Math.atan2(end[1] - cy, end[0] - cx) - a;
    if (sweep && delta < 0) delta += Math.PI * 2;
    if (!sweep && delta > 0) delta -= Math.PI * 2;
    const n = Math.ceil(Math.abs(delta) * 8);
    for (let k = 1; k < n; k++) {
      const t = a + delta * k / n;
      add([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
    }
    add(end);
  }
  while (i < tokens.length) {
    const op = tokens[i++];
    switch (op) {
      case "M": finish(false); add(pair()); break;
      case "L": add(pair()); break;
      case "H": add([number(), pen[1]]); break;
      case "V": add([pen[0], number()]); break;
      case "Q": curve(pair(), pair()); break;
      case "C": {
        const first = pair(), second = pair();
        curve(first, pair(), second);
        break;
      }
      case "A": arc(); break;
      case "Z": finish(true); break;
      default: throw new Error(`Unsupported icon path command: ${op}`);
    }
  }
  finish(false);
  if (!contours.length) throw new Error("Missing icon geometry");
  return contours;
}
