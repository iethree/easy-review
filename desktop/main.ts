/**
 * easy-review as a desktop app, for macOS and Linux: Electron's main process.
 *
 * It starts the server (see server.ts), serves it to the window through the
 * easy-review:// scheme (see proxy.ts), and supplies what a web page can't:
 * a native title bar, menus, a context menu, and links that open in your
 * browser instead of in the app.
 *
 * `bun run desktop` runs it from source; `bun run desktop:build` packages it.
 */

import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
  ipcMain,
  Menu,
  type MenuItemConstructorOptions,
  nativeTheme,
  Notification,
  protocol,
  screen,
  shell,
  systemPreferences,
} from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { menuTemplate, parseMenu } from "./menu.ts";
import { parseNotice } from "./notice.ts";
import { APP_ORIGIN, forward, SCHEME } from "./proxy.ts";
import { type RunningServer, type ServerCommand, startServer } from "./server.ts";
import { resolvePath } from "./shellPath.ts";
import { checkForUpdates } from "./updater.ts";

const isMac = process.platform === "darwin";
/** Set by scripts/desktop.ts when running from source. */
const devRoot = process.env.EASY_REVIEW_DEV_ROOT;

// Must happen before the app is ready: a standard, secure scheme gets its
// own origin, localStorage and fetch, like https.
protocol.registerSchemesAsPrivileged([
  {
    scheme: SCHEME,
    privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
  },
]);

let server: RunningServer | null = null;
let window: BrowserWindow | null = null;
let quitting = false;

function serverCommand(): ServerCommand {
  if (devRoot) {
    return { command: process.env.EASY_REVIEW_BUN ?? "bun", args: ["main.ts"], cwd: devRoot };
  }
  // Not the project directory: Bun loads a .env from its working directory,
  // and the app has no business reading one from wherever it was opened.
  return { command: join(process.resourcesPath, "server", "easy-review"), args: [], cwd: app.getPath("userData") };
}

function isExternal(url: string): boolean {
  return url.startsWith("https://") || url.startsWith("http://") || url.startsWith("mailto:");
}

// --- Window size and position, kept between launches -----------------------

type Bounds = { x: number; y: number; width: number; height: number };

const boundsFile = () => join(app.getPath("userData"), "window.json");

function savedBounds(): Bounds | undefined {
  try {
    const b = JSON.parse(readFileSync(boundsFile(), "utf8")) as Bounds;
    // Only if it still lands on a screen: displays come and go.
    const area = screen.getDisplayMatching(b).workArea;
    const visible =
      b.x < area.x + area.width && b.x + b.width > area.x && b.y < area.y + area.height && b.y + b.height > area.y;
    return visible ? b : undefined;
  } catch {
    return undefined;
  }
}

function saveBounds(win: BrowserWindow) {
  try {
    writeFileSync(boundsFile(), JSON.stringify(win.getNormalBounds()));
  } catch {
    // Not worth interrupting a quit over.
  }
}

// --- The window ------------------------------------------------------------

function send(channel: string, value: unknown) {
  window?.webContents.send(channel, value);
}

