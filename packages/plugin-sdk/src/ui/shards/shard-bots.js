/**
 * shard-bots
 *
 * Every bot is a hand-cut shape, broken by a few straight cracks and joined again.
 * The gaps between the pieces show one colour, the seam.
 *
 * One seed (a bot's id or name) always gives the same bot, on every machine.
 * No dependencies. Runs in browsers and in Node.
 *
 *   import { makeBot, botSVG, botLiveSVG } from './shard-bots.js';
 *   const bot = makeBot('my-bot-id');
 *   element.innerHTML = botLiveSVG(bot, { size: 96, mood: 'thinking' });
 */

export const VERSION = 1; // bump only if the same seed should start giving a different bot
export const COLORS = { accent: '#E5A72E', night: '#161A33', paper: '#F6F4EE', ink: '#1B1D2B' };
export const VIEW_BOX = '60 60 880 880';
export const MOODS = ['idle', 'thinking', 'working', 'done', 'asleep'];
export const SHAPES = ['disc', 'egg', 'tile', 'dome', 'pebble', 'lozenge'];

const R0 = 390; // radius of a disc with the same area as every silhouette
const MID = 500; // centre of the drawing
const GAPS = { full: 28, mid: 46, small: 64, tiny: 86 };

// ---------------------------------------------------------------- seeded randomness

function hash32(text) {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/** A small deterministic generator (mulberry32) with a few helpers. */
function makeRng(key) {
  let a = hash32(key) || 1;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  next.range = (lo, hi) => lo + (hi - lo) * next();
  next.pick = (list) => list[Math.floor(next() * list.length)];
  next.gauss = () => Math.sqrt(-2 * Math.log(Math.max(next(), 1e-9))) * Math.cos(2 * Math.PI * next());
  return next;
}

// ---------------------------------------------------------------- polygon helpers (points are [x, y])

function area(p) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    s += a[0] * b[1] - b[0] * a[1];
  }
  return Math.abs(s) / 2;
}

function centroid(p) {
  let s = 0, x = 0, y = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    const k = a[0] * b[1] - b[0] * a[1];
    s += k;
    x += (a[0] + b[0]) * k;
    y += (a[1] + b[1]) * k;
  }
  return [x / (3 * s), y / (3 * s)];
}

function perimeter(p) {
  let s = 0;
  for (let i = 0; i < p.length; i++) {
    const a = p[i], b = p[(i + 1) % p.length];
    s += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return s;
}

/** Convex hull (monotone chain). Keeps the outline convex so every later cut is a plain half-plane cut. */
function hull(points) {
  const p = points.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
  const lower = [];
  for (const q of p) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], q) <= 0) lower.pop();
    lower.push(q);
  }
  const upper = [];
  for (let i = p.length - 1; i >= 0; i--) {
    const q = p[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], q) <= 0) upper.pop();
    upper.push(q);
  }
  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

/**
 * Keep the part of a convex cell where nx*x + ny*y <= c.
 * `crack[i]` says whether the edge from point i to point i+1 is a crack (true) or part of the rim (false).
 */
function clip(cell, nx, ny, c) {
  const { poly, crack } = cell;
  const out = [], tags = [];
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const da = nx * a[0] + ny * a[1] - c, db = nx * b[0] + ny * b[1] - c;
    const aIn = da <= 0, bIn = db <= 0;
    if (aIn) {
      out.push(a);
      tags.push(crack[i]);
    }
    if (aIn !== bIn) {
      const t = da / (da - db);
      out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
      tags.push(aIn ? true : crack[i]); // leaving the kept side: the next edge runs along the cut
    }
  }
  return out.length >= 3 ? { poly: out, crack: tags } : null;
}

function inside(poly, q) {
  let sign = 0;
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length];
    const k = (b[0] - a[0]) * (q[1] - a[1]) - (b[1] - a[1]) * (q[0] - a[0]);
    if (Math.abs(k) < 1e-9) continue;
    if (sign === 0) sign = Math.sign(k);
    else if (Math.sign(k) !== sign) return false;
  }
  return true;
}

function rimLength(cell) {
  let s = 0;
  for (let i = 0; i < cell.poly.length; i++) {
    if (cell.crack[i]) continue;
    const a = cell.poly[i], b = cell.poly[(i + 1) % cell.poly.length];
    s += Math.hypot(b[0] - a[0], b[1] - a[1]);
  }
  return s;
}

