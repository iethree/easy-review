/**
 * Rasterises a Tabler icon (a 24×24 SVG of 2px round-capped strokes) onto a
 * square grid of pixels, each stroke one pixel wide, for the app's pixel-art
 * icons. See scripts/pixel-icons.ts.
 *
 * The grid has an odd size, so a centre line of the icon (12 in Tabler's
 * coordinates) falls on a column or row of pixels, not between two, and what
 * is symmetric in the SVG stays symmetric: a coordinate is rounded half
 * towards the centre.
 */

export const GRID = 15;
const CENTRE = (GRID - 1) / 2;
/** Grid cells per Tabler unit: Tabler draws within 2..22, which spans the grid. */
const SCALE = (GRID - 1) / 20;

type Pt = { x: number; y: number };
/** A run of points, and whether it is part of a curve (curves get their corners cleaned up). */
type Polyline = { pts: Pt[]; closed: boolean; curve: boolean[] };

/** From Tabler's coordinates to the grid's, in cells from the centre cell's centre. */
const toGrid = (v: number) => (v - 12) * SCALE;

/** Rounds half towards zero, so ±0.5 land on the same distance from the centre. */
function roundToCentre(u: number): number {
  const r = Math.round(Math.abs(u) - 1e-9);
  return Math.sign(u) * r;
}

// ---- SVG parsing ---------------------------------------------------------

type Shape = { lines: Polyline[]; fill: boolean; stroke: boolean };

function attrs(tag: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const m of tag.matchAll(/([a-zA-Z-:]+)="([^"]*)"/g)) out[m[1] as string] = m[2] as string;
  return out;
}

const num = (s: string | undefined, d = 0) => (s === undefined ? d : Number.parseFloat(s));

/** Points along an ellipse arc from a1 to a2 (radians), about (cx, cy). */
function arcPoints(cx: number, cy: number, rx: number, ry: number, phi: number, a1: number, da: number): Pt[] {
  const steps = Math.max(8, Math.ceil((Math.abs(da) * Math.max(rx, ry)) / 0.25));
  const pts: Pt[] = [];
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  for (let i = 1; i <= steps; i++) {
    const a = a1 + (da * i) / steps;
    const x = rx * Math.cos(a);
    const y = ry * Math.sin(a);
    pts.push({ x: cx + x * cos - y * sin, y: cy + x * sin + y * cos });
  }
  return pts;
}

/** SVG's endpoint arc as points, after the conversion in the SVG spec's appendix. */
function endpointArc(p0: Pt, rxIn: number, ryIn: number, deg: number, large: boolean, sweep: boolean, p1: Pt): Pt[] {
  if (p0.x === p1.x && p0.y === p1.y) return [];
  let rx = Math.abs(rxIn);
  let ry = Math.abs(ryIn);
  if (rx === 0 || ry === 0) return [p1];
  const phi = (deg * Math.PI) / 180;
  const cos = Math.cos(phi);
  const sin = Math.sin(phi);
  const dx = (p0.x - p1.x) / 2;
  const dy = (p0.y - p1.y) / 2;
  const x1 = cos * dx + sin * dy;
  const y1 = -sin * dx + cos * dy;
  const lambda = (x1 * x1) / (rx * rx) + (y1 * y1) / (ry * ry);
  if (lambda > 1) {
    rx *= Math.sqrt(lambda);
    ry *= Math.sqrt(lambda);
  }
  const num2 = rx * rx * ry * ry - rx * rx * y1 * y1 - ry * ry * x1 * x1;
  const den = rx * rx * y1 * y1 + ry * ry * x1 * x1;
  let co = Math.sqrt(Math.max(0, num2 / den));
  if (large === sweep) co = -co;
  const cx1 = (co * rx * y1) / ry;
  const cy1 = (-co * ry * x1) / rx;
  const cx = cos * cx1 - sin * cy1 + (p0.x + p1.x) / 2;
  const cy = sin * cx1 + cos * cy1 + (p0.y + p1.y) / 2;
  const angle = (ux: number, uy: number, vx: number, vy: number) =>
    Math.atan2(ux * vy - uy * vx, ux * vx + uy * vy);
  const a1 = angle(1, 0, (x1 - cx1) / rx, (y1 - cy1) / ry);
  let da = angle((x1 - cx1) / rx, (y1 - cy1) / ry, (-x1 - cx1) / rx, (-y1 - cy1) / ry);
  if (!sweep && da > 0) da -= 2 * Math.PI;
  if (sweep && da < 0) da += 2 * Math.PI;
  const pts = arcPoints(cx, cy, rx, ry, phi, a1, da);
  pts[pts.length - 1] = p1;
  return pts;
}