function createWindow() {
  const win = new BrowserWindow({
    width: 1440,
    height: 900,
    ...savedBounds(),
    minWidth: 760,
    minHeight: 480,
    show: false,
    title: "easy-review",
    // The page's top bar becomes the title bar, with the traffic lights
    // inset into it, level with its tabs (see [data-desktop] in app.css).
    titleBarStyle: isMac ? "hiddenInset" : "default",
    trafficLightPosition: { x: 18, y: 20 },
    // On a Mac, the title bar and the gaps between the panes show the
    // desktop through them, frosted, as Finder's and Mail's do; the page
    // leaves them clear (see [data-desktop="darwin"] in app.css).
    ...(isMac
      ? { vibrancy: "under-window", visualEffectState: "followWindow", backgroundColor: "#00000000" }
      : { backgroundColor: nativeTheme.shouldUseDarkColors ? "#242424" : "#ffffff" }),
    webPreferences: {
      // Beside main.cjs, in the app. Not __dirname: Bun's bundler bakes in the
      // source directory, which the packaged app doesn't have.
      preload: join(app.getAppPath(), "preload.cjs"),
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      spellcheck: true,
    },
  });
  window = win;

  win.once("ready-to-show", () => win.show());
  win.on("close", () => saveBounds(win));
  win.on("closed", () => {
    if (window === win) window = null;
  });
  win.on("enter-full-screen", () => send("fullscreen", true));
  win.on("leave-full-screen", () => send("fullscreen", false));

  // Links open in your browser. The app only ever shows its own pages.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isExternal(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
  win.webContents.on("will-navigate", (event, url) => {
    if (url.startsWith(`${APP_ORIGIN}/`)) return;
    event.preventDefault();
    if (isExternal(url)) void shell.openExternal(url);
  });
  // A native app doesn't zoom when you pinch the trackpad.
  win.webContents.on("did-finish-load", () => void win.webContents.setVisualZoomLevelLimits(1, 1));
  win.webContents.on("context-menu", (_event, params) => {
    const items: MenuItemConstructorOptions[] = [];
    if (params.linkURL && isExternal(params.linkURL)) {
      items.push(
        { label: "Open Link in Browser", click: () => void shell.openExternal(params.linkURL) },
        { label: "Copy Link", click: () => clipboard.writeText(params.linkURL) },
        { type: "separator" },
      );
    }
    if (params.isEditable) {
      items.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" }, { role: "selectAll" });
    } else if (params.selectionText) {
      items.push({ role: "copy" });
    }
    if (devRoot) {
      items.push({ type: "separator" }, { label: "Inspect Element", click: () => win.webContents.inspectElement(params.x, params.y) });
    }
    while (items.at(-1)?.type === "separator") items.pop();
    if (items.length > 0) Menu.buildFromTemplate(items).popup({ window: win });
  });

  void win.loadURL(`${APP_ORIGIN}/`);
}

function showWindow() {
  if (!window) createWindow();
  else {
    if (window.isMinimized()) window.restore();
    window.focus();
  }
}

// --- Notifications ---------------------------------------------------------

/** Held until dismissed: one that's garbage-collected loses its click handler. */
const posted = new Set<Notification>();