// ---------------------------------------------------------------- silhouettes

// Each silhouette is a superellipse with its own top and bottom: n is the roundness (2 = round, more = boxier,
// less = pointier), a the half width, hTop / hBot the half heights, skew narrows the top, lump adds unevenness.
const SHAPE_SPECS = {
  disc: { nTop: 2, nBot: 2, a: 1, hTop: 1, hBot: 1, skew: 0, lump: 0.007, tilt: 0, sway: 0 },
  egg: { nTop: 2, nBot: 2, a: 0.86, hTop: 1.1, hBot: 1.1, skew: 0.17, lump: 0, tilt: 0, sway: 5 },
  tile: { nTop: 4.6, nBot: 4.6, a: 1, hTop: 1, hBot: 1, skew: 0, lump: 0, tilt: 0, sway: 3 },
  dome: { nTop: 2, nBot: 6, a: 1, hTop: 0.94, hBot: 0.56, skew: 0, lump: 0, tilt: 0, sway: 2 },
  pebble: { nTop: 2, nBot: 2, a: 1.12, hTop: 0.84, hBot: 0.84, skew: 0, lump: 0.055, tilt: -11, sway: 12 },
  lozenge: { nTop: 1.55, nBot: 1.55, a: 0.94, hTop: 1.1, hBot: 1.1, skew: 0, lump: 0, tilt: 0, sway: 4 },
};

function smoothOutline(shape, rnd) {
  const s = SHAPE_SPECS[shape];
  const j = (v, f) => v * (1 + rnd.range(-f, f));
  const nTop = j(s.nTop, 0.06), nBot = j(s.nBot, 0.06);
  const a = j(s.a, 0.045), hTop = j(s.hTop, 0.045), hBot = j(s.hBot, 0.045);
  const skew = s.skew ? s.skew + rnd.range(-0.03, 0.03) : 0;
  const tilt = ((s.tilt + rnd.range(-s.sway, s.sway)) * Math.PI) / 180;
  const ph = [rnd.range(0, 6.283), rnd.range(0, 6.283), rnd.range(0, 6.283)];
  const pts = [];
  const N = 720;
  for (let i = 0; i < N; i++) {
    const t = (i / N) * 2 * Math.PI;
    const c = Math.cos(t), sn = Math.sin(t);
    const n = sn < 0 ? nTop : nBot;
    const ux = Math.sign(c) * Math.abs(c) ** (2 / n);
    const uy = Math.sign(sn) * Math.abs(sn) ** (2 / n);
    const k = 1 + s.lump * (Math.cos(2 * t + ph[0]) + 0.66 * Math.cos(3 * t + ph[1]) + 0.27 * Math.cos(5 * t + ph[2]));
    const x = a * ux * (1 + skew * uy) * k;
    const y = (sn < 0 ? hTop : hBot) * uy * k;
    pts.push([x * Math.cos(tilt) - y * Math.sin(tilt), x * Math.sin(tilt) + y * Math.cos(tilt)]);
  }
  const g = centroid(pts);
  let ext = 0;
  for (const p of pts) {
    p[0] -= g[0];
    p[1] -= g[1];
    ext = Math.max(ext, Math.abs(p[0]), Math.abs(p[1]));
  }
  const k = Math.min(Math.sqrt(Math.PI / area(pts)), 1.06 / ext) * R0;
  return pts.map((p) => [p[0] * k, p[1] * k]);
}

/**
 * Re-cut a smooth outline with straight snips. Each snip turns the scissors by a few degrees,
 * so the shape reads as round from a distance while every corner stays sharp up close.
 */
