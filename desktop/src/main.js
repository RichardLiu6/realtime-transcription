// ABL Translate desktop app: a shell around the live site (same idea as the
// Capacitor app in mobile/), adding what a browser tab can't do:
// - system audio: the page's getDisplayMedia (收音来源 = 会议标签页 + 麦克风)
//   is answered here with a screen + system-audio loopback, so the Zoom /
//   Lark / Teams desktop apps are heard; no picker
// - floating captions: the page's window.open(…, "abl-captions") becomes a
//   frameless, transparent overlay on top of everything, full-screen apps too
// - auto-update from GitHub Releases (packaged builds)

const { app, BrowserWindow, desktopCapturer, dialog, Menu, session, shell, systemPreferences } = require("electron");
const path = require("node:path");
const { loadState, saveState } = require("./state");
const { setupUpdates } = require("./updates");

const SITE = new URL(process.env.ABL_URL || "https://translate.americanbestlife.com");
const CAPTION_WINDOW = "abl-captions";
// The login cookie (15 days) lives here, on disk
const PARTITION = "persist:abl";
const isMac = process.platform === "darwin";

if (!app.requestSingleInstanceLock()) {
  app.quit();
}

let mainWindow = null;
let captionWindow = null;
const state = loadState();

const sameSite = (url) => {
  try {
    return new URL(url).origin === SITE.origin;
  } catch {
    return false;
  }
};

// 用 Lark 登录 goes through the ABL platform and Lark's sign-in pages: the
// main window may navigate there (and back), so the login lands in the app
const SIGN_IN_HOSTS = [/^ai\.americanbestlife\.com$/, /(^|\.)larksuite\.com$/];
const signInPage = (url) => {
  try {
    const u = new URL(url);
    return u.protocol === "https:" && SIGN_IN_HOSTS.some((re) => re.test(u.hostname));
  } catch {
    return false;
  }
};

function openExternal(url) {
  if (/^(https?|mailto):/i.test(url)) shell.openExternal(url);
}

// Bounds saved on screen: reuse them only if they still overlap a display
function onScreen(bounds) {
  if (!bounds) return null;
  const { screen } = require("electron");
  const visible = screen.getAllDisplays().some(({ workArea: a }) =>
    bounds.x < a.x + a.width - 40 && bounds.x + bounds.width > a.x + 40 && bounds.y < a.y + a.height - 40 && bounds.y + bounds.height > a.y
  );
  return visible ? bounds : null;
}

function rememberBounds(win, key) {
  let timer = null;
  const save = () => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      if (win.isDestroyed() || win.isMinimized() || win.isFullScreen()) return;
      state[key] = win.getBounds();
      saveState(state);
    }, 400);
  };
  win.on("move", save);
  win.on("resize", save);
}

// ---------------------------------------------------------------- web view

function webPreferences() {
  return {
    partition: PARTITION,
    preload: path.join(__dirname, "preload.js"),
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    spellcheck: false,
    // Recording and the live captions must keep running behind Zoom
    backgroundThrottling: false,
    additionalArguments: [`--abl-desktop-version=${app.getVersion()}`],
  };
}

function setupSession() {
  const ses = session.fromPartition(PARTITION);

  // Microphone, the share (system audio), notifications, clipboard: for the
  // site only
  const allowed = new Set(["media", "display-capture", "notifications", "clipboard-sanitized-write", "clipboard-read", "fullscreen", "speaker-selection"]);
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    callback(allowed.has(permission) && sameSite(details.requestingUrl || wc.getURL()));
  });
  ses.setPermissionCheckHandler((wc, permission, origin) => allowed.has(permission) && sameSite(origin || wc?.getURL() || ""));

  // getDisplayMedia → the whole screen with system audio. The page asks for
  // a browser tab (its browser code), but in the app the meeting is another
  // program, so the system sound is what it wants. The video is never used.
  ses.setDisplayMediaRequestHandler(
    async (request, callback) => {
      try {
        if (!sameSite(request.securityOrigin || request.frame?.url || "")) return callback({});
        if (isMac && !(await screenAccessGranted())) return callback({});
        const sources = await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } });
        if (sources.length === 0) return callback({});
        const { screen } = require("electron");
        const primary = String(screen.getPrimaryDisplay().id);
        const source = sources.find((s) => s.display_id === primary) || sources[0];
        // "loopback": Windows (WASAPI) and macOS 13+ (ScreenCaptureKit; on
        // 14.2+ the CoreAudio tap, Electron 39+). Without audio requested the
        // page gets none and says so.
        console.log(`[display-media] ${source.name}${request.audioRequested ? " + system audio" : ""}`);
        callback(request.audioRequested ? { video: source, audio: "loopback" } : { video: source });
      } catch (error) {
        console.error("[display-media]", error);
        callback({});
      }
    },
    // macOS 15+ could show the system picker instead; we don't: the page
    // wants the sound, not a choice of windows
    { useSystemPicker: false }
  );
  return ses;
}

