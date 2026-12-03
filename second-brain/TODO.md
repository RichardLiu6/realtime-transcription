# TODO

## #7 [2026-12-03] iOS 自动发 TestFlight（GitHub Actions，不用 Mac）— 待加密钥（不急：本地 Mac 已能传）
- 2026-12-02 本地 session 用 `mobile/scripts/ios-testflight.sh` 传了 build 202612022216（含 PR #49 安全区 + 启动图），待真机确认；首次导出因 Apple 新版 PLA 未同意而失败，同意后自动生成了 iOS Distribution 证书
- workflow `.github/workflows/ios-testflight.yml` 已写好；需 App Store Connect API 密钥（Admin 角色）→ 仓库 Secrets `ASC_KEY_ID` / `ASC_ISSUER_ID` / `ASC_KEY_P8`
- 第一次运行前没验证过（云签名 / altool 上传）；失败看日志再修。安全区 + 启动图修复（PR #49）等这一个包

## #1 [2026-10-07] 手机端全新体验（重新设计）— 进行中
- [x] 网页部分：侧边栏 + 一键录音 + 三个模式 + 术语改版 + AI 生成术语（PR #19，2026-10-07 上线）
- [ ] 真机/有内容时的录音页、停止后、导出分享面板验证
- [ ] 原生部分：演示模式隐藏状态栏、悬浮字幕（#6）
- 原则：用户一秒就懂怎么用；按钮太多是问题。功能必须与现有版本一致
- 设计方案与功能对照：[docs/mobile-redesign.md](../docs/mobile-redesign.md)
- 下面 #2–#4 的 App 问题并入新设计一起解决

## #2 [2026-10-07] bug: 演示模式在 iOS App 顶部/底部未适配 — 已修（PR #24 + TestFlight 202610080929），待真机确认
- 状态栏黑字压在深色背景上（需原生隐藏状态栏：@capacitor/status-bar，要发 TestFlight）
- 底部字幕贴着 Home 横条；手机上控制条占 3 行、显示电脑才有的“(Esc)”

## #3 [2026-10-07] bug: App 里“我的会议”/保存状态链接跳到 Safari — 手机布局已修（侧边栏 App 内打开）；iPad 横屏走电脑布局仍会跳
- `target="_blank"`（components/StatusBar.tsx、components/MeetingSaveControls.tsx）→ Capacitor 交给 Safari，Safari 没登录
- 待定：App 内全屏面板（录音不断）vs 同页跳转

## #4 [2026-10-07] bug: App 里导出文件无反应 — 已改分享面板（PR #19），待真机确认
- lib/exportBilingual.ts 用 `<a download>` blob，WKWebView 不支持 → App 内改 iOS 分享面板

## #5 [2026-10-07] 真机验证“手机声音 + 麦克风”（ReplayKit broadcast）
- 2026-10-08 发现：旧构建 SceneDelegate 绕过 MainViewController，NativeStt 从未注册（App 一直用网页麦克风）；修复后构建 202610080929 才真正启用原生录音 / broadcast
- 戴耳机测微信 / Zoom；切回补齐；停止是否正常

## #6 [2026-10-07] 悬浮窗：原生画中画字幕（iOS AVPictureInPicture / Android PiP）
- 后台时网页被挂起 → 原生需自己拼原文并调 /api/translate 补译文

## #8 [2026-12-03] 国内可用性：163 同事收不到验证码 — 进行中
- 已查：Resend 无发往 163 的记录 → 请求没到服务器；vercel.app 域名在国内被墙（long-term.md）。已上线免登录检测页，待同事用 https://translate.americanbestlife.com/diagnose 测并发送结果
- 邮件不是卡点：2026-12-03 用线上同款验证码邮件发到 QQ 邮箱，Resend 已送达、进收件箱（国内邮箱可收）
- 发版后跑 `node scripts/probe-china.mjs`（必需项过半节点不通则退出码 1）
- 备选（Soniox 国内不通时才需要）：讯飞 / 字节火山语音识别作为第三个引擎（类似 R2T2 接入）；个别运营商不稳可考虑国内加速

## #9 [2026-12-03] 用 Lark 登录（员工经 ABL 平台 SSO）— 本站代码已好，待平台端 + 密钥
- 本站：分支 `lark-login`（`lib/larkSso.ts`、`/api/auth/sso/*`），没设 `TRANSLATE_SSO_SECRET` 时按钮隐藏，可先合并；本地 `scripts/test-lark-sso.mjs` 17 项全过（正常登录、重放、别人的 state、伪造/过期票据、无邮箱）
- 平台端：abl-ai-core 分支 `richard-cc/translate-sso`（c5c42fd）未合并，线上 `/api/sso/translate` 现在 404
- 上线还差：两边 Vercel 设同一个 `TRANSLATE_SSO_SECRET`（≥32 位）· Lark 应用开邮箱权限 · 平台里给人/部门分 `translate.use` · App 要新 TestFlight / 桌面版才能在 App 内走完跳转