function snip(pts, rnd) {
  const n = pts.length;
  const start = Math.floor(rnd() * n);
  const out = [pts[start]];
  let turned = 0, run = 0, target = rnd.range(3.8, 7.2), prev = null;
  for (let s = 0; s < n; s++) {
    const a = pts[(start + s) % n], b = pts[(start + s + 1) % n];
    const ang = Math.atan2(b[1] - a[1], b[0] - a[0]);
    if (prev !== null) {
      let d = ang - prev;
      while (d > Math.PI) d -= 2 * Math.PI;
      while (d < -Math.PI) d += 2 * Math.PI;
      turned += Math.abs(d) * (180 / Math.PI);
    }
    prev = ang;
    run += Math.hypot(b[0] - a[0], b[1] - a[1]);
    if ((turned >= target || run >= 150) && s < n - 1) {
      out.push(b);
      turned = 0;
      run = 0;
      target = rnd.range(3.8, 7.2);
    }
  }
  return hull(out.map((p) => [p[0] + rnd.range(-0.7, 0.7), p[1] + rnd.range(-0.7, 0.7)]));
}

// ---------------------------------------------------------------- breaking

const dir = (deg) => [Math.cos((deg * Math.PI) / 180), Math.sin((deg * Math.PI) / 180)];

/** The part of a cell between two cracks leaving point J at angles `from` and `to` (degrees, less than 180 apart). */
function wedge(cell, J, from, to, half) {
  const a = dir(from), b = dir(to);
  let n = [a[1], -a[0]];
  let c = clip(cell, n[0], n[1], n[0] * J[0] + n[1] * J[1] - half);
  if (!c) return null;
  n = [-b[1], b[0]];
  return clip(c, n[0], n[1], n[0] * J[0] + n[1] * J[1] - half);
}

/** Cut a cell in two along the line through q in direction d, leaving a gap of 2 * half. */
function chord(cell, q, d, half) {
  const left = clip(cell, d[1], -d[0], d[1] * q[0] - d[0] * q[1] - half);
  const right = clip(cell, -d[1], d[0], -d[1] * q[0] + d[0] * q[1] - half);
  return [left, right];
}

/** Apply a break plan to a silhouette. `branches: false` keeps only the first three-way break. */
function applyPlan(sil, plan, gap, branches = true) {
  const half = gap / 2;
  const whole = { poly: sil, crack: sil.map(() => false) };
  let cells = [];
  for (let i = 0; i < 3; i++) {
    const c = wedge(whole, plan.J, plan.rays[i], plan.rays[(i + 1) % 3] + (i === 2 ? 360 : 0), half);
    if (!c) return null;
    cells.push(c);
  }
  if (branches) {
    for (const br of plan.branches) {
      const probe = [br.q[0] + br.d[0] * (half + 14), br.q[1] + br.d[1] * (half + 14)];
      const k = cells.findIndex((c) => inside(c.poly, probe));
      if (k < 0) return null;
      const [l, r] = chord(cells[k], br.q, br.d, half);
      if (!l || !r) return null;
      cells.splice(k, 1, l, r);
    }
  }
  return cells;
}

