// Runs in the page with contextIsolation on: the page gets only this small,
// read-only object (no Node, no ipc). The web app checks
// window.ablDesktop?.isElectron (lib/captionWindow.ts).
const { contextBridge } = require("electron");

contextBridge.exposeInMainWorld(
  "ablDesktop",
  Object.freeze({
    isElectron: true,
    platform: process.platform, // "darwin" | "win32" | "linux"
    version: (process.argv.find((a) => a.startsWith("--abl-desktop-version=")) || "").split("=")[1] || null,
  })
);
