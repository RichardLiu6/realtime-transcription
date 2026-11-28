// Window bounds, remembered between runs (userData/window-state.json)
const { app } = require("electron");
const fs = require("node:fs");
const path = require("node:path");

const file = () => path.join(app.getPath("userData"), "window-state.json");

function loadState() {
  try {
    return JSON.parse(fs.readFileSync(file(), "utf8")) || {};
  } catch {
    return {};
  }
}

function saveState(state) {
  try {
    fs.writeFileSync(file(), JSON.stringify(state));
  } catch (error) {
    console.error("[state]", error);
  }
}

module.exports = { loadState, saveState };