/** True when the line from q along d leaves the cell through the rim, not through another crack. */
function exitsThroughRim(cell, q, d) {
  let best = Infinity, tag = true;
  for (let i = 0; i < cell.poly.length; i++) {
    const a = cell.poly[i], b = cell.poly[(i + 1) % cell.poly.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const den = d[0] * ey - d[1] * ex;
    if (Math.abs(den) < 1e-9) continue;
    const t = ((a[0] - q[0]) * ey - (a[1] - q[1]) * ex) / den;
    const u = ((a[0] - q[0]) * d[1] - (a[1] - q[1]) * d[0]) / den;
    if (t > 30 && u >= 0 && u <= 1 && t < best) {
      best = t;
      tag = cell.crack[i];
    }
  }
  return best < Infinity && !tag;
}

function wellFormed(cells, total, minShare, minRim) {
  for (const c of cells) {
    const a = area(c.poly);
    if (a / total < minShare) return false;
    if ((4 * Math.PI * a) / perimeter(c.poly) ** 2 < 0.3) return false;
    if (rimLength(c) < minRim) return false;
  }
  return true;
}

/** Internal, for tests: how often the generator gave up and used the calm break. */
export const _debug = { fallbacks: 0 };

/** Decide where the cracks go. Tries until the result is balanced: no slivers, every piece reaches the rim. */
function planBreak(sil, rnd, wantPieces) {
  const total = area(sil);
  const rs = Math.sqrt(total / Math.PI);
  let bx = 0, by = 0;
  for (const p of sil) {
    bx = Math.max(bx, Math.abs(p[0]));
    by = Math.max(by, Math.abs(p[1]));
  }
  for (let attempt = 0; attempt < 80; attempt++) {
    // where three cracks meet, a little off centre
    const rho = rnd.range(0.1, 0.3), phi = rnd.range(0, 2 * Math.PI);
    const J = [bx * rho * Math.cos(phi), by * rho * Math.sin(phi)];
    // the three angles between them: most bots get one nearly straight crack with a branch leaning off it,
    // the rest a lopsided fork. Never three equal angles, which would read as a symbol rather than a break.
    const through = rnd() < 0.7;
    const A = through ? rnd.range(160, 174) : rnd.range(138, 152);
    const B = through ? rnd.range(64, 116) : rnd.range(86, 104);
    const turns = [A, B, 360 - A - B];
    for (let i = 2; i > 0; i--) {
      const k = Math.floor(rnd() * (i + 1));
      [turns[i], turns[k]] = [turns[k], turns[i]];
    }
    const base = rnd.range(0, 360);
    const plan = { J, rays: [base, base + turns[0], base + turns[0] + turns[1]], branches: [] };
    const roll = rnd();
    const extra = wantPieces ? wantPieces - 3 : roll < 0.22 ? 0 : roll < 0.72 ? 1 : 2;
    const picks = [];
    for (let i = 0; i < 2; i++) picks.push([rnd.range(0.34, 0.66), rnd.range(8, 28) * (rnd() < 0.5 ? -1 : 1)]);

    let cells = applyPlan(sil, plan, GAPS.full, false);
    if (!cells || !wellFormed(cells, total, 0.14, 0.5 * rs)) continue;
    let ok = true;
    for (let b = 0; b < extra && ok; b++) {
      // branch off the longest crack of the largest piece
      let k = 0;
      for (let i = 1; i < cells.length; i++) if (area(cells[i].poly) > area(cells[k].poly)) k = i;
      const cell = cells[k];
      let e = -1, len = 0;
      for (let i = 0; i < cell.poly.length; i++) {
        if (!cell.crack[i]) continue;
        const p = cell.poly[i], q = cell.poly[(i + 1) % cell.poly.length];
        const l = Math.hypot(q[0] - p[0], q[1] - p[1]);
        if (l > len) {
          len = l;
          e = i;
        }
      }
      if (e < 0 || len < 0.5 * rs) {
        ok = false;
        break;
      }
      const p = cell.poly[e], q = cell.poly[(e + 1) % cell.poly.length];
      const at = [p[0] + (q[0] - p[0]) * picks[b][0], p[1] + (q[1] - p[1]) * picks[b][0]];
      let nrm = [-(q[1] - p[1]) / len, (q[0] - p[0]) / len];
      const g = centroid(cell.poly);
      if ((g[0] - at[0]) * nrm[0] + (g[1] - at[1]) * nrm[1] < 0) nrm = [-nrm[0], -nrm[1]];
      const turn = (picks[b][1] * Math.PI) / 180;
      const d = [nrm[0] * Math.cos(turn) - nrm[1] * Math.sin(turn), nrm[0] * Math.sin(turn) + nrm[1] * Math.cos(turn)];
      if (!exitsThroughRim(cell, at, d)) {
        ok = false;
        break;
      }
      // store the start on the centre line of the crack, so the plan does not depend on the gap
      const start = [at[0] - nrm[0] * (GAPS.full / 2), at[1] - nrm[1] * (GAPS.full / 2)];
      const [l, r] = chord(cell, start, d, GAPS.full / 2);
      if (!l || !r) {
        ok = false;
        break;
      }
      plan.branches.push({ q: start, d });
      cells.splice(k, 1, l, r);
    }
    if (!ok || !wellFormed(cells, total, 0.065, 0.3 * rs)) continue;
    // the wider cuts used at small sizes must hold up too
    const mid = applyPlan(sil, plan, GAPS.mid);
    if (!mid || mid.length !== cells.length || !wellFormed(mid, total, 0.045, 0.22 * rs)) continue;
    const tiny = applyPlan(sil, plan, GAPS.tiny, false);
    if (!tiny || !wellFormed(tiny, total, 0.1, 0.3 * rs)) continue;
    return plan;
  }
  // a calm break that always works
  _debug.fallbacks++;
  return { J: [0, 0], rays: [20, 188, 290], branches: [] };
}

// ---------------------------------------------------------------- finishing

/** Nudge every piece a hair, the way pieces fitted by hand never sit perfectly: gaps taper, the rim steps. */
function settle(cells, rnd) {
  return cells.map((c) => {
    const g = centroid(c.poly);
    const a = (rnd.gauss() * 0.28 * Math.PI) / 180;
    const dx = rnd.gauss() * 1.5, dy = rnd.gauss() * 1.5;
    const cs = Math.cos(a), sn = Math.sin(a);
    return c.poly.map((p) => {
      const x = p[0] - g[0], y = p[1] - g[1];
      return [g[0] + x * cs - y * sn + dx, g[1] + x * sn + y * cs + dy];
    });
  });
}

function inset(sil, by) {
  const g = centroid(sil);
  let cell = { poly: sil, crack: sil.map(() => false) };
  for (let i = 0; i < sil.length && cell; i++) {
    const a = sil[i], b = sil[(i + 1) % sil.length];
    const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (len < 1e-6) continue;
    let n = [(b[1] - a[1]) / len, -(b[0] - a[0]) / len];
    if ((g[0] - a[0]) * n[0] + (g[1] - a[1]) * n[1] > 0) n = [-n[0], -n[1]]; // make it point outward
    cell = clip(cell, n[0], n[1], n[0] * a[0] + n[1] * a[1] - by);
  }
  return cell ? cell.poly : sil;
}

const fmt = (v) => String(Math.round((v + MID) * 10) / 10);
const pathOf = (poly) => 'M' + poly.map((p) => fmt(p[0]) + ' ' + fmt(p[1])).join(' L') + ' Z';

function sortAround(polys) {
  return polys
    .map((p) => ({ p, g: centroid(p) }))
    .sort((a, b) => Math.atan2(a.g[1], a.g[0]) - Math.atan2(b.g[1], b.g[0]));
}

// ---------------------------------------------------------------- colour and temper

/** OKLCH to sRGB hex, lowering chroma until the colour fits the screen. */
function oklch(L, C, hue) {
  const h = (hue * Math.PI) / 180;
  for (let c = C; c >= 0; c -= 0.005) {
    const a = c * Math.cos(h), b = c * Math.sin(h);
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const rgb = [
      4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
      -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
      -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
    ];
    if (rgb.every((v) => v >= -0.0005 && v <= 1.0005)) {
      return (
        '#' +
        rgb
          .map((v) => {
            const u = Math.min(1, Math.max(0, v));
            const g = u <= 0.0031308 ? 12.92 * u : 1.055 * u ** (1 / 2.4) - 0.055;
            return Math.round(g * 255).toString(16).padStart(2, '0').toUpperCase();
          })
          .join('')
      );
    }
  }
  return COLORS.accent;
}

/** A seam colour for a seed: any hue, at a brightness that shows on dark and on light pieces alike. */
function seamFor(rnd) {
  const hue = rnd.range(0, 360);
  const L = 0.67 + 0.1 * Math.max(0, Math.cos(((hue - 92) * Math.PI) / 180));
  return oklch(L, 0.15, hue);
}

const r1 = (v) => Math.round(v * 10) / 10;

function temperFor(rnd) {
  const roll = rnd();
  if (roll < 0.22) return { temper: 'steady', breathSeconds: r1(rnd.range(4.2, 5.4)), staggerSeconds: 0, reach: r1(rnd.range(8, 10)), turnDegrees: r1(rnd.range(0.4, 0.7)), whole: null };
  if (roll < 0.38) return { temper: 'rocks', breathSeconds: r1(rnd.range(3.2, 4)), staggerSeconds: 0, reach: r1(rnd.range(5, 7)), turnDegrees: 0.6, whole: 'rock' };
  if (roll < 0.54) return { temper: 'methodical', breathSeconds: r1(rnd.range(5, 6.2)), staggerSeconds: r1(rnd.range(0.5, 0.8)), reach: r1(rnd.range(9, 11)), turnDegrees: 0, whole: null };
  if (roll < 0.7) return { temper: 'slow', breathSeconds: r1(rnd.range(6.8, 8)), staggerSeconds: 0, reach: r1(rnd.range(13, 16)), turnDegrees: 0.7, whole: null };
  if (roll < 0.85) return { temper: 'restless', breathSeconds: r1(rnd.range(1.7, 2.2)), staggerSeconds: r1(rnd.range(0.2, 0.32)), reach: r1(rnd.range(6, 8)), turnDegrees: r1(rnd.range(2.2, 3)), whole: null };
  return { temper: 'sways', breathSeconds: r1(rnd.range(4, 4.8)), staggerSeconds: 0, reach: r1(rnd.range(6, 8)), turnDegrees: 0.5, whole: 'sway' };
}

// ---------------------------------------------------------------- public: make a bot

/**
 * Make the bot for a seed.
 * options.shape   one of SHAPES, to fix the silhouette
 * options.seam    a hex colour, to fix the seam
 * options.pieces  3, 4 or 5, to fix how many pieces it breaks into
 */
export function makeBot(seed, options = {}) {
  const key = `v${VERSION}/${String(seed)}`;
  const shape = SHAPES.includes(options.shape) ? options.shape : makeRng(key + '/shape').pick(SHAPES);
  const sil = snip(smoothOutline(shape, makeRng(key + '/outline')), makeRng(key + '/snip'));
  const want = [3, 4, 5].includes(options.pieces) ? options.pieces : 0;
  const plan = planBreak(sil, makeRng(key + '/break' + (want || '')), want);
  const back = pathOf(inset(sil, 7));

  const cut = (name, branches) => {
    const cells = applyPlan(sil, plan, GAPS[name], branches) || applyPlan(sil, plan, GAPS[name], false);
    return sortAround(settle(cells, makeRng(key + '/settle/' + name)));
  };
  const full = cut('full', true);
  const pieces = full.map(({ p, g }) => {
    const l = Math.hypot(g[0], g[1]) || 1;
    return { d: pathOf(p), out: [Math.round((g[0] / l) * 1000) / 1000, Math.round((g[1] / l) * 1000) / 1000] };
  });
  const plain = (name, branches) => ({ back, pieces: cut(name, branches).map(({ p }) => pathOf(p)) });

  return {
    seed: String(seed),
    version: VERSION,
    shape,
    seam: options.seam || seamFor(makeRng(key + '/seam')),
    viewBox: VIEW_BOX,
    back,
    pieces,
    mid: plain('mid', true),
    small: plain('small', false),
    tiny: plain('tiny', false),
    ...temperFor(makeRng(key + '/temper')),
  };
}

/** Which cut to draw when the avatar is `px` pixels wide. */
export function cutFor(px) {
  if (!px || px >= 56) return 'full';
  if (px >= 32) return 'mid';
  if (px >= 20) return 'small';
  return 'tiny';
}

const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);