function bezier(pts: Pt[], n = 24): Pt[] {
  const out: Pt[] = [];
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    let ps = pts;
    while (ps.length > 1) {
      const next: Pt[] = [];
      for (let j = 0; j + 1 < ps.length; j++) {
        const a = ps[j] as Pt;
        const b = ps[j + 1] as Pt;
        next.push({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });
      }
      ps = next;
    }
    out.push(ps[0] as Pt);
  }
  return out;
}

/** An SVG path's `d` as polylines, in Tabler's coordinates. */
export function parsePath(d: string): Polyline[] {
  const tokens = d.match(/[a-zA-Z]|-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?/g) ?? [];
  const lines: Polyline[] = [];
  let cur: Polyline | null = null;
  let p: Pt = { x: 0, y: 0 };
  let start: Pt = { x: 0, y: 0 };
  let lastCtrl: Pt | null = null;
  let cmd = "";
  let i = 0;
  const next = () => Number.parseFloat(tokens[i++] as string);
  const push = (pts: Pt[], curve: boolean) => {
    if (!cur) {
      cur = { pts: [p], closed: false, curve: [curve] };
      lines.push(cur);
    }
    for (const q of pts) {
      cur.pts.push(q);
      cur.curve.push(curve);
    }
  };
  while (i < tokens.length) {
    const t = tokens[i] as string;
    if (/[a-zA-Z]/.test(t)) {
      cmd = t;
      i++;
      if (cmd === "z" || cmd === "Z") {
        if (cur) {
          (cur as Polyline).closed = true;
          cur = null;
        }
        p = start;
        lastCtrl = null;
        continue;
      }
    }
    const rel = cmd === cmd.toLowerCase();
    const ox = rel ? p.x : 0;
    const oy = rel ? p.y : 0;
    switch (cmd.toLowerCase()) {
      case "m": {
        p = { x: ox + next(), y: oy + next() };
        start = p;
        cur = null;
        lastCtrl = null;
        cmd = rel ? "l" : "L"; // further pairs are lines
        break;
      }
      case "l": {
        const q = { x: ox + next(), y: oy + next() };
        push([q], false);
        p = q;
        lastCtrl = null;
        break;
      }
      case "h": {
        const q = { x: ox + next(), y: p.y };
        push([q], false);
        p = q;
        lastCtrl = null;
        break;
      }
      case "v": {
        const q = { x: p.x, y: oy + next() };
        push([q], false);
        p = q;
        lastCtrl = null;
        break;
      }
      case "c": {
        const c1 = { x: ox + next(), y: oy + next() };
        const c2 = { x: ox + next(), y: oy + next() };
        const q = { x: ox + next(), y: oy + next() };
        push(bezier([p, c1, c2, q]), true);
        p = q;
        lastCtrl = c2;
        break;
      }
      case "s": {
        const c1 = lastCtrl ? { x: 2 * p.x - lastCtrl.x, y: 2 * p.y - lastCtrl.y } : p;
        const c2 = { x: ox + next(), y: oy + next() };
        const q = { x: ox + next(), y: oy + next() };
        push(bezier([p, c1, c2, q]), true);
        p = q;
        lastCtrl = c2;
        break;
      }
      case "q": {
        const c = { x: ox + next(), y: oy + next() };
        const q = { x: ox + next(), y: oy + next() };
        push(bezier([p, c, q]), true);
        p = q;
        lastCtrl = c;
        break;
      }
      case "t": {
        const c: Pt = lastCtrl ? { x: 2 * p.x - lastCtrl.x, y: 2 * p.y - lastCtrl.y } : p;
        const q = { x: ox + next(), y: oy + next() };
        push(bezier([p, c, q]), true);
        p = q;
        lastCtrl = c;
        break;
      }
      case "a": {
        const rx = next();
        const ry = next();
        const rot = next();
        const large = next() !== 0;
        const sweep = next() !== 0;
        const q = { x: ox + next(), y: oy + next() };
        push(endpointArc(p, rx, ry, rot, large, sweep, q), true);
        p = q;
        lastCtrl = null;
        break;
      }
      default:
        throw new Error(`unsupported path command ${cmd} in ${d}`);
    }
  }
  return lines;
}