// macOS: screen recording is what lets the app capture system audio (one
// permission, "Screen & System Audio Recording" on macOS 15). It can't be
// requested in code: the first capture adds the app to the list, the user
// switches it on and restarts the app.
async function screenAccessGranted() {
  const status = systemPreferences.getMediaAccessStatus("screen");
  if (status === "granted") return true;
  const zh = app.getLocale().startsWith("zh");
  const { response } = await dialog.showMessageBox(mainWindow ?? undefined, {
    type: "info",
    buttons: zh ? ["打开系统设置", "取消"] : ["Open System Settings", "Cancel"],
    defaultId: 0,
    cancelId: 1,
    message: zh ? "需要“屏幕与系统录音”权限" : "Screen & System Audio Recording is needed",
    detail: zh
      ? "要收到 Zoom、飞书、Teams 等会议软件的声音，请在 系统设置 → 隐私与安全性 → 屏幕与系统录音 中打开 ABL Translate，然后重新打开本应用。只取声音，画面不会被保存或上传。"
      : "To hear Zoom, Lark, Teams and other meeting apps, switch on ABL Translate in System Settings → Privacy & Security → Screen & System Audio Recording, then reopen the app. Only the sound is used; the picture is never stored or sent.",
  });
  if (response === 0) {
    shell.openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture");
  }
  return false;
}

// ---------------------------------------------------------------- captions

function captionWindowOptions() {
  const saved = onScreen(state.captionBounds);
  return {
    ...(saved ?? { width: 900, height: 180 }),
    minWidth: 320,
    minHeight: 90,
    frame: false,
    transparent: true,
    backgroundColor: "#00000000",
    hasShadow: false,
    resizable: true,
    movable: true,
    minimizable: false,
    maximizable: false,
    fullscreenable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    title: "ABL Translate",
    // macOS: an NSPanel, which can float over other apps' full-screen Spaces
    ...(isMac ? { type: "panel" } : {}),
    // Same process and preload as the page: it renders into this window
    // with a React portal, so it must stay reachable from the opener
    webPreferences: webPreferences(),
  };
}

function setupCaptionWindow(win) {
  captionWindow = win;
  // Over full-screen Zoom / Keynote and on every Space / virtual desktop
  win.setAlwaysOnTop(true, "screen-saver");
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  if (isMac) win.setWindowButtonVisibility?.(false);
  rememberBounds(win, "captionBounds");
  win.on("closed", () => {
    if (captionWindow === win) captionWindow = null;
  });
}

// ---------------------------------------------------------------- windows

function guardNavigation(contents) {
  contents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === CAPTION_WINDOW && (url === "about:blank" || sameSite(url))) {
      // One caption window: the page focuses an open one itself; a second
      // open replaces the old window
      if (captionWindow && !captionWindow.isDestroyed()) captionWindow.close();
      return { action: "allow", overrideBrowserWindowOptions: captionWindowOptions() };
    }
    // The site's own pages (a saved meeting opened from the status bar)
    // stay in the app, where the login is; everything else goes to the
    // system browser
    if (sameSite(url)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: { width: 1100, height: 800, autoHideMenuBar: true, webPreferences: webPreferences() },
      };
    }
    openExternal(url);
    return { action: "deny" };
  });

  contents.on("did-create-window", (win, { frameName }) => {
    if (frameName === CAPTION_WINDOW) setupCaptionWindow(win);
  });

  contents.on("will-navigate", (event, url) => {
    if (sameSite(url) || signInPage(url)) return;
    event.preventDefault();
    openExternal(url);
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
}

function createMainWindow() {
  const saved = onScreen(state.mainBounds);
  mainWindow = new BrowserWindow({
    ...(saved ?? { width: 1280, height: 860 }),
    minWidth: 380,
    minHeight: 500,
    title: "ABL Translate",
    backgroundColor: "#ffffff",
    show: false,
    autoHideMenuBar: true,
    webPreferences: webPreferences(),
  });
  if (state.mainMaximized) mainWindow.maximize();
  rememberBounds(mainWindow, "mainBounds");
  mainWindow.on("maximize", () => saveState(Object.assign(state, { mainMaximized: true })));
  mainWindow.on("unmaximize", () => saveState(Object.assign(state, { mainMaximized: false })));
  mainWindow.once("ready-to-show", () => mainWindow.show());
  mainWindow.on("closed", () => {
    mainWindow = null;
    // The captions belong to the page
    if (captionWindow && !captionWindow.isDestroyed()) captionWindow.close();
  });

  // Offline / unreachable: a small retry page instead of a blank window
  mainWindow.webContents.on("did-fail-load", (_e, code, desc, url, isMainFrame) => {
    if (!isMainFrame || code === -3 /* aborted */) return;
    mainWindow.loadFile(path.join(__dirname, "offline.html"), { query: { url: url || SITE.href, error: desc } });
  });

  mainWindow.loadURL(SITE.href);
}

function buildMenu() {
  const zh = app.getLocale().startsWith("zh");
  const template = [
    ...(isMac ? [{ role: "appMenu" }] : []),
    { role: "editMenu" },
    {
      label: zh ? "显示" : "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    { role: "windowMenu" },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

app.on("second-instance", () => {
  if (!mainWindow) return createMainWindow();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
});

app.on("web-contents-created", (_e, contents) => guardNavigation(contents));

app.whenReady().then(async () => {
  app.setAppUserModelId("com.americanbestlife.translate");
  setupSession();
  buildMenu();
  // macOS asks for the microphone once, with NSMicrophoneUsageDescription
  if (isMac) systemPreferences.askForMediaAccess("microphone").catch(() => {});
  createMainWindow();
  setupUpdates(() => mainWindow);
  app.on("activate", () => {
    if (!mainWindow) createMainWindow();
  });
});

app.on("window-all-closed", () => {
  if (!isMac) app.quit();
});
