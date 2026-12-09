/**
 * The bridge between the app window and the main process. It runs before the
 * page's own scripts, in a separate JavaScript world that shares the DOM.
 *
 * Plain CommonJS, not TypeScript: a sandboxed preload can't be an ES module,
 * and it is too small to be worth a build step.
 */

const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("easyReviewDesktop", {
  platform: process.platform,
  /** The system accent colour, #rrggbb, or "" (index.html applies it). */
  accentColor: ipcRenderer.sendSync("accent-color"),
  /** The page's colour scheme setting: "light", "dark" or "auto". */
  setAppearance(scheme) {
    ipcRenderer.send("appearance", scheme);
  },
  /** Show a native menu; resolves to the id of the item picked, or null. */
  popupMenu(items) {
    return ipcRenderer.invoke("popup-menu", items);
  },
  /** Menu commands (settings, refresh, help). Returns an unsubscribe function. */
  onCommand(callback) {
    const listener = (_event, name) => callback(name);
    ipcRenderer.on("command", listener);
    return () => ipcRenderer.removeListener("command", listener);
  },
  /** Post a macOS notification: { id, title, body }. */
  notify(notice) {
    ipcRenderer.send("notify", notice);
  },
  /** A notification was clicked; gets its id. Returns an unsubscribe function. */
  onNotificationClick(callback) {
    const listener = (_event, id) => callback(id);
    ipcRenderer.on("notification-click", listener);
    return () => ipcRenderer.removeListener("notification-click", listener);
  },
});

// Window state the stylesheet adapts to: the traffic lights vanish in full
// screen, and macOS dims a window's toolbar while another window is in front.
ipcRenderer.on("fullscreen", (_event, value) => {
  document.documentElement.toggleAttribute("data-fullscreen", value);
});
// The accent colour changed in System Settings.
ipcRenderer.on("accent-color", (_event, value) => {
  const root = document.documentElement;
  if (value) root.style.setProperty("--er-system-accent", value);
  root.toggleAttribute("data-accent", Boolean(value));
});
window.addEventListener("blur", () => document.documentElement.setAttribute("data-inactive", ""));
window.addEventListener("focus", () => document.documentElement.removeAttribute("data-inactive"));