function ellipse(cx: number, cy: number, rx: number, ry: number): Polyline {
  const pts = [{ x: cx + rx, y: cy }, ...arcPoints(cx, cy, rx, ry, 0, 0, 2 * Math.PI)];
  return { pts, closed: true, curve: pts.map(() => true) };
}

/** The drawable elements of an icon's SVG source. */
export function parseSvg(svg: string): Shape[] {
  const root = attrs(svg.match(/<svg[^>]*>/)?.[0] ?? "");
  const rootFill = root.fill && root.fill !== "none";
  const rootStroke = root.stroke !== undefined && root.stroke !== "none";
  const shapes: Shape[] = [];
  for (const m of svg.matchAll(/<(path|circle|ellipse|rect|line|polyline|polygon)\b([^>]*)\/?>/g)) {
    const kind = m[1] as string;
    const a = attrs(m[2] as string);
    if (a.stroke === "none" && (a.fill === "none" || (!a.fill && !rootFill))) continue; // Tabler's bounding box
    const fill = a.fill ? a.fill !== "none" : Boolean(rootFill);
    const stroke = a.stroke ? a.stroke !== "none" : rootStroke;
    let lines: Polyline[];
    switch (kind) {
      case "path":
        lines = parsePath(a.d ?? "");
        break;
      case "circle":
        lines = [ellipse(num(a.cx), num(a.cy), num(a.r), num(a.r))];
        break;
      case "ellipse":
        lines = [ellipse(num(a.cx), num(a.cy), num(a.rx), num(a.ry))];
        break;
      case "line":
        lines = [
          {
            pts: [
              { x: num(a.x1), y: num(a.y1) },
              { x: num(a.x2), y: num(a.y2) },
            ],
            closed: false,
            curve: [false, false],
          },
        ];
        break;
      case "rect": {
        const x = num(a.x);
        const y = num(a.y);
        const w = num(a.width);
        const h = num(a.height);
        const r = Math.min(num(a.rx, num(a.ry)), w / 2, h / 2);
        const d = r
          ? `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`
          : `M${x} ${y}h${w}v${h}h${-w}z`;
        lines = parsePath(d);
        break;
      }
      default: {
        const nums = (a.points ?? "").trim().split(/[\s,]+/).map(Number);
        const pts: Pt[] = [];
        for (let j = 0; j + 1 < nums.length; j += 2) pts.push({ x: nums[j] as number, y: nums[j + 1] as number });
        lines = [{ pts, closed: kind === "polygon", curve: pts.map(() => false) }];
      }
    }
    shapes.push({ lines, fill, stroke });
  }
  return shapes;
}

// ---- Rasterising ---------------------------------------------------------

/** A grid of pixels, row by row; true is lit. */
export type Bitmap = boolean[][];

const blank = (): Bitmap => Array.from({ length: GRID }, () => Array<boolean>(GRID).fill(false));

function set(bmp: Bitmap, gx: number, gy: number) {
  const x = gx + CENTRE;
  const y = gy + CENTRE;
  if (x < 0 || y < 0 || x >= GRID || y >= GRID) return;
  (bmp[y] as boolean[])[x] = true;
}

