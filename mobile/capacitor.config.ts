import type { CapacitorConfig } from "@capacitor/cli";

// The app shows the live site (so web updates reach the app at once); the
// native layer adds what a web page can't do: recording with the screen
// locked (plugin NativeStt in ios/App/App and android/app/src/main/java).
const config: CapacitorConfig = {
  appId: "com.americanbestlife.translate",
  appName: "ABL Translate",
  webDir: "www",
  server: {
    // CAP_SERVER_URL=http://localhost:3000 to try a local dev server
    url: process.env.CAP_SERVER_URL ?? "https://translate.americanbestlife.com",
    // Shown when the site can't be reached (offline)
    errorPath: "offline.html",
    // No allowNavigation: 用 Lark 登录 runs in the system sign-in browser
    // (plugin AppSignIn, lib/native/larkSignIn.ts) and hands the login back
    // with a one-time code. (Builds 2026-12-03 kept the platform and Lark
    // inside the web view: Lark's "open the Lark app" ended on the offline
    // page there.)
  },
  ios: {
    contentInset: "never",
  },
  android: {
    allowMixedContent: false,
  },
};

export default config;