function open(bot, { size, title }, extra = '') {
  const px = Number(size);
  const dims = px > 0 ? ` width="${px}" height="${px}"` : '';
  const label = esc(title || 'Bot');
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${bot.viewBox}"${dims} role="img" aria-label="${label}"${extra}><title>${label}</title>`;
}

/**
 * A still avatar as an SVG string.
 * options.size   pixels; also picks the right cut for that size
 * options.piece  colour of the pieces: COLORS.ink on light surfaces (default), COLORS.paper on dark ones
 * options.seam   overrides the bot's seam colour; pass null to leave the gaps open (one-colour use)
 * options.cut    'full' | 'mid' | 'small' | 'tiny', to override the automatic choice
 */
export function botSVG(bot, options = {}) {
  const piece = esc(options.piece || COLORS.ink);
  const seam = options.seam === undefined ? bot.seam : options.seam && esc(options.seam);
  const name = ['full', 'mid', 'small', 'tiny'].includes(options.cut) ? options.cut : cutFor(options.size);
  const c = name === 'full' ? { back: bot.back, pieces: bot.pieces.map((p) => p.d) } : bot[name];
  return (
    open(bot, options) +
    (seam ? `<path fill="${seam}" d="${c.back}"/>` : '') +
    `<path fill="${piece}" d="${c.pieces.join(' ')}"/></svg>`
  );
}

