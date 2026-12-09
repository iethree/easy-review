/**
 * A context menu the page asks the main process to show as a native one: a
 * row's Approve, Archive and Review menu. The page sends plain data; a
 * picked item's id goes back to it. The page is ours, but the main process
 * checks what crosses the bridge all the same.
 */

import type { MenuItemConstructorOptions } from "electron";

export type MenuSpec =
  | { type: "separator" }
  | {
      type?: "item";
      /** Sent back when it's picked. Leave it out on an item with a submenu. */
      id?: string;
      label: string;
      enabled?: boolean;
      /** Draws a check mark beside it. */
      checked?: boolean;
      /** Shown, not registered: the page handles its own keys. */
      accelerator?: string;
      submenu?: MenuSpec[];
    };

const MAX_ITEMS = 60;
const MAX_DEPTH = 3;

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

/** The menu, or null when the page sent something that isn't one. */
export function parseMenu(input: unknown, depth = 0): MenuSpec[] | null {
  if (!Array.isArray(input) || input.length === 0 || input.length > MAX_ITEMS || depth >= MAX_DEPTH) return null;
  const items: MenuSpec[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") return null;
    const { type, id, label, enabled, checked, accelerator, submenu } = raw as Record<string, unknown>;
    if (type === "separator") {
      items.push({ type: "separator" });
      continue;
    }
    if (typeof label !== "string" || !label.trim()) return null;
    if (type !== undefined && type !== "item") return null;
    if (id !== undefined && (typeof id !== "string" || !id || id.length > 200)) return null;
    const item: MenuSpec = { label: clip(label.trim(), 80) };
    if (typeof id === "string") item.id = id;
    if (typeof enabled === "boolean") item.enabled = enabled;
    if (typeof checked === "boolean") item.checked = checked;
    if (typeof accelerator === "string" && accelerator.length <= 40) item.accelerator = accelerator;
    if (submenu !== undefined) {
      const sub = parseMenu(submenu, depth + 1);
      if (!sub) return null;
      item.submenu = sub;
    }
    items.push(item);
  }
  return items;
}

/** Electron's template for the menu, calling `pick` with an item's id when it's chosen. */
export function menuTemplate(items: MenuSpec[], pick: (id: string) => void): MenuItemConstructorOptions[] {
  return items.map((item): MenuItemConstructorOptions => {
    if (item.type === "separator") return { type: "separator" };
    const { id, label, enabled, checked, accelerator, submenu } = item;
    return {
      label,
      enabled: enabled ?? true,
      ...(checked !== undefined && { type: "checkbox", checked }),
      ...(accelerator && { accelerator, registerAccelerator: false }),
      ...(submenu ? { submenu: menuTemplate(submenu, pick) } : id ? { click: () => pick(id) } : {}),
    };
  });
}