ipcMain.on("notify", (event, input: unknown) => {
  // Only from the app's own page.
  if (!event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`)) return;
  const notice = parseNotice(input);
  if (!notice || !Notification.isSupported()) return;

  const notification = new Notification({ title: notice.title, body: notice.body });
  posted.add(notification);
  notification.on("click", () => {
    posted.delete(notification);
    showWindow();
    // A window opened just now is still loading; it asks for the review once it has.
    const deliver = () => send("notification-click", notice.id);
    if (window?.webContents.isLoading()) window.webContents.once("did-finish-load", deliver);
    else deliver();
  });
  notification.on("close", () => posted.delete(notification));
  notification.show();
});

// --- Appearance ------------------------------------------------------------

const fromApp = (event: IpcMainEvent | IpcMainInvokeEvent) =>
  event.senderFrame?.url.startsWith(`${APP_ORIGIN}/`) ?? false;

// The page's colour scheme setting, so the window's frosted glass, the menus
// and the scroll bars match the page and not just the system.
ipcMain.on("appearance", (event, scheme: unknown) => {
  if (!fromApp(event)) return;
  if (scheme === "light" || scheme === "dark") nativeTheme.themeSource = scheme;
  else if (scheme === "auto") nativeTheme.themeSource = "system";
});

/** The accent colour chosen in System Settings, as #rrggbb; empty elsewhere. */
function accentColor(): string {
  if (!isMac) return "";
  const hex = systemPreferences.getAccentColor();
  return /^[0-9a-f]{6}/i.test(hex) ? `#${hex.slice(0, 6)}` : "";
}

ipcMain.on("accent-color", (event) => {
  event.returnValue = fromApp(event) ? accentColor() : "";
});

// --- Context menus the page asks for ----------------------------------------

// A row's menu, as a native one. Only one is ever open, so the page waits for
// one answer: the id picked, or null when it closed with nothing picked.
ipcMain.handle("popup-menu", (event, input: unknown) => {
  const items = fromApp(event) ? parseMenu(input) : null;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!items || !win) return null;
  return new Promise<string | null>((resolve) => {
    let picked: string | null = null;
    const menu = Menu.buildFromTemplate(
      menuTemplate(items, (id) => {
        picked = id;
        resolve(id);
      }),
    );
    // On macOS the menu closes before the item's click arrives.
    menu.popup({ window: win, callback: () => setTimeout(() => resolve(picked), 50) });
  });
});

// --- Menus -----------------------------------------------------------------

function buildMenu() {
  const command = (name: string) => () => {
    showWindow();
    send("command", name);
  };
  const template: MenuItemConstructorOptions[] = [
    ...(isMac
      ? [
          {
            label: app.name,
            submenu: [
              { role: "about" },
              { label: "Check for Updates…", click: () => void checkForUpdates({ manual: true }) },
              { type: "separator" },
              { label: "Settings…", accelerator: "Cmd+,", click: command("settings") },
              { label: "Reviewers…", accelerator: "Cmd+Shift+,", click: command("reviewers") },
              { type: "separator" },
              { role: "services" },
              { type: "separator" },
              { role: "hide" },
              { role: "hideOthers" },
              { role: "unhide" },
              { type: "separator" },
              { role: "quit" },
            ],
          } satisfies MenuItemConstructorOptions,
        ]
      : [
          // Elsewhere, there's no app menu: what it holds goes in File and Help.
          {
            label: "File",
            submenu: [
              { label: "Settings…", accelerator: "Ctrl+,", click: command("settings") },
              { label: "Reviewers…", accelerator: "Ctrl+Shift+,", click: command("reviewers") },
              { type: "separator" },
              { role: "quit" },
            ],
          } satisfies MenuItemConstructorOptions,
        ]),
    // Without an Edit menu, macOS gives text fields no copy and paste.
    { role: "editMenu" },
    {
      label: "View",
      submenu: [
        { label: "Refresh from GitHub", accelerator: "CmdOrCtrl+R", click: command("refresh") },
        { label: "Reload Window", accelerator: "CmdOrCtrl+Alt+R", role: "reload" },
        ...(devRoot ? [{ role: "toggleDevTools" } satisfies MenuItemConstructorOptions] : []),
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
    {
      role: "help",
      submenu: [
        { label: "Keyboard Shortcuts", accelerator: "CmdOrCtrl+/", click: command("help") },
        ...(isMac
          ? []
          : ([
              { type: "separator" },
              { label: "Check for Updates…", click: () => void checkForUpdates({ manual: true }) },
            ] satisfies MenuItemConstructorOptions[])),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

// --- Lifecycle -------------------------------------------------------------

async function start() {
  // Finder gives an app launchd's bare PATH; the server needs your shell's to
  // find gh, git and claude. From a terminal, the PATH is already right.
  const env = { ...process.env } as Record<string, string>;
  if (app.isPackaged) env.PATH = await resolvePath(process.env.PATH);

  try {
    server = await startServer(serverCommand(), env);
  } catch (err) {
    dialog.showErrorBox("easy-review couldn't start", err instanceof Error ? err.message : String(err));
    app.exit(1);
    return;
  }

  const running = server;
  running.child.on("exit", () => {
    if (quitting) return;
    dialog.showErrorBox("easy-review stopped", `The server exited unexpectedly.\n\n${running.output().trim()}`);
    app.exit(1);
  });

  protocol.handle(SCHEME, (request) => forward(request, running.origin));
  // A packaged app has its icon in the bundle; from source, Electron's own
  // would be in the Dock.
  if (devRoot && isMac) app.dock?.setIcon(join(devRoot, "desktop/icon.png"));
  buildMenu();
  createWindow();
  if (isMac) {
    systemPreferences.subscribeNotification("AppleColorPreferencesChangedNotification", () =>
      send("accent-color", accentColor()),
    );
  }

  // Once the window is up, look for a newer release; say nothing if there
  // isn't one. Only a packaged app has a version to compare.
  if (app.isPackaged) setTimeout(() => void checkForUpdates({ manual: false }), 5_000);
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", showWindow);
  app.on("activate", () => {
    if (server) showWindow();
  });
  // macOS apps stay open with no windows; everywhere else, closing is quitting.
  app.on("window-all-closed", () => {
    if (!isMac) app.quit();
  });
  app.on("before-quit", () => {
    quitting = true;
  });
  app.on("will-quit", () => server?.stop());
  void app.whenReady().then(start);
}