/** A one-pixel line from a to b (grid coordinates from the centre), sampled at cell centres. */
function line(bmp: Bitmap, curveBmp: Bitmap | null, a: Pt, b: Pt) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const plot = (x: number, y: number) => {
    set(bmp, x, y);
    if (curveBmp) set(curveBmp, x, y);
  };
  plot(roundToCentre(a.x), roundToCentre(a.y));
  plot(roundToCentre(b.x), roundToCentre(b.y));
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx === 0) return;
    const [x0, x1] = [Math.min(a.x, b.x), Math.max(a.x, b.x)];
    for (let x = Math.ceil(x0 - 1e-9); x <= Math.floor(x1 + 1e-9); x++) {
      plot(x, roundToCentre(a.y + ((x - a.x) * dy) / dx));
    }
  } else {
    const [y0, y1] = [Math.min(a.y, b.y), Math.max(a.y, b.y)];
    for (let y = Math.ceil(y0 - 1e-9); y <= Math.floor(y1 + 1e-9); y++) {
      plot(roundToCentre(a.x + ((y - a.y) * dx) / dy), y);
    }
  }
}

/** Nonzero winding of the polygons about p. */
function winding(polys: Pt[][], p: Pt): number {
  let w = 0;
  for (const poly of polys) {
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i] as Pt;
      const b = poly[(i + 1) % poly.length] as Pt;
      if (a.y <= p.y) {
        if (b.y > p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) > 0) w++;
      } else if (b.y <= p.y && (b.x - a.x) * (p.y - a.y) - (p.x - a.x) * (b.y - a.y) < 0) w--;
    }
  }
  return w;
}

const lit = (bmp: Bitmap, x: number, y: number) => bmp[y]?.[x] === true;

/**
 * Takes out the doubled pixel at each step of a curve: one lit beside a
 * horizontal and a vertical neighbour that touch diagonally, and nothing else.
 * Without it a one-pixel curve reads as a jagged two-pixel one.
 */
function thinCurves(bmp: Bitmap, curve: Bitmap) {
  for (let y = 0; y < GRID; y++) {
    for (let x = 0; x < GRID; x++) {
      if (!lit(bmp, x, y) || !lit(curve, x, y)) continue;
      const n = [
        [0, -1],
        [1, 0],
        [0, 1],
        [-1, 0],
      ].map(([dx, dy]) => lit(bmp, x + (dx as number), y + (dy as number)));
      const diag = [
        [1, -1],
        [1, 1],
        [-1, 1],
        [-1, -1],
      ].map(([dx, dy]) => lit(bmp, x + (dx as number), y + (dy as number)));
      const count = n.filter(Boolean).length + diag.filter(Boolean).length;
      if (count !== 2) continue;
      // an L: neighbours i and i+1 (clockwise) both lit, so they touch diagonally
      for (let i = 0; i < 4; i++) {
        if (n[i] && n[(i + 1) % 4]) {
          (bmp[y] as boolean[])[x] = false;
          break;
        }
      }
    }
  }
}

/** An icon's SVG source as pixels. */
export function rasterise(svg: string): Bitmap {
  const bmp = blank();
  const curve = blank();
  for (const shape of parseSvg(svg)) {
    const lines = shape.lines.map((l) => ({ ...l, pts: l.pts.map((p) => ({ x: toGrid(p.x), y: toGrid(p.y) })) }));
    if (shape.fill) {
      const polys = lines.map((l) => l.pts);
      for (let y = -CENTRE; y <= CENTRE; y++) {
        for (let x = -CENTRE; x <= CENTRE; x++) if (winding(polys, { x, y }) !== 0) set(bmp, x, y);
      }
    }
    if (shape.stroke) {
      for (const l of lines) {
        const n = l.pts.length;
        if (n === 1) set(bmp, roundToCentre((l.pts[0] as Pt).x), roundToCentre((l.pts[0] as Pt).y));
        for (let i = 1; i < n; i++) line(bmp, l.curve[i] ? curve : null, l.pts[i - 1] as Pt, l.pts[i] as Pt);
        if (l.closed && n > 1) line(bmp, null, l.pts[n - 1] as Pt, l.pts[0] as Pt);
      }
    }
  }
  thinCurves(bmp, curve);
  return bmp;
}

/** A bitmap as rows of `#` (lit) and `.`, the form the app's glyphs are kept in. */
export const toRows = (bmp: Bitmap): string[] => bmp.map((row) => row.map((on) => (on ? "#" : ".")).join(""));
