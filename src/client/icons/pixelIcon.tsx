import type { ComponentProps, ReactElement } from "react";

/**
 * The app's icons are pixel art: each is a square of pixels (`#` lit, `.`
 * not) drawn as one path of square dots, in `currentColor`, with crisp edges.
 * Small, they are solid pixels; from DOT_MATRIX_FROM px up there is room for
 * a gap between dots, and they read as a dot-matrix display, like the
 * loader's (see DotMatrixEq).
 *
 * They take the props Tabler's icons took, so they swap in for them.
 */
export type IconProps = Omit<ComponentProps<"svg">, "stroke"> & {
  /** Width and height; a number is px. */
  size?: number | string;
  /** Tabler's stroke width. Above BOLD_STROKE the glyph is drawn bold, a pixel wider. */
  stroke?: number | string;
  color?: string;
  title?: string;
};

export type Icon = ((props: IconProps) => ReactElement) & { displayName?: string };

/** From this size in px the dots have gaps between them. */
export const DOT_MATRIX_FROM = 24;
/** A dot's side, as a share of the pitch from one dot to the next: the loader's two thirds. */
const DOT = 2 / 3;
/** Tabler stroke widths above this draw bold. */
const BOLD_STROKE = 2.4;

/** A glyph's lit pixels as [x, y]. */
export function pixels(rows: readonly string[]): [number, number][] {
  const out: [number, number][] = [];
  rows.forEach((row, y) => {
    for (let x = 0; x < row.length; x++) if (row[x] === "#") out.push([x, y]);
  });
  return out;
}

/** Bold: every pixel doubled to its right, so strokes are two wide. */
export const embolden = (rows: readonly string[]): string[] =>
  rows.map((row) => `${row}.`.replace(/./g, (c, x: number) => (c === "#" || row[x - 1] === "#" ? "#" : ".")));

/** Solid pixels: each run of lit pixels in a row as one rectangle. */
export function solidPath(rows: readonly string[]): string {
  let d = "";
  rows.forEach((row, y) => {
    for (const m of row.matchAll(/#+/g)) d += `M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`;
  });
  return d;
}

/** Dots: each lit pixel as a square a little smaller than its cell. */
export function dotPath(rows: readonly string[]): string {
  const side = +DOT.toFixed(3);
  const inset = +((1 - DOT) / 2).toFixed(3);
  return pixels(rows)
    .map(([x, y]) => `M${x + inset} ${y + inset}h${side}v${side}h-${side}z`)
    .join("");
}

/** An icon component drawing `rows`. */
export function pixelIcon(rows: readonly string[], name: string): Icon {
  const width = rows[0]?.length ?? 0;
  const height = rows.length;
  const bold = embolden(rows);
  // Each path is built the first time it's drawn, then kept.
  const paths = new Map<string, string>();
  const path = (isBold: boolean, dotted: boolean) => {
    const key = `${isBold}${dotted}`;
    let d = paths.get(key);
    if (d === undefined) {
      const r = isBold ? bold : rows;
      d = dotted ? dotPath(r) : solidPath(r);
      paths.set(key, d);
    }
    return d;
  };
  // A square view, one pixel bigger than the glyph, with the glyph in the middle.
  const side = Math.max(width, height) + 1;
  const viewBox = (isBold: boolean) =>
    `${isBold ? 0 : (width - side) / 2} ${(height - side) / 2} ${side} ${side}`;

  const Glyph: Icon = ({ size = 24, stroke, color, title, className, ...rest }) => {
    const isBold = Number(stroke) > BOLD_STROKE;
    const dotted = typeof size === "number" && size >= DOT_MATRIX_FROM;
    // Decoration, unless it's given a name: then it's an image by that name.
    const named = Boolean(title || rest["aria-label"] || rest["aria-labelledby"]);
    return (
      // biome-ignore lint/a11y/noSvgWithoutTitle: hidden unless named, by a title or an aria-label
      <svg
        aria-hidden={named ? undefined : true}
        role={named ? "img" : undefined}
        xmlns="http://www.w3.org/2000/svg"
        width={size}
        height={size}
        viewBox={viewBox(isBold)}
        fill={color ?? "currentColor"}
        shapeRendering="crispEdges"
        className={`er-icon er-icon-${name}${className ? ` ${className}` : ""}`}
        {...rest}
      >
        {title ? <title>{title}</title> : null}
        <path d={path(isBold, dotted)} />
      </svg>
    );
  };
  Glyph.displayName = name;
  return Glyph;
}
