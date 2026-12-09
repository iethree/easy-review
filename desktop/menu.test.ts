import { expect, test } from "bun:test";
import { menuTemplate, parseMenu } from "./menu.ts";

test("a menu is items, separators and submenus", () => {
  const menu = [
    { id: "approve", label: "Approve…", accelerator: "Enter" },
    { type: "separator" },
    { label: "Review", submenu: [{ id: "review:a", label: " Security ", checked: true, enabled: false }] },
  ];
  expect(parseMenu(menu)).toEqual([
    { id: "approve", label: "Approve…", accelerator: "Enter" },
    { type: "separator" },
    { label: "Review", submenu: [{ id: "review:a", label: "Security", checked: true, enabled: false }] },
  ]);
});

test("anything else from the page is ignored", () => {
  expect(parseMenu(null)).toBeNull();
  expect(parseMenu([])).toBeNull();
  expect(parseMenu("x")).toBeNull();
  expect(parseMenu([{ id: "x", label: "  " }])).toBeNull();
  expect(parseMenu([{ id: 7, label: "x" }])).toBeNull();
  expect(parseMenu([{ type: "radio", label: "x" }])).toBeNull();
  expect(parseMenu([{ label: "x", submenu: [] }])).toBeNull();
  expect(parseMenu(Array.from({ length: 61 }, (_, i) => ({ id: `${i}`, label: "x" })))).toBeNull();
  const deep = { label: "a", submenu: [{ label: "b", submenu: [{ label: "c", submenu: [{ id: "d", label: "d" }] }] }] };
  expect(parseMenu([deep])).toBeNull();
});

test("the template calls back with the id of the item picked", () => {
  const picked: string[] = [];
  const template = menuTemplate(
    [
      { id: "archive", label: "Archive", accelerator: "Shift+H" },
      { label: "Review", submenu: [{ id: "review:a", label: "Security", checked: false }] },
    ],
    (id) => picked.push(id),
  );
  expect(template[0]).toMatchObject({ label: "Archive", accelerator: "Shift+H", registerAccelerator: false });
  const sub = template[1]?.submenu as { click?: () => void; type?: string; checked?: boolean }[];
  expect(sub[0]).toMatchObject({ type: "checkbox", checked: false });
  (template[0] as { click: () => void }).click();
  sub[0]?.click?.();
  expect(picked).toEqual(["archive", "review:a"]);
});
