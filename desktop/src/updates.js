// Auto-update from GitHub Releases (electron-builder `publish`), packaged
// builds only. The update downloads in the background and installs when the
// app quits; the user may restart now. macOS only updates a signed app.
const { app, dialog } = require("electron");

function setupUpdates(getWindow) {
  if (!app.isPackaged || process.env.ABL_NO_UPDATE) return;
  let autoUpdater;
  try {
    ({ autoUpdater } = require("electron-updater"));
  } catch (error) {
    console.error("[update] unavailable", error);
    return;
  }
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("error", (error) => console.error("[update]", error?.message ?? error));
  autoUpdater.on("update-downloaded", async ({ version }) => {
    const zh = app.getLocale().startsWith("zh");
    const { response } = await dialog.showMessageBox(getWindow() ?? undefined, {
      type: "info",
      buttons: zh ? ["立即重启", "稍后"] : ["Restart now", "Later"],
      defaultId: 0,
      cancelId: 1,
      message: zh ? `新版本 ${version} 已下载` : `Version ${version} is ready`,
      detail: zh ? "重启后生效；正在录音的话请先停止。" : "It installs on restart; stop any recording first.",
    });
    if (response === 0) autoUpdater.quitAndInstall();
  });
  const check = () => autoUpdater.checkForUpdates().catch((e) => console.error("[update]", e?.message ?? e));
  check();
  setInterval(check, 4 * 60 * 60 * 1000);
}

module.exports = { setupUpdates };