/**
 * A moving avatar as an SVG string with its own CSS inside. Put it in the page as markup (innerHTML or a template).
 * options.mood   one of MOODS (default 'idle', which uses the bot's own tempo)
 * options.size, options.piece, options.seam as in botSVG
 * options.id     a prefix for the animation names, if you need to control it
 */
export function botLiveSVG(bot, options = {}) {
  const piece = esc(options.piece || COLORS.ink);
  const seam = esc(options.seam || bot.seam);
  const mood = MOODS.includes(options.mood) ? options.mood : 'idle';
  const id = (options.id && String(options.id).replace(/[^\w-]/g, '')) || 'sb' + hash32(bot.seed + '/' + mood + '/' + bot.version).toString(36);
  const t = (x, y, r) => `transform:translate(${r1(x)}px,${r1(y)}px) rotate(${r1(r)}deg)`;
  const css = [`.${id} .p{transform-box:fill-box;transform-origin:center}`];
  const anim = [];
  let group = '', backStyle = '';
  bot.pieces.forEach((p, j) => {
    const [x, y] = p.out;
    const s = j % 2 === 0 ? 1 : -1;
    const k = `${id}-${j}`;
    if (mood === 'idle') {
      css.push(`@keyframes ${k}{0%,100%{${t(0, 0, 0)}}50%{${t(x * bot.reach, y * bot.reach, s * bot.turnDegrees)}}}`);
      anim.push(`${k} ${bot.breathSeconds}s ease-in-out ${r1(-j * bot.staggerSeconds)}s infinite`);
    } else if (mood === 'thinking') {
      css.push(`@keyframes ${k}{0%,100%{${t(x * 40, y * 40, s * 5)}}50%{${t(x * 56, y * 56, -s * 5)}}}`);
      anim.push(`${k} 2.8s ease-in-out ${r1(-j * 0.6)}s infinite`);
    } else if (mood === 'working') {
      css.push(`@keyframes ${k}{0%,26%,100%{${t(0, 0, 0)}}13%{${t(x * 22, y * 22, 0)}}}`);
      anim.push(`${k} 2s ease-in-out ${r1(j * 0.5 - 2)}s infinite`);
    } else if (mood === 'done') {
      css.push(`@keyframes ${k}{0%{${t(x * 62, y * 62, s * 8)}}15%{${t(-x * 3, -y * 3, 0)}}22%,100%{${t(0, 0, 0)}}}`);
      anim.push(`${k} 3.4s ease-out infinite`);
    } else {
      css.push(`@keyframes ${k}{0%,100%{${t(0, 0, 0)}}50%{${t(x * 4, y * 4, 0)}}}`);
      anim.push(`${k} 7.5s ease-in-out infinite`);
    }
  });
  if (mood === 'idle' && bot.whole === 'rock') {
    css.push(`@keyframes ${id}-w{0%,100%{transform:rotate(-4deg)}50%{transform:rotate(4deg)}}`);
    group = `transform-box:fill-box;transform-origin:50% 88%;animation:${id}-w 2.6s ease-in-out infinite`;
  } else if (mood === 'idle' && bot.whole === 'sway') {
    css.push(`@keyframes ${id}-w{0%,100%{transform:rotate(-7deg)}50%{transform:rotate(7deg)}}`);
    group = `transform-box:fill-box;transform-origin:center;animation:${id}-w 6.4s ease-in-out infinite`;
  } else if (mood === 'done') {
    css.push(`@keyframes ${id}-w{0%,15%{transform:scale(1)}21%{transform:scale(1.06)}30%,100%{transform:scale(1)}}`);
    group = `transform-box:fill-box;transform-origin:center;animation:${id}-w 3.4s ease-out infinite`;
  } else if (mood === 'asleep') {
    group = 'transform-box:fill-box;transform-origin:center;transform:rotate(-13deg)';
    backStyle = ' opacity="0.4"';
  }
  css.push(`@media (prefers-reduced-motion:reduce){.${id},.${id} *{animation:none!important}}`);
  return (
    open(bot, options, ' style="overflow:visible"') +
    `<style>${css.join('')}</style>` +
    `<g class="${id}"${group ? ` style="${group}"` : ''}>` +
    `<path fill="${seam}" d="${bot.back}"${backStyle}/>` +
    bot.pieces.map((p, j) => `<path class="p" fill="${piece}" d="${p.d}" style="animation:${anim[j]}"/>`).join('') +
    '</g></svg>'
  );
}
