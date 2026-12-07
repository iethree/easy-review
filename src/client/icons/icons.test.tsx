import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { IconCheck, IconRobot } from "./index.ts";
import { dotPath, embolden, pixels, solidPath } from "./pixelIcon.tsx";
import { RASTER } from "./raster.generated.ts";
import { TUNED } from "./tuned.ts";

test("every glyph is 15 × 15 pixels of # and .", () => {
  for (const [name, rows] of [...Object.entries(RASTER), ...Object.entries(TUNED)]) {
    expect({ name, rows: rows.length }).toEqual({ name, rows: 15 });
    for (const row of rows ?? []) expect({ name, row }).toEqual({ name, row: expect.stringMatching(/^[#.]{15}$/) });
  }
});

test("a tuned glyph is one the raster has", () => {
  for (const name of Object.keys(TUNED)) expect(Object.keys(RASTER)).toContain(name);
});

test("solid pixels join each run in a row into one rectangle", () => {
  expect(solidPath(["##.#", "...."])).toBe("M0 0h2v1h-2zM3 0h1v1h-1z");
});

test("dots are each a square, smaller than its cell", () => {
  expect(pixels([".#", "#."])).toEqual([
    [1, 0],
    [0, 1],
  ]);
  expect(dotPath(["#"])).toBe("M0.167 0.167h0.667v0.667h-0.667z");
});

test("bold doubles every pixel to its right", () => {
  expect(embolden(["#..#", ".#.."])).toEqual(["##.##", ".##.."]);
});

test("an icon takes Tabler's props", () => {
  const html = renderToStaticMarkup(<IconCheck size={14} color="red" className="x" aria-label="done" />);
  expect(html).toContain('width="14"');
  expect(html).toContain('fill="red"');
  expect(html).toContain('shape-rendering="crispEdges"');
  expect(html).toContain('class="er-icon er-icon-IconCheck x"');
  expect(html).toContain('aria-label="done"');
  expect(html).toContain('viewBox="-0.5 -0.5 16 16"');
});

test("a thick stroke draws bold, and a big icon draws dots", () => {
  expect(renderToStaticMarkup(<IconRobot size={14} stroke={3} />)).toContain('viewBox="0 -0.5 16 16"');
  const small = renderToStaticMarkup(<IconRobot size={14} />);
  const big = renderToStaticMarkup(<IconRobot size={38} />);
  expect(small).not.toContain(".167");
  expect(big).toContain(".167");
});
